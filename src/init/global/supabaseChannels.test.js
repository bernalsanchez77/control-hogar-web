jest.mock('@supabase/supabase-js', () => {
  const client = {
    channel: jest.fn(),
    removeChannel: jest.fn(),
    realtime: {
      disconnect: jest.fn(),
    },
  };
  return {
    // Capture the realtime options on the client so the test can assert the
    // backoff wiring even though CRA's Jest config resets mock call records.
    createClient: jest.fn((url, key, options) => {
      client.options = options;
      return client;
    }),
  };
});

jest.mock('../../utils/utils', () => ({
  __esModule: true,
  default: {
    getIsConnectedToInternet: jest.fn(),
  },
}));

jest.mock('../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

import supabase, { reconnectAfterMs } from './supabaseClientChannels';
import utils from '../../utils/utils';
import { store } from '../../store/store';
import supabaseChannels, { CHANNEL_NAME, MONITORED_TABLES } from './supabaseChannels';

const createMockChannel = () => {
  const channel = {
    state: 'joining',
    bindings: [],
    statusCallback: null,
    subscribe: jest.fn((cb) => {
      channel.statusCallback = cb;
      return channel;
    }),
    on: jest.fn((event, filter, callback) => {
      channel.bindings.push({ event, filter, callback });
      return channel;
    }),
  };
  return channel;
};

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const emitStatus = async (channel, status) => {
  if (status === 'SUBSCRIBED') channel.state = 'joined';
  if (status === 'CLOSED') channel.state = 'closed';
  await channel.statusCallback(status);
};

describe('supabaseChannels single multiplexed Realtime channel', () => {
  let mockState;
  let createdChannels;

  beforeEach(() => {
    jest.useFakeTimers();
    createdChannels = [];

    supabaseChannels.channel = null;
    supabaseChannels.tableCallbacks = {};
    supabaseChannels.reconnectTimeout = null;
    supabaseChannels.reconnectTries = 0;
    supabaseChannels.errorHandled = false;
    supabaseChannels.subscribePromise = null;
    supabaseChannels.resolvePendingSubscribe = null;
    supabaseChannels.sessionId = 0;
    supabaseChannels.excludedTables = new Set();
    supabaseChannels.systemRecoveryPending = false;
    supabaseChannels.pendingSystemRecovery = false;

    mockState = {
      supabaseChannelsSt: {},
      setSupabaseChannelsStProp: jest.fn((table, prop, value) => {
        mockState.supabaseChannelsSt = {
          ...mockState.supabaseChannelsSt,
          [table]: {
            ...mockState.supabaseChannelsSt[table],
            [prop]: value,
          },
        };
      }),
      supabaseSetTimeoutSt: jest.fn(),
    };
    store.getState.mockImplementation(() => mockState);

    supabase.channel.mockImplementation(() => {
      const channel = createMockChannel();
      createdChannels.push(channel);
      return channel;
    });
    supabase.removeChannel.mockReset();
    supabase.removeChannel.mockResolvedValue(undefined);
    supabase.realtime.disconnect.mockReset();
    utils.getIsConnectedToInternet.mockReset();
    utils.getIsConnectedToInternet.mockResolvedValue(true);
  });

  afterEach(() => {
    if (supabaseChannels.reconnectTimeout) {
      clearTimeout(supabaseChannels.reconnectTimeout);
      supabaseChannels.reconnectTimeout = null;
    }
    supabaseChannels.channel = null;
    supabaseChannels.subscribePromise = null;
    supabaseChannels.resolvePendingSubscribe = null;
    supabaseChannels.excludedTables = new Set();
    supabaseChannels.systemRecoveryPending = false;
    supabaseChannels.pendingSystemRecovery = false;
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('reconnectAfterMs applies capped exponential backoff (AC-6)', () => {
    expect(reconnectAfterMs(0)).toBe(1000);
    expect(reconnectAfterMs(1)).toBe(1000);
    expect(reconnectAfterMs(2)).toBe(2000);
    expect(reconnectAfterMs(3)).toBe(4000);
    expect(reconnectAfterMs(4)).toBe(8000);
    expect(reconnectAfterMs(5)).toBe(10000);
    expect(reconnectAfterMs(6)).toBe(10000);
  });

  test('createClient is configured with the capped backoff and Realtime timeouts (AC-6)', () => {
    expect(supabase.options.realtime.reconnectAfterMs).toBe(reconnectAfterMs);
    expect(supabase.options.realtime.timeout).toBe(10000);
    expect(supabase.options.realtime.heartbeatIntervalMs).toBe(30000);
  });

  test('creates exactly one db-changes channel with a postgres_changes binding per table (AC-1)', async () => {
    const callbacks = {};
    MONITORED_TABLES.forEach((table) => {
      callbacks[table] = jest.fn();
    });

    const subscribePromise = supabaseChannels.subscribe(callbacks);
    const channel = createdChannels[0];

    expect(supabase.channel).toHaveBeenCalledTimes(1);
    expect(supabase.channel).toHaveBeenCalledWith(CHANNEL_NAME);
    expect(channel.on).toHaveBeenCalledTimes(MONITORED_TABLES.length + 1);
    MONITORED_TABLES.forEach((table) => {
      expect(channel.on).toHaveBeenCalledWith(
        'postgres_changes',
        { event: '*', schema: 'public', table },
        expect.any(Function)
      );
    });
    expect(channel.on).toHaveBeenCalledWith('system', {}, expect.any(Function));
    expect(mockState.supabaseChannelsSt[CHANNEL_NAME]).toEqual(
      expect.objectContaining({ channel, subscribed: true })
    );

    await emitStatus(channel, 'SUBSCRIBED');
    await expect(subscribePromise).resolves.toEqual({ success: true, msg: 'SUBSCRIBED' });
  });

  test('routes each table change only to that table callback (AC-2)', async () => {
    const selectionsCallback = jest.fn();
    const screensCallback = jest.fn();

    const subscribePromise = supabaseChannels.subscribe({
      selections: selectionsCallback,
      screens: screensCallback,
    });
    const channel = createdChannels[0];
    await emitStatus(channel, 'SUBSCRIBED');
    await subscribePromise;

    const screensBinding = channel.bindings.find((b) => b.filter.table === 'screens');
    const change = { eventType: 'UPDATE', new: { id: 'screen-1' } };
    screensBinding.callback(change);

    expect(screensCallback).toHaveBeenCalledTimes(1);
    expect(screensCallback).toHaveBeenCalledWith(change);
    expect(selectionsCallback).not.toHaveBeenCalled();

    const rokuAppsBinding = channel.bindings.find((b) => b.filter.table === 'rokuApps');
    expect(() => rokuAppsBinding.callback(change)).not.toThrow();
  });

  test('reuses an already joined channel, updates callbacks, and resolves SUBSCRIBED (AC-3)', async () => {
    const firstCallback = jest.fn();
    const firstSubscribe = supabaseChannels.subscribe({ selections: firstCallback });
    const channel = createdChannels[0];
    await emitStatus(channel, 'SUBSCRIBED');
    await firstSubscribe;

    const secondCallback = jest.fn();
    const response = await supabaseChannels.subscribe({ selections: secondCallback });

    expect(response).toEqual({ success: true, msg: 'SUBSCRIBED' });
    expect(supabase.channel).toHaveBeenCalledTimes(1);
    expect(supabase.removeChannel).not.toHaveBeenCalled();

    const binding = channel.bindings.find((b) => b.filter.table === 'selections');
    binding.callback({ eventType: 'INSERT', new: { table: 'leader', id: 'user-b' } });

    expect(secondCallback).toHaveBeenCalledTimes(1);
    expect(firstCallback).not.toHaveBeenCalled();
  });

  test('deduplicates concurrent subscribe() calls while the channel is joining', async () => {
    const callbacks = { selections: jest.fn() };

    const firstSubscribe = supabaseChannels.subscribe(callbacks);
    const secondSubscribe = supabaseChannels.subscribe(callbacks);

    expect(supabase.channel).toHaveBeenCalledTimes(1);

    const channel = createdChannels[0];
    await emitStatus(channel, 'SUBSCRIBED');

    await expect(firstSubscribe).resolves.toEqual({ success: true, msg: 'SUBSCRIBED' });
    await expect(secondSubscribe).resolves.toEqual({ success: true, msg: 'SUBSCRIBED' });
    expect(supabase.removeChannel).not.toHaveBeenCalled();
  });

  test('TIMED_OUT sets supabaseTimeoutSt true, resolves, and schedules a single backoff reconnect (AC-4)', async () => {
    const subscribePromise = supabaseChannels.subscribe({});
    const firstChannel = createdChannels[0];

    await emitStatus(firstChannel, 'TIMED_OUT');

    await expect(subscribePromise).resolves.toEqual({ success: false, msg: 'TIMED_OUT' });
    expect(mockState.supabaseSetTimeoutSt).toHaveBeenCalledWith(true);
    expect(supabase.removeChannel).toHaveBeenCalledTimes(1);
    expect(supabase.removeChannel).toHaveBeenCalledWith(firstChannel);
    expect(supabaseChannels.isConnected()).toBe(false);

    // Duplicate status events from the stale channel must not schedule a second timer.
    await emitStatus(firstChannel, 'CHANNEL_ERROR');
    expect(supabase.removeChannel).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(999);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(2);
    expect(utils.getIsConnectedToInternet).toHaveBeenCalledTimes(1);

    const secondChannel = createdChannels[1];
    await emitStatus(secondChannel, 'SUBSCRIBED');
    expect(mockState.supabaseSetTimeoutSt).toHaveBeenCalledWith(false);
    expect(supabaseChannels.reconnectTries).toBe(0);
  });

  test('retries follow 1s -> 2s -> 4s backoff and reset after SUBSCRIBED', async () => {
    const subscribePromise = supabaseChannels.subscribe({});
    const firstChannel = createdChannels[0];
    await emitStatus(firstChannel, 'CHANNEL_ERROR');
    await subscribePromise;

    jest.advanceTimersByTime(1000);
    await flushMicrotasks();
    const secondChannel = createdChannels[1];
    expect(supabase.channel).toHaveBeenCalledTimes(2);

    await emitStatus(secondChannel, 'CHANNEL_ERROR');
    jest.advanceTimersByTime(1999);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(3);

    const thirdChannel = createdChannels[2];
    await emitStatus(thirdChannel, 'SUBSCRIBED');
    expect(supabaseChannels.reconnectTries).toBe(0);

    await emitStatus(thirdChannel, 'CHANNEL_ERROR');
    jest.advanceTimersByTime(1000);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(4);
  });

  test('does not reconnect and disconnects the realtime client when offline (AC-4)', async () => {
    utils.getIsConnectedToInternet.mockResolvedValue(false);
    const subscribePromise = supabaseChannels.subscribe({});
    const channel = createdChannels[0];
    await emitStatus(channel, 'CHANNEL_ERROR');
    await subscribePromise;

    jest.advanceTimersByTime(1000);
    await flushMicrotasks();

    expect(supabase.realtime.disconnect).toHaveBeenCalledTimes(1);
    expect(supabase.channel).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(60000);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('intentional unsubscribe() ignores the CLOSED emitted by removeChannel and never reconnects (AC-5)', async () => {
    supabase.removeChannel.mockImplementation((channel) => {
      channel.state = 'closed';
      if (channel.statusCallback) {
        channel.statusCallback('CLOSED');
      }
    });

    const subscribePromise = supabaseChannels.subscribe({});
    const channel = createdChannels[0];
    await emitStatus(channel, 'SUBSCRIBED');
    await subscribePromise;

    await supabaseChannels.unsubscribe();

    expect(supabaseChannels.isConnected()).toBe(false);
    expect(supabase.removeChannel).toHaveBeenCalledWith(channel);
    expect(mockState.supabaseChannelsSt[CHANNEL_NAME]).toEqual(
      expect.objectContaining({ channel: null, subscribed: false })
    );

    jest.advanceTimersByTime(30000);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('unsubscribeFromAllSupabaseChannels() is an alias that clears pending reconnects', async () => {
    const subscribePromise = supabaseChannels.subscribe({});
    const channel = createdChannels[0];
    await emitStatus(channel, 'TIMED_OUT');
    await subscribePromise;

    expect(supabaseChannels.reconnectTimeout).not.toBeNull();
    await supabaseChannels.unsubscribeFromAllSupabaseChannels();
    expect(supabaseChannels.reconnectTimeout).toBeNull();

    jest.advanceTimersByTime(30000);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('logs an unknown status without rejecting and settles the subscribe promise', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const subscribePromise = supabaseChannels.subscribe({});
    const channel = createdChannels[0];
    await emitStatus(channel, 'SOMETHING_ELSE');

    await expect(subscribePromise).resolves.toEqual({ success: false, msg: 'SOMETHING_ELSE' });
    expect(warnSpy).toHaveBeenCalledWith('Subscription status change:', 'SOMETHING_ELSE');
    expect(supabase.removeChannel).not.toHaveBeenCalled();
  });

  test('isConnected() is false before any channel exists', () => {
    expect(supabaseChannels.isConnected()).toBe(false);
  });

  test('intentional unsubscribe() during connect() teardown aborts channel creation (m1)', async () => {
    const stale = createMockChannel();
    stale.state = 'closed';
    supabaseChannels.channel = stale;

    let resolveRemove;
    const removePromise = new Promise((resolve) => {
      resolveRemove = resolve;
    });
    supabase.removeChannel.mockReturnValueOnce(removePromise);

    const subscribePromise = supabaseChannels.subscribe({});
    await flushMicrotasks();
    expect(supabase.removeChannel).toHaveBeenCalledWith(stale);

    // App-initiated teardown wins the race while connect() awaits removal.
    await supabaseChannels.unsubscribe();
    resolveRemove();
    await flushMicrotasks();

    expect(supabase.channel).not.toHaveBeenCalled();
    await expect(subscribePromise).resolves.toEqual({ success: false, msg: 'CLOSED' });
  });

  test('intentional unsubscribe() during failed-channel teardown cancels the reconnect (m1)', async () => {
    let resolveRemove;
    const removePromise = new Promise((resolve) => {
      resolveRemove = resolve;
    });

    const subscribePromise = supabaseChannels.subscribe({});
    const firstChannel = createdChannels[0];
    supabase.removeChannel.mockReturnValueOnce(removePromise);

    const statusPromise = emitStatus(firstChannel, 'CHANNEL_ERROR');
    await flushMicrotasks();
    expect(supabase.removeChannel).toHaveBeenCalledWith(firstChannel);

    await supabaseChannels.unsubscribe();
    expect(supabaseChannels.isConnected()).toBe(false);

    resolveRemove();
    await statusPromise;
    await flushMicrotasks();

    expect(supabaseChannels.reconnectTimeout).toBeNull();
    jest.advanceTimersByTime(60000);
    await flushMicrotasks();

    expect(supabase.channel).toHaveBeenCalledTimes(1);
    await expect(subscribePromise).resolves.toEqual({ success: false, msg: 'CHANNEL_ERROR' });
  });

  test('intentional unsubscribe() during the retry connectivity check aborts the reconnect (m1)', async () => {
    let resolveOnline;
    const onlinePromise = new Promise((resolve) => {
      resolveOnline = resolve;
    });
    utils.getIsConnectedToInternet.mockReturnValueOnce(onlinePromise);

    const subscribePromise = supabaseChannels.subscribe({});
    const channel = createdChannels[0];
    await emitStatus(channel, 'TIMED_OUT');
    await subscribePromise;

    jest.advanceTimersByTime(1000);
    await flushMicrotasks();

    // Timer callback is now awaiting the connectivity probe.
    await supabaseChannels.unsubscribe();
    resolveOnline(true);
    await flushMicrotasks();

    expect(supabase.channel).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60000);
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('a postgres_changes system error excludes the named table and rebuilds once (AC-8)', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const callbacks = {};
    MONITORED_TABLES.forEach((table) => {
      callbacks[table] = jest.fn();
    });

    const subscribePromise = supabaseChannels.subscribe(callbacks);
    const firstChannel = createdChannels[0];
    await emitStatus(firstChannel, 'SUBSCRIBED');
    await subscribePromise;

    const systemCallback = firstChannel.bindings.find((b) => b.event === 'system').callback;
    systemCallback({
      channel: CHANNEL_NAME,
      extension: 'postgres_changes',
      status: 'error',
      message:
        'Unable to subscribe to changes with given parameters. Please check Realtime is enabled for the given connect parameters: [event: *, schema: public, table: youtubeChannelsImages, filters: [], select: nil]',
    });
    await flushMicrotasks();

    expect(errorSpy.mock.calls.flat().some((arg) => String(arg).includes('youtubeChannelsImages'))).toBe(true);
    expect(supabase.removeChannel).toHaveBeenCalledWith(firstChannel);
    expect(supabase.channel).toHaveBeenCalledTimes(2);

    const secondChannel = createdChannels[1];
    const secondTables = secondChannel.bindings
      .filter((b) => b.event === 'postgres_changes')
      .map((b) => b.filter.table);
    expect(secondTables).not.toContain('youtubeChannelsImages');
    expect(secondTables).toHaveLength(MONITORED_TABLES.length - 1);
    expect(secondChannel.bindings.some((b) => b.event === 'system')).toBe(true);

    await emitStatus(secondChannel, 'SUBSCRIBED');
    expect(supabaseChannels.isConnected()).toBe(true);
  });

  test('ignores system ok and unrelated system messages without rebuilding (AC-9)', async () => {
    const subscribePromise = supabaseChannels.subscribe({});
    const channel = createdChannels[0];
    await emitStatus(channel, 'SUBSCRIBED');
    await subscribePromise;

    const systemCallback = channel.bindings.find((b) => b.event === 'system').callback;
    systemCallback({ extension: 'postgres_changes', status: 'ok', message: 'Subscribed to PostgreSQL' });
    systemCallback({ extension: 'broadcast', status: 'error', message: 'unrelated table: devices' });
    await flushMicrotasks();

    expect(supabase.removeChannel).not.toHaveBeenCalled();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('logs a postgres_changes error that names no monitored table without rebuilding (AC-9)', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const subscribePromise = supabaseChannels.subscribe({});
    const channel = createdChannels[0];
    await emitStatus(channel, 'SUBSCRIBED');
    await subscribePromise;

    const systemCallback = channel.bindings.find((b) => b.event === 'system').callback;
    systemCallback({ extension: 'postgres_changes', status: 'error', message: 'some unexpected server error' });
    await flushMicrotasks();

    expect(errorSpy).toHaveBeenCalled();
    expect(supabase.removeChannel).not.toHaveBeenCalled();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('ignores system errors from a stale/replaced channel', async () => {
    const subscribePromise = supabaseChannels.subscribe({});
    const firstChannel = createdChannels[0];
    await emitStatus(firstChannel, 'SUBSCRIBED');
    await subscribePromise;
    const staleSystemCallback = firstChannel.bindings.find((b) => b.event === 'system').callback;

    await supabaseChannels.unsubscribe();
    const secondSubscribe = supabaseChannels.subscribe({});
    const secondChannel = createdChannels[1];

    staleSystemCallback({ extension: 'postgres_changes', status: 'error', message: 'table: devices' });
    await flushMicrotasks();

    expect(supabase.channel).toHaveBeenCalledTimes(2);
    expect(supabaseChannels.excludedTables.has('devices')).toBe(false);

    await emitStatus(secondChannel, 'SUBSCRIBED');
    await secondSubscribe;
  });

  test('defers system recovery until an in-flight join settles', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const subscribePromise = supabaseChannels.subscribe({});
    const firstChannel = createdChannels[0];
    const systemCallback = firstChannel.bindings.find((b) => b.event === 'system').callback;

    systemCallback({
      extension: 'postgres_changes',
      status: 'error',
      message: 'table: youtubeChannelsImages',
    });
    await flushMicrotasks();

    // Join is still in flight: no teardown/rebuild yet.
    expect(supabaseChannels.pendingSystemRecovery).toBe(true);
    expect(supabase.channel).toHaveBeenCalledTimes(1);

    await emitStatus(firstChannel, 'SUBSCRIBED');
    await subscribePromise;
    await flushMicrotasks();

    expect(supabase.channel).toHaveBeenCalledTimes(2);
    const secondChannel = createdChannels[1];
    const secondTables = secondChannel.bindings
      .filter((b) => b.event === 'postgres_changes')
      .map((b) => b.filter.table);
    expect(secondTables).not.toContain('youtubeChannelsImages');

    await emitStatus(secondChannel, 'SUBSCRIBED');
  });

  test('can exclude a second broken table reported by the rebuilt channel without looping', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const subscribePromise = supabaseChannels.subscribe({});
    const firstChannel = createdChannels[0];
    await emitStatus(firstChannel, 'SUBSCRIBED');
    await subscribePromise;

    firstChannel.bindings.find((b) => b.event === 'system').callback({
      extension: 'postgres_changes',
      status: 'error',
      message: 'table: youtubeChannelsImages',
    });
    await flushMicrotasks();
    const secondChannel = createdChannels[1];
    await emitStatus(secondChannel, 'SUBSCRIBED');
    await flushMicrotasks();

    secondChannel.bindings.find((b) => b.event === 'system').callback({
      extension: 'postgres_changes',
      status: 'error',
      message: 'table: cableChannels',
    });
    await flushMicrotasks();

    expect(supabase.channel).toHaveBeenCalledTimes(3);
    const thirdChannel = createdChannels[2];
    const thirdTables = thirdChannel.bindings
      .filter((b) => b.event === 'postgres_changes')
      .map((b) => b.filter.table);
    expect(thirdTables).not.toContain('youtubeChannelsImages');
    expect(thirdTables).not.toContain('cableChannels');
    expect(thirdTables).toHaveLength(MONITORED_TABLES.length - 2);

    await emitStatus(thirdChannel, 'SUBSCRIBED');

    // Firing the same already-excluded table error again must not trigger another rebuild (m4).
    thirdChannel.bindings.find((b) => b.event === 'system').callback({
      extension: 'postgres_changes',
      status: 'error',
      message: 'table: youtubeChannelsImages',
    });
    await flushMicrotasks();
    expect(supabase.channel).toHaveBeenCalledTimes(3);
  });

  test('intentional unsubscribe() during runSystemRecovery teardown cancels the rebuild (m3)', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    let resolveRemove;
    const removePromise = new Promise((resolve) => {
      resolveRemove = resolve;
    });

    const subscribePromise = supabaseChannels.subscribe({});
    const firstChannel = createdChannels[0];
    await emitStatus(firstChannel, 'SUBSCRIBED');
    await subscribePromise;

    supabase.removeChannel.mockReturnValueOnce(removePromise);
    firstChannel.bindings.find((b) => b.event === 'system').callback({
      extension: 'postgres_changes',
      status: 'error',
      message: 'table: youtubeChannelsImages',
    });
    await flushMicrotasks();
    expect(supabase.removeChannel).toHaveBeenCalledWith(firstChannel);

    // Intentional unsubscribe runs while recovery awaits removeChannel.
    await supabaseChannels.unsubscribe();
    resolveRemove();
    await flushMicrotasks();

    expect(supabase.channel).toHaveBeenCalledTimes(1);
    expect(supabaseChannels.isConnected()).toBe(false);
  });
});
