
import { store } from "../../store/store";
import requests from './runtimeRequests';

import utils from '../../utils/utils';
let testCount = 0;

class Roku {
  constructor() {
    this.testCount = testCount;
    this.playStateInterval = null;
    this.currentVideo = null;
    this.currentVideoDuration = 0;
  }

  /**
   * Reads the Roku `media-player` state. Returns `null` (never throws) when this
   * client is not on the `Noky` Wi-Fi, Roku does not answer, or the XML does not
   * contain the expected `player` node. `data === 'state'` returns only the state
   * string; otherwise the whole player object is returned.
   */
  async getPlayState(data) {
    // Roku is only reachable over the local Wi-Fi; skip the request elsewhere.
    if (store.getState().wifiNameSt === 'Noky') {
      try {
        const playState = await requests.getRokuData('media-player');
        const player = playState?.status === 200 ? playState.data?.player : null;
        if (player) {
          if (data === 'state') {
            return player.state ?? null;
          } else {
            return player;
          }
        } else {
          return null;
        }
      } catch (err) {
        return null;
      }
    } else {
      return null;
    }
  }

  /**
   * Returns the id of the app active on Roku, or `null` when the response is
   * missing/incomplete. Side effect: if the active app is not YouTube while a
   * YouTube video is still selected, the selection is cleared in Supabase.
   * An incomplete response returns early so it can never clear the selection.
   */
  async getActiveApp() {
    try {
      const activeApp = await requests.getRokuData('active-app');
      const activeAppId = activeApp?.status === 200 ? activeApp.data?.['active-app']?.app?.id : null;
      if (activeAppId) {
        const selectedVideoId = store.getState().selectionsSt.find(el => el.table === 'youtubeVideos')?.id;
        const youtubeAppId = store.getState().rokuAppsSt.find(app => app.id === 'youtube')?.rokuId;
        if (activeAppId !== youtubeAppId && selectedVideoId) {
          requests.updateSelections({ table: 'youtubeVideos', id: '' });
        }
        return activeAppId;
      } else {
        return null;
      }
    } catch (err) {
      return null;
    }
  }

  /**
   * One polling tick. Publishes `playPosition` while Roku (or the simulation) is
   * playing. Does nothing once the listener has been stopped.
   */
  async runPlayStateListener() {
    if (this.playStateInterval) {
      // Local variable on purpose: a shared module-level value could be left as
      // `null` by a failed live read and then crash the simulation branch.
      let playState;
      if (store.getState().simulatePlayStateSt) {
        this.testCount = this.testCount + 5000;
        playState = {
          position: this.testCount,
          state: this.testCount >= this.currentVideoDuration ? 'stop' : 'play',
        };
      } else {
        playState = await this.getPlayState();
        // The listener may have been stopped (e.g. leadership lost) while the
        // request was in flight; a late answer must not publish a stale position.
        if (!this.playStateInterval) return;
      }
      if (playState) {
        console.log('escuchando');
        switch (playState.state) {
          case 'play':
            requests.updateSelections({ table: 'playPosition', id: parseInt(playState.position) });
            break;
          case 'pause':
            break;
          case 'stop':
            break;
          default:
            break;
        }
      }
    }
  }

  /**
   * Starts polling for `currentVideo`. Ignores videos without a usable
   * `duration` string (nothing to track and `utils.timeToMs` would throw).
   */
  async startPlayStateListener(currentVideo) {
    if (typeof currentVideo?.duration !== 'string' || currentVideo.duration.trim() === '') {
      return;
    }
    // Never leave a previous interval running (it would leak and double-poll).
    this.stopPlayStateListener();
    this.currentVideo = currentVideo;
    this.currentVideoDuration = utils.timeToMs(currentVideo.duration);
    console.log('playstatelistener started');
    // The interval must exist BEFORE the first poll: `runPlayStateListener`
    // gates on `this.playStateInterval`, so polling first would be a silent no-op
    // and delay the first update by a full interval.
    this.playStateInterval = setInterval(async () => {
      this.runPlayStateListener();
    }, 5000);
    this.runPlayStateListener();
  }

  refreshCounter() {
    this.testCount = testCount;
  }

  async stopPlayStateListener() {
    if (this.playStateInterval) {
      clearInterval(this.playStateInterval);
      this.playStateInterval = null;
      this.refreshCounter();
    }
  }

  async updatePlayStateInSelections() {
    const rokuPlayState = await this.getPlayState('state');
    if (rokuPlayState) {
      // `selectionsSt` rows may not be loaded yet, so every lookup is optional.
      if (rokuPlayState !== store.getState().selectionsSt.find(el => el.table === 'playState')?.id) {
        requests.updateSelections({ table: 'playState', id: rokuPlayState });
      }
      if (rokuPlayState !== 'pause' && rokuPlayState !== 'play' && store.getState().selectionsSt.find(el => el.table === 'youtubeVideos')?.id) {
        requests.updateSelections({ table: 'youtubeVideos', id: '' });
      }
    }
  }

  async updateActiveAppInSelections(simulate = false) {
    let rokuActiveApp;
    if (simulate) {
      rokuActiveApp = '837';
    } else {
      rokuActiveApp = await this.getActiveApp();
    }
    if (rokuActiveApp && rokuActiveApp !== store.getState().selectionsSt.find(el => el.table === 'rokuApps')?.id) {
      console.log('activeApp changed');
      requests.updateSelections({ table: 'rokuApps', id: rokuActiveApp });
    }
  }

  async updateDataInSelections() {
    await this.updatePlayStateInSelections();
    if (store.getState().simulatePlayStateSt) {
      await this.updateActiveAppInSelections(true);
    } else {
      await this.updateActiveAppInSelections(false);
    }
  }

  /**
   * Restarts polling for the currently selected YouTube video. Always stops any
   * running interval first; only starts a new one when the selected video exists
   * in `youtubeVideosSt` and has a `duration` (otherwise there is nothing to track).
   */
  async activatePlayStateListener() {
    this.stopPlayStateListener();
    const youtubeVideosSelectedId = store.getState().selectionsSt.find(el => el.table === 'youtubeVideos')?.id;
    if (youtubeVideosSelectedId) {
      const youtubeVideosSelected = store.getState().youtubeVideosSt.find(el => el.id === youtubeVideosSelectedId);
      if (typeof youtubeVideosSelected?.duration === 'string' && youtubeVideosSelected.duration.trim() !== '') {
        this.startPlayStateListener(youtubeVideosSelected);
      }
    }
  }
}
const roku = new Roku();
export default roku;
