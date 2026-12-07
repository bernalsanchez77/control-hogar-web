jest.mock('./runtimeRequests', () => ({
  __esModule: true,
  default: {
    getRokuData: jest.fn(),
    updateSelections: jest.fn(),
  },
}));

jest.mock('../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

import requests from './runtimeRequests';
import { store } from '../../store/store';
import roku from './roku';

describe('Roku polling and selection-sync hardening', () => {
  let mockState;

  const flush = async () => {
    // Let pending promise continuations (awaited getRokuData calls) settle.
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  };

  const playerResponse = (state, position = '1000') => ({
    status: 200,
    data: { player: { state, position } },
  });

  const activeAppResponse = (appId) => ({
    status: 200,
    data: { 'active-app': { app: { id: appId } } },
  });

  beforeEach(() => {
    jest.useFakeTimers();
    mockState = {
      wifiNameSt: 'Noky',
      simulatePlayStateSt: false,
      selectionsSt: [],
      youtubeVideosSt: [],
      rokuAppsSt: [{ id: 'youtube', rokuId: '837' }],
    };
    store.getState.mockImplementation(() => mockState);
    requests.getRokuData.mockResolvedValue(null);
    requests.updateSelections.mockResolvedValue(undefined);
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    roku.stopPlayStateListener();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('selection sync with missing selectionsSt rows (AC-1)', () => {
    test('updatePlayStateInSelections does not throw and writes playState when rows are missing', async () => {
      requests.getRokuData.mockResolvedValue(playerResponse('play'));

      await expect(roku.updatePlayStateInSelections()).resolves.toBeUndefined();

      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playState', id: 'play' });
    });

    test('updatePlayStateInSelections does not clear youtubeVideos when no video is selected', async () => {
      requests.getRokuData.mockResolvedValue(playerResponse('stop'));

      await expect(roku.updatePlayStateInSelections()).resolves.toBeUndefined();

      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playState', id: 'stop' });
      expect(requests.updateSelections).not.toHaveBeenCalledWith({ table: 'youtubeVideos', id: '' });
    });

    test('updatePlayStateInSelections clears a selected video when Roku reports stop', async () => {
      mockState.selectionsSt = [
        { table: 'playState', id: 'play' },
        { table: 'youtubeVideos', id: 'video-1' },
      ];
      requests.getRokuData.mockResolvedValue(playerResponse('stop'));

      await roku.updatePlayStateInSelections();

      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'youtubeVideos', id: '' });
    });

    test('updateActiveAppInSelections does not throw and writes rokuApps when the row is missing', async () => {
      requests.getRokuData.mockResolvedValue(activeAppResponse('12'));

      await expect(roku.updateActiveAppInSelections(false)).resolves.toBeUndefined();

      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'rokuApps', id: '12' });
    });

    test('updateDataInSelections survives a fully empty selectionsSt', async () => {
      requests.getRokuData.mockImplementation(async (param) =>
        param === 'media-player' ? playerResponse('play') : activeAppResponse('12')
      );

      await expect(roku.updateDataInSelections()).resolves.toBeUndefined();

      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playState', id: 'play' });
      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'rokuApps', id: '12' });
    });
  });

  describe('play-state listener lifecycle (AC-2)', () => {
    test('runs the first poll immediately, repeats every 5000 ms, and stops cleanly', async () => {
      requests.getRokuData.mockResolvedValue(playerResponse('pause'));

      await roku.startPlayStateListener({ duration: '05:00' });
      await flush();
      expect(requests.getRokuData).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(5000);
      await flush();
      expect(requests.getRokuData).toHaveBeenCalledTimes(2);

      await roku.stopPlayStateListener();
      jest.advanceTimersByTime(15000);
      await flush();
      expect(requests.getRokuData).toHaveBeenCalledTimes(2);
      expect(roku.playStateInterval).toBeNull();
    });

    test('ignores a poll response that arrives after the listener was stopped', async () => {
      let resolvePoll;
      requests.getRokuData.mockImplementation(
        () => new Promise((resolve) => { resolvePoll = resolve; })
      );

      await roku.startPlayStateListener({ duration: '05:00' });
      await flush();
      await roku.stopPlayStateListener();
      resolvePoll(playerResponse('play', '4000'));
      await flush();

      expect(requests.updateSelections).not.toHaveBeenCalledWith(
        expect.objectContaining({ table: 'playPosition' })
      );
    });

    test('does not throw or start an interval when the video has no duration', async () => {
      await expect(roku.startPlayStateListener({})).resolves.toBeUndefined();

      expect(roku.playStateInterval).toBeNull();
    });
  });

  describe('simulation mode (AC-3)', () => {
    test('does not throw after a failed live poll left the play state null', async () => {
      requests.getRokuData.mockResolvedValue(null);
      await roku.startPlayStateListener({ duration: '05:00' });
      jest.advanceTimersByTime(5000);
      await flush();

      mockState.simulatePlayStateSt = true;
      await expect(roku.runPlayStateListener()).resolves.toBeUndefined();

      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playPosition', id: 5000 });
    });

    test('stops publishing positions once the simulated position reaches the video duration', async () => {
      mockState.simulatePlayStateSt = true;
      await roku.startPlayStateListener({ duration: '00:10' });
      await flush();
      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playPosition', id: 5000 });

      requests.updateSelections.mockClear();
      await roku.runPlayStateListener();

      expect(requests.updateSelections).not.toHaveBeenCalled();
    });
  });

  describe('activatePlayStateListener guards (AC-4)', () => {
    let startSpy;

    beforeEach(() => {
      startSpy = jest.spyOn(roku, 'startPlayStateListener').mockResolvedValue(undefined);
    });

    test('does not start a listener when no video is selected', async () => {
      await roku.activatePlayStateListener();

      expect(startSpy).not.toHaveBeenCalled();
      expect(roku.playStateInterval).toBeNull();
    });

    test('does not start a listener when the selected video is missing from youtubeVideosSt', async () => {
      mockState.selectionsSt = [{ table: 'youtubeVideos', id: 'video-1' }];

      await roku.activatePlayStateListener();

      expect(startSpy).not.toHaveBeenCalled();
    });

    test('does not start a listener when the selected video has no duration', async () => {
      mockState.selectionsSt = [{ table: 'youtubeVideos', id: 'video-1' }];
      mockState.youtubeVideosSt = [{ id: 'video-1', duration: '' }];

      await roku.activatePlayStateListener();

      expect(startSpy).not.toHaveBeenCalled();
    });

    test('starts the listener for a selected video with a valid duration', async () => {
      const video = { id: 'video-1', duration: '05:00' };
      mockState.selectionsSt = [{ table: 'youtubeVideos', id: 'video-1' }];
      mockState.youtubeVideosSt = [video];

      await roku.activatePlayStateListener();

      expect(startSpy).toHaveBeenCalledWith(video);
    });

    test('stops an already running interval even when no new listener can start', async () => {
      startSpy.mockRestore();
      await roku.startPlayStateListener({ duration: '05:00' });
      expect(roku.playStateInterval).not.toBeNull();

      await roku.activatePlayStateListener();

      expect(roku.playStateInterval).toBeNull();
    });
  });

  describe('getPlayState / getActiveApp guards (AC-5)', () => {
    test('getPlayState returns null without calling Roku when not on Noky Wi-Fi', async () => {
      mockState.wifiNameSt = 'Cometa';
      await expect(roku.getPlayState('state')).resolves.toBeNull();

      mockState.wifiNameSt = '';
      await expect(roku.getPlayState('state')).resolves.toBeNull();

      expect(requests.getRokuData).not.toHaveBeenCalled();
    });

    test('getPlayState returns the state string or the whole player object', async () => {
      requests.getRokuData.mockResolvedValue(playerResponse('play'));

      await expect(roku.getPlayState('state')).resolves.toBe('play');
      await expect(roku.getPlayState()).resolves.toEqual({ state: 'play', position: '1000' });
    });

    test('getPlayState returns null for missing player XML, non-200, or rejection', async () => {
      requests.getRokuData.mockResolvedValueOnce({ status: 200, data: {} });
      await expect(roku.getPlayState('state')).resolves.toBeNull();

      requests.getRokuData.mockResolvedValueOnce({ status: 500, data: {} });
      await expect(roku.getPlayState('state')).resolves.toBeNull();

      requests.getRokuData.mockRejectedValueOnce(new Error('boom'));
      await expect(roku.getPlayState('state')).resolves.toBeNull();
    });

    test('getActiveApp returns null and keeps the selected video when the XML is incomplete', async () => {
      mockState.selectionsSt = [{ table: 'youtubeVideos', id: 'video-1' }];
      requests.getRokuData.mockResolvedValue({ status: 200, data: {} });

      await expect(roku.getActiveApp()).resolves.toBeNull();

      expect(requests.updateSelections).not.toHaveBeenCalled();
    });

    test('getActiveApp returns null for a non-200 response or rejection', async () => {
      requests.getRokuData.mockResolvedValueOnce({ status: 500, data: {} });
      await expect(roku.getActiveApp()).resolves.toBeNull();

      requests.getRokuData.mockRejectedValueOnce(new Error('boom'));
      await expect(roku.getActiveApp()).resolves.toBeNull();
    });

    test('getActiveApp clears the selected video when a non-YouTube app is active', async () => {
      mockState.selectionsSt = [{ table: 'youtubeVideos', id: 'video-1' }];
      requests.getRokuData.mockResolvedValue(activeAppResponse('12'));

      await expect(roku.getActiveApp()).resolves.toBe('12');

      expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'youtubeVideos', id: '' });
    });

    test('getActiveApp keeps the selected video when YouTube is active', async () => {
      mockState.selectionsSt = [{ table: 'youtubeVideos', id: 'video-1' }];
      requests.getRokuData.mockResolvedValue(activeAppResponse('837'));

      await expect(roku.getActiveApp()).resolves.toBe('837');

      expect(requests.updateSelections).not.toHaveBeenCalled();
    });
  });
});
