import supabase, { reconnectAfterMs } from './supabaseClientChannels';
import utils from '../../utils/utils';
import { store } from '../../store/store';

export const MONITORED_TABLES = [
  'selections',
  'hdmiSala',
  'userDevices',
  'screens',
  'rokuApps',
  'youtubeChannels',
  'youtubeChannelsImages',
  'cableChannels',
  'youtubeVideos',
  'devices',
];

export const CHANNEL_NAME = 'db-changes';

/**
 * Manages the single multiplexed Postgres Realtime channel (`db-changes`) that
 * carries change events for all 10 app tables.
 *
 * One channel means one WebSocket JOIN instead of 10, and a single error /
 * reconnect handler instead of 10 competing retry loops. Per-table callbacks
 * are registered by `useLoad` through `subscribe(tableCallbacks)`; events are
 * dispatched by table name so each table keeps its original Zustand +
 * `Tables.on*TableChange` behavior.
 */
class SupabaseChannels {
  constructor() {
    this.channel = null;
    this.tableCallbacks = {};
    this.reconnectTimeout = null;
    this.reconnectTries = 0;
    this.errorHandled = false;
    this.subscribePromise = null;
    this.resolvePendingSubscribe = null;
    // Tables the server rejected for CDC (for example a table that is missing
    // from the `supabase_realtime` publication). Kept for the page session so a
    // known-bad table cannot cause a reconnect loop; a fresh load re-evaluates
    // publication membership.
    this.excludedTables = new Set();
    // True while `runSystemRecovery()` is rebuilding the channel.
    this.systemRecoveryPending = false;
    // A CDC `system` error was reported while a join/recovery was in flight.
    this.pendingSystemRecovery = false;
    // Monotonic session token. Bumped by intentional `unsubscribe()` and by
    // every new `subscribe()` attempt so async work that was already awaiting
    // (connect teardown, failed-channel teardown, backoff timer) can detect
    // that it belongs to a superseded session and stop.
    this.sessionId = 0;
  }

  isConnected() {
    return Boolean(this.channel && this.channel.state === 'joined');
  }

  /**
   * Tables currently attached to the multiplexed channel. Normally all 10;
   * a table reported by a `postgres_changes` `system` error is removed so it
   * cannot disable the rest of the channel.
   */
  getMonitoredTables() {
    return MONITORED_TABLES.filter((table) => !this.excludedTables.has(table));
  }

  /**
   * Subscribes to the multiplexed channel (or reuses it) and registers
   * per-table callbacks. Resolves with `{ success, msg }` where `msg` mirrors
   * the Supabase status string (`SUBSCRIBED`, `TIMED_OUT`, ...).
   */
  subscribe(tableCallbacks = {}) {
    this.tableCallbacks = tableCallbacks;

    // Already joined: just swap callbacks, never create a duplicate channel.
    if (this.isConnected()) {
      return Promise.resolve({ success: true, msg: 'SUBSCRIBED' });
    }

    // A join is already in flight (e.g. the timeout retry button pressed
    // while load() is still joining). Reuse its promise so concurrent callers
    // never hang or tear down an active join.
    if (this.subscribePromise) {
      return this.subscribePromise;
    }

    // Create the pending promise synchronously so back-to-back `subscribe()`
    // calls in the same tick always dedupe before any async teardown runs.
    this.subscribePromise = new Promise((resolve) => {
      this.resolvePendingSubscribe = resolve;
    });

    // New intentional join session: any async work still pending from an
    // older session (including an in-flight connect) is now stale.
    this.sessionId += 1;
    const sessionId = this.sessionId;

    // Never leave callers awaiting a promise that can no longer settle: if
    // channel creation/teardown throws, surface it as a CHANNEL_ERROR status.
    this.connect(sessionId).catch((error) => {
      console.error('Failed to open the Realtime channel:', error);
      this.settlePendingSubscribe({ success: false, msg: 'CHANNEL_ERROR' });
    });

    return this.subscribePromise;
  }

  async connect(sessionId) {
    // Tear down any stale/non-joined channel. `settlePending: false` keeps
    // the promise created by subscribe() alive for the new join, and
    // `preserveTries` keeps the exponential backoff counter growing across
    // reconnects (an explicit unsubscribe() still resets it).
    const staleChannel = this.teardown({ preserveTries: true, settlePending: false });
    if (staleChannel) {
      await supabase.removeChannel(staleChannel);
    }

    // An intentional unsubscribe() (or a newer session) may have won the race
    // while teardown was awaiting. Never resurrect the channel after that.
    if (sessionId !== this.sessionId) return;

    this.errorHandled = false;

    // Capture this channel instance so async status callbacks from stale or
    // replaced channels can be ignored after teardown/reconnect.
    const channel = supabase.channel(CHANNEL_NAME);
    this.channel = channel;
    store.getState().setSupabaseChannelsStProp(CHANNEL_NAME, 'channel', channel);
    store.getState().setSupabaseChannelsStProp(CHANNEL_NAME, 'subscribed', true);
    store.getState().setSupabaseChannelsStProp(CHANNEL_NAME, 'errorType', '');

    this.getMonitoredTables().forEach((table) => {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, (change) => {
        const callback = this.tableCallbacks[table];
        if (callback) {
          callback(change);
        }
      });
    });

    // The Realtime server reports CDC subscription problems (for example a
    // table missing from the `supabase_realtime` publication) as `system`
    // messages *after* the channel already reports SUBSCRIBED. Observe them so
    // one bad table cannot silently disable every other table.
    channel.on('system', {}, (message) => this.handleSystemMessage(channel, message));

    channel.subscribe(async (status) => {
      // Ignore events from stale/replaced channels (including the CLOSED that
      // removeChannel emits during intentional teardown).
      if (this.channel !== channel) return;

      switch (status) {
        case 'SUBSCRIBED':
          this.reconnectTries = 0;
          this.errorHandled = false;
          store.getState().supabaseSetTimeoutSt(false);
          this.settlePendingSubscribe({ success: true, msg: status });
          break;
        case 'TIMED_OUT':
          store.getState().supabaseSetTimeoutSt(true);
          this.settlePendingSubscribe({ success: false, msg: status });
          await this.handleSubscriptionError(channel, status);
          break;
        case 'CHANNEL_ERROR':
        case 'CLOSED':
          this.settlePendingSubscribe({ success: false, msg: status });
          await this.handleSubscriptionError(channel, status);
          break;
        default:
          // Unknown statuses must not reject: callers awaiting subscribe()
          // would otherwise leak an unhandled rejection.
          console.warn('Subscription status change:', status);
          this.settlePendingSubscribe({ success: false, msg: status });
          break;
      }
    });
  }

  async handleSubscriptionError(channel, status) {
    // One error/reconnect per channel: a CHANNEL_ERROR followed immediately by
    // CLOSED must not schedule two competing reconnect timers.
    if (this.channel !== channel || this.errorHandled || this.reconnectTimeout) return;

    this.errorHandled = true;
    store.getState().setSupabaseChannelsStProp(CHANNEL_NAME, 'errorType', status);

    const sessionId = this.sessionId;

    // Preserve the retry counter so manual retries keep following the same
    // exponential backoff curve as the Realtime client's own reconnects. The
    // subscribe promise was already settled by the status callback.
    const failedChannel = this.teardown({ preserveTries: true, settlePending: false });
    if (failedChannel) {
      await supabase.removeChannel(failedChannel);
    }

    // If an intentional unsubscribe() ran while teardown was awaiting, this
    // session is over: abandon the retry instead of reconnecting later.
    if (sessionId !== this.sessionId) return;

    const delay = reconnectAfterMs(++this.reconnectTries);
    this.reconnectTimeout = setTimeout(async () => {
      this.reconnectTimeout = null;
      // The session can change while the timer is pending (pause/resume or
      // an explicit unsubscribe), so re-check before doing any network work.
      if (sessionId !== this.sessionId) return;
      const isConnectedToInternet = await utils.getIsConnectedToInternet();
      if (sessionId !== this.sessionId) return;
      if (isConnectedToInternet) {
        await this.subscribe(this.tableCallbacks);
      } else {
        // Offline: stop the client from blindly retrying; the next app
        // resume/retry path re-subscribes once connectivity returns.
        supabase.realtime.disconnect();
      }
    }, delay);
  }

  /**
   * Supabase delivers `postgres_changes` subscription failures as `system`
   * messages only *after* the channel JOIN has succeeded. When the message
   * names a monitored table, that table is not Realtime-enabled (usually
   * missing from the `supabase_realtime` publication): exclude it and rebuild
   * the multiplexed channel so the remaining tables keep receiving events.
   */
  handleSystemMessage(channel, message) {
    // Ignore events from stale/replaced channels (including a late `system`
    // message from a channel this manager already tore down).
    if (this.channel !== channel) return;
    if (!message || message.extension !== 'postgres_changes') return;
    if (message.status !== 'error') return;

    console.error('[supabaseChannels] postgres_changes error:', message.message);

    // Match the full table identifier (not `.includes`) so prefix-overlapping
    // names like `youtubeChannels` vs `youtubeChannelsImages` never collide.
    const tableMatch =
      typeof message.message === 'string'
        ? message.message.match(/table:\s*"?([A-Za-z0-9_]+)"?/)
        : null;
    const matchedTable = tableMatch ? tableMatch[1] : null;
    const badTable = matchedTable
      ? this.getMonitoredTables().find((table) => table === matchedTable)
      : null;

    if (!badTable) {
      // Unknown/unparseable message: keep the channel as-is and let the log
      // surface it rather than tearing down a possibly healthy channel.
      return;
    }

    console.error(
      `[supabaseChannels] "${badTable}" is not enabled for Realtime ` +
        '(add it to the supabase_realtime publication). Rebuilding the channel ' +
        'without it so the other tables keep syncing.'
    );

    this.excludedTables.add(badTable);
    this.scheduleSystemRecovery();
  }

  scheduleSystemRecovery() {
    this.pendingSystemRecovery = true;
    // A join or an existing recovery is already running; it will pick this up
    // (the status callback settles pending work, and the recovery loop re-checks
    // the flag).
    if (this.systemRecoveryPending || this.subscribePromise) return;
    this.runSystemRecovery();
  }

  async runSystemRecovery() {
    if (this.systemRecoveryPending) return;
    this.systemRecoveryPending = true;

    try {
      // Loop because more than one table may be unpublished: each server error
      // excludes one table and asks for another rebuild. Recovery is bounded by
      // the number of monitored tables, and a known-bad table is never retried
      // in the same page session.
      while (this.pendingSystemRecovery) {
        this.pendingSystemRecovery = false;
        const sessionId = this.sessionId;
        const staleChannel = this.teardown({ preserveTries: true });
        if (staleChannel) {
          await supabase.removeChannel(staleChannel);
        }
        // If an intentional unsubscribe() (or newer subscribe session) ran while
        // removeChannel was awaiting, abort recovery instead of resurrecting a channel.
        if (sessionId !== this.sessionId) {
          this.pendingSystemRecovery = false;
          break;
        }
        await this.subscribe(this.tableCallbacks);

        if (!this.isConnected()) {
          // The join failed; `handleSubscriptionError` owns recovery from here
          // and the next connect will use `getMonitoredTables()`.
          this.pendingSystemRecovery = false;
          break;
        }
      }
    } catch (error) {
      console.error('[supabaseChannels] failed to recover from a postgres_changes error:', error);
    } finally {
      this.systemRecoveryPending = false;
    }
  }

  /**
   * Synchronous teardown of the active channel and pending retry timer.
   * `this.channel` is nulled BEFORE `removeChannel` so the `CLOSED` status it
   * emits is treated as stale and never triggers a reconnect.
   */
  teardown({ preserveTries = false, settlePending = true } = {}) {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.errorHandled = false;
    if (!preserveTries) {
      this.reconnectTries = 0;
    }

    if (settlePending) {
      this.settlePendingSubscribe({ success: false, msg: 'CLOSED' });
    }

    const channel = this.channel;
    this.channel = null;
    store.getState().setSupabaseChannelsStProp(CHANNEL_NAME, 'subscribed', false);
    store.getState().setSupabaseChannelsStProp(CHANNEL_NAME, 'channel', null);
    return channel;
  }

  async unsubscribe({ preserveTries = false } = {}) {
    // Invalidate in-flight connects/retries BEFORE teardown so an operation
    // already past its last await cannot resurrect the channel or reschedule
    // a reconnect after the app asked to stop.
    this.sessionId += 1;
    this.pendingSystemRecovery = false;
    const channel = this.teardown({ preserveTries });
    if (channel) {
      await supabase.removeChannel(channel);
    }
  }

  /**
   * Compatibility alias kept for existing callers (and future S03-04 resume
   * work) that expect the old "unsubscribe from all channels" entry point.
   */
  async unsubscribeFromAllSupabaseChannels() {
    await this.unsubscribe();
  }

  settlePendingSubscribe(result) {
    const resolve = this.resolvePendingSubscribe;
    this.resolvePendingSubscribe = null;
    this.subscribePromise = null;
    if (resolve) {
      resolve(result);
    }
    // A `system` CDC error arrived while this join was in flight. If the join
    // succeeded, the channel still includes the now-excluded table, so rebuild
    // once. On failure, `handleSubscriptionError` reconnects with the exclusion
    // already applied, so a second rebuild would only churn the connection.
    if (this.pendingSystemRecovery) {
      if (result && result.success) {
        this.runSystemRecovery();
      } else {
        this.pendingSystemRecovery = false;
      }
    }
  }
}

const supabaseChannelsInstance = new SupabaseChannels();
export default supabaseChannelsInstance;
