jest.mock('../../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

jest.mock('../../global/roku', () => ({
  __esModule: true,
  default: {
    playStateInterval: null,
    activatePlayStateListener: jest.fn(),
    stopPlayStateListener: jest.fn(),
  },
}));

jest.mock('../../global/runtimeRequests', () => ({
  __esModule: true,
  default: {
    fetchRoku: jest.fn(),
    updateSelections: jest.fn(),
    updateTable: jest.fn(),
  },
}));

import { store } from '../../../store/store';
import roku from '../../global/roku';
import requests from '../../global/runtimeRequests';
import handleYoutubeVideos from './youtubeVideosHandler';

describe('youtubeVideosHandler (S02-07)', () => {
  let mockState;

  beforeEach(() => {
    jest.useFakeTimers();
    mockState = {
      rokuAppsSt: [{ id: 'youtube', label: 'Youtube', rokuId: '837' }],
      simulatePlayStateSt: false,
    };
    store.getState.mockImplementation(() => mockState);
    roku.playStateInterval = null;
    roku.activatePlayStateListener.mockImplementation(() => {
      roku.playStateInterval = 123;
    });
    roku.stopPlayStateListener.mockImplementation(() => {
      roku.playStateInterval = null;
    });
    requests.fetchRoku.mockResolvedValue(undefined);
    requests.updateSelections.mockResolvedValue(undefined);
    requests.updateTable.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('launching a video keeps playStateInterval alive across external -> internal and launches YouTube on Roku (AC-1, m1)', async () => {
    const newItem = { table: 'youtubeVideos', id: 'vid-1' };

    await handleYoutubeVideos.external({}, newItem, 'UPDATE');
    handleYoutubeVideos.internal({}, newItem, 'UPDATE');

    expect(requests.fetchRoku).toHaveBeenCalledWith({
      key: 'launch',
      value: '837',
      params: { contentID: 'vid-1' },
    });
    expect(roku.activatePlayStateListener).toHaveBeenCalledTimes(1);
    expect(roku.stopPlayStateListener).not.toHaveBeenCalled();
    expect(roku.playStateInterval).toBe(123);

    jest.advanceTimersByTime(1000);
    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playState', id: 'play' });
    expect(requests.updateTable).toHaveBeenCalledWith({ table: 'youtubeVideos', id: 'vid-1' });
  });

  test('clearing a video stops active playStateInterval in internal and sends Stop in external (AC-1)', async () => {
    roku.playStateInterval = 456;
    const newItem = { table: 'youtubeVideos', id: '' };

    await handleYoutubeVideos.external({ id: 'vid-1' }, newItem, 'UPDATE');
    handleYoutubeVideos.internal({ id: 'vid-1' }, newItem, 'UPDATE');

    expect(requests.fetchRoku).toHaveBeenCalledWith({ key: 'keypress', value: 'Stop' });
    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playState', id: 'stop' });
    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'playPosition', id: '0' });
    expect(roku.stopPlayStateListener).toHaveBeenCalledTimes(1);
    expect(roku.playStateInterval).toBeNull();
  });

  test('clearing a video is a safe no-op in internal when playStateInterval is already null (m1)', () => {
    roku.playStateInterval = null;

    handleYoutubeVideos.internal({ id: 'vid-1' }, { table: 'youtubeVideos', id: '' }, 'UPDATE');

    expect(roku.stopPlayStateListener).not.toHaveBeenCalled();
  });

  test('missing Youtube entry in rokuAppsSt does not throw or call fetchRoku with undefined (AC-2)', async () => {
    mockState.rokuAppsSt = [];
    const newItem = { table: 'youtubeVideos', id: 'vid-1' };

    await expect(handleYoutubeVideos.external({}, newItem, 'UPDATE')).resolves.toBeUndefined();

    expect(requests.fetchRoku).not.toHaveBeenCalled();
    expect(roku.activatePlayStateListener).toHaveBeenCalledTimes(1);
  });
});
