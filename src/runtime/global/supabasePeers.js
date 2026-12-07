import supabase from './supabaseClientPeers';
import requests from './runtimeRequests';
import { store } from '../../store/store';
import timeSync from '../../utils/timeSync';
import utils from '../../utils/utils';

/**
 * Manages the Supabase Presence ('peers') channel, repairs userDevices drift,
 * and elects/persists the active leader in `selections` (`table: 'leader'`).
 *
 * Only the client that computes itself as `expectedLeader` performs drift
 * repairs and leader writes during a debounced `sync` pass.
 */
class PeersChannel {
  constructor() {
    this.reconnectTimeout = null;
    this.syncTimeout = null;
    // Records our presence timestamp when a `sync` pass writes BOTH our own
    // `userDevices.date` and `selections.leader` concurrently. Used to stop
    // `presenceDateChange` from starting Roku a second time if the `selections`
    // Realtime event arrives before `userDevices` Realtime.
    this.pendingLeaderClaimDate = null;
  }

  /**
   * Consumes the pending leader-claim timestamp if it matches `date` (ignoring
   * timezone suffixes like `+00:00` or `Z` added by Postgres). Returns true at
   * most once so subsequent presence updates are unaffected.
   */
  consumePendingLeaderClaimDate(date) {
    if (!this.pendingLeaderClaimDate || !date) return false;
    if (String(date).slice(0, 19) === String(this.pendingLeaderClaimDate).slice(0, 19)) {
      this.pendingLeaderClaimDate = null;
      return true;
    }
    return false;
  }

  getPeers() {
    return store.getState().supabasePeersSt.presenceState();
  }

  getRealPeers(presenceState) {
    const allPresences = Object.values(presenceState).flat();
    const uniquePeersMap = new Map();
    allPresences.forEach((peer) => {
      const existingPeer = uniquePeersMap.get(peer.id);
      if (!existingPeer) {
        uniquePeersMap.set(peer.id, peer);
      } else {
        const peerLastUpdated = new Date(peer.updatedAt || peer.date).getTime();
        const existingLastUpdated = new Date(existingPeer.updatedAt || existingPeer.date).getTime();
        if (peerLastUpdated > existingLastUpdated) {
          uniquePeersMap.set(peer.id, peer);
        }
      }
    });
    return Array.from(uniquePeersMap.values());
  }

  /**
   * Tears down the active peers channel and pending timers.
   * Clears `supabasePeersSt` BEFORE `supabase.removeChannel(channel)` because
   * removal synchronously/asynchronously emits `CLOSED`; checking
   * `supabasePeersSt !== channel` in callbacks prevents intentional teardown
   * (e.g. during `restart()`) from triggering a reconnect or dereferencing null.
   */
  killPeersChannel() {
    if (this.syncTimeout) {
      clearTimeout(this.syncTimeout);
      this.syncTimeout = null;
    }
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.pendingLeaderClaimDate = null;
    const channel = store.getState().supabasePeersSt;
    if (channel) {
      store.getState().setSupabasePeersSt(null);
      supabase.removeChannel(channel);
    }
  }
  removeChannel(channel) {
    supabase.removeChannel(channel);
  }

  subscribeToPeersChannel() {
    if (store.getState().isRestartingSt) return;
    if (store.getState().supabasePeersSt?.state === 'joining' || store.getState().supabasePeersSt?.state === 'joined') return;
    // Capture this channel instance so async sync/status callbacks can ignore
    // events from stale/replaced channels after teardown or reconnect.
    const channel = supabase.channel('peers', {
      config: {
        presence: {
          key: store.getState().userNameDevicesSt, // identifying the user
        },
      },
    });
    store.getState().setSupabasePeersSt(channel);
    channel.on('presence', { event: 'sync' }, () => {
      if (this.syncTimeout) {
        clearTimeout(this.syncTimeout);
      }
      this.syncTimeout = setTimeout(() => {
        this.syncTimeout = null;
        if (store.getState().supabasePeersSt !== channel) return;
        let expectedLeader;
        const tableLeader = store.getState().selectionsSt.find(el => el.table === 'leader')?.id;
        const currentUser = store.getState().userNameDevicesSt;
        let usersInPresence = this.getRealPeers(channel.presenceState());
        store.getState().setPeersSt(usersInPresence);
        console.log('Users in presence:', usersInPresence);
        const tableLeaderIsInPresence = usersInPresence.some(user => user.id === tableLeader);
        const usersInTable = store.getState().userDevicesSt;
        console.log('Users in table:', usersInTable);
        let newLeaderIsMe = false;
        const usersToSetInPresenceFalse = usersInTable.filter(user =>
          !usersInPresence.some(userInPresence => (userInPresence.id) === user.id) &&
          (user.isInPresence === true || user.isConnectedToNoky === true || user.isInForeground === true)
        );
        const usersToSetInPresenceTrue = usersInTable.filter(user => {
          const presenceData = usersInPresence.find(up => up.id === user.id);
          if (!presenceData) return false;
          return user.isInPresence === false || user.date.slice(0, -6) !== presenceData.date;
        });
        if (usersToSetInPresenceFalse.length > 0) {
          console.log('Users to set isInPresence to false:', usersToSetInPresenceFalse);
        } else {
          console.log('No users to set isInPresence to false.');
        }
        if (usersToSetInPresenceTrue.length > 0) {
          console.log('Users to set isInPresence to true:', usersToSetInPresenceTrue);
        } else {
          console.log('No users to set isInPresence to true.');
        }
        if (tableLeaderIsInPresence) {
          expectedLeader = utils.getExpectedLeader(usersInTable, usersInPresence);
        } else {
          expectedLeader = utils.getExpectedLeader(usersInTable, usersInPresence, tableLeader);
        }
        // Require a truthy `currentUser` so an uninitialized user cannot match
        // `expectedLeader === undefined` when no eligible row exists.
        if (currentUser && expectedLeader === currentUser) {
          console.log('I am the expected leader, I update the table');
          newLeaderIsMe = true;
        } else {
          console.log('I am not the expected leader, I don\'t update the table');
        }
        if (newLeaderIsMe) {
          let updatedSelfPresenceDate = null;
          if (usersToSetInPresenceFalse.length > 0 || usersToSetInPresenceTrue.length > 0) {
            usersToSetInPresenceFalse.forEach(user => {
              requests.updateTable({
                id: user.id,
                table: 'userDevices',
                date: user.date,
                isInForeground: false,
                wifiName: user.wifiName,
                networkType: user.networkType,
                isConnectedToNoky: false,
                isInPresence: false,
                screenSelected: user.screenSelected,
                isConnectedToInternet: true,
                initDate: user.initDate
              });
            });
            usersToSetInPresenceTrue.forEach(user => {
              const presenceData = usersInPresence.find(u => u.id === user.id);
              if (user.id === currentUser) {
                updatedSelfPresenceDate = presenceData.date;
                requests.updateTable({
                  id: currentUser,
                  table: 'userDevices',
                  date: presenceData.date,
                  isInForeground: store.getState().isInForegroundSt,
                  wifiName: store.getState().wifiNameSt,
                  networkType: store.getState().networkTypeSt,
                  isConnectedToNoky: store.getState().isConnectedToNokySt,
                  isInPresence: true,
                  screenSelected: store.getState().screenSelectedSt,
                  isConnectedToInternet: true,
                  initDate: user.initDate
                });
              } else {
                requests.updateTable({
                  id: user.id,
                  table: 'userDevices',
                  date: presenceData.date,
                  isInForeground: user.isInForeground,
                  wifiName: user.wifiName,
                  networkType: user.networkType,
                  // `usersToSetInPresenceFalse` clears `isConnectedToNoky` to `false` while
                  // preserving `wifiName`, so peer-repairing a returning user must re-derive
                  // `isConnectedToNoky` from `user.wifiName` instead of copying the stale `false`.
                  isConnectedToNoky: user.wifiName === 'Noky',
                  isInPresence: true,
                  screenSelected: user.screenSelected,
                  isConnectedToInternet: true,
                  initDate: user.initDate
                });
              }
            });
          }
          // Always check and update `selections.leader` on the same `sync` pass
          // as drift repair (not inside an `else`), so leader takeover is never
          // skipped when departed/returning peers also need `userDevices` updates.
          if (tableLeader === currentUser) {
            console.log('Selected leader is correct.');
          } else {
            console.log(`Table leader (${tableLeader}) is incorrect. I am updating it to myself: ${currentUser}`);
            this.pendingLeaderClaimDate = updatedSelfPresenceDate;
            requests.updateSelections({ table: 'leader', id: currentUser });
          }
        }
      }, 500);
    })
      .subscribe(async (status) => {
        if (store.getState().supabasePeersSt !== channel) return;
        switch (status) {
          case 'SUBSCRIBED':
            console.log(store.getState().userNameDevicesSt + ' subscribed at: ', timeSync.getSyncedIsoString());
            await channel.track({
              id: store.getState().userNameDevicesSt,
              date: timeSync.getSyncedIsoString()
            });
            break;
          case 'CHANNEL_ERROR':
          case 'TIMED_OUT':
          case 'CLOSED':
            console.log(`Peers channel ${status}.`);
            // Tear down cleanly first, then schedule a single 3s retry only when
            // online and not restarting (avoid blind reconnect loops offline).
            this.killPeersChannel();
            if (!store.getState().isRestartingSt && store.getState().isConnectedToInternetSt && !this.reconnectTimeout) {
              console.log('Attempting reconnect in 3s...');
              this.reconnectTimeout = setTimeout(() => {
                this.reconnectTimeout = null;
                if (!store.getState().isRestartingSt && store.getState().isConnectedToInternetSt) {
                  this.subscribeToPeersChannel();
                }
              }, 3000);
            }
            break;
          default:
            console.warn('Subscription status change:', status);
        }
      });
  }

  async trackPeers(date) {
    if (store.getState().supabasePeersSt?.track) {
      await store.getState().supabasePeersSt.track({
        id: store.getState().userNameDevicesSt,
        date,
        isConnectedToNoky: store.getState().isConnectedToNokySt,
        isInForeground: store.getState().isInForegroundSt,
        isLeader: store.getState().selectionsSt.find(el => el.table === 'leader')?.id === store.getState().userNameDevicesSt,
        updatedAt: timeSync.getSyncedIsoString()
      });
    }
  }
}
const peersChannelInstance = new PeersChannel();
export default peersChannelInstance;
