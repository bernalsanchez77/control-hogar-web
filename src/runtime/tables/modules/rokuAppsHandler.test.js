jest.mock('../../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

jest.mock('../../global/runtimeRequests', () => ({
  __esModule: true,
  default: {
    fetchRoku: jest.fn(),
    sendIfttt: jest.fn(),
    updateSelections: jest.fn(),
    updateTable: jest.fn(),
  },
}));

jest.mock('../../global/statusbar', () => ({
  __esModule: true,
  default: {
    updateAppSelected: jest.fn(),
  },
}));

import { store } from '../../../store/store';
import requests from '../../global/runtimeRequests';
import Statusbar from '../../global/statusbar';
import handleRokuApps from './rokuAppsHandler';

describe('rokuAppsHandler (S02-07)', () => {
  let mockState;

  beforeEach(() => {
    mockState = {
      wifiNameSt: 'Noky',
      isAppSt: false,
      rokuAppsSt: [
        { id: 'youtube', label: 'YouTube', rokuId: '837' },
        { id: 'netflix', label: 'Netflix', rokuId: '12' },
      ],
      selectionsSt: [{ table: 'youtubeVideos', id: 'vid-1' }],
      youtubeVideosSt: [
        { id: 'vid-1', queue: 1 },
        { id: 'vid-2', queue: 0 },
      ],
      setRokuSearchModeSt: jest.fn(),
    };
    store.getState.mockImplementation(() => mockState);
    requests.fetchRoku.mockResolvedValue(undefined);
    requests.sendIfttt.mockResolvedValue(undefined);
    requests.updateSelections.mockResolvedValue(undefined);
    requests.updateTable.mockResolvedValue(undefined);
    Statusbar.updateAppSelected.mockImplementation(() => {});
  });

  test('unknown app ID not in rokuAppsSt does not throw and clears active YouTube selection and queue (AC-5)', async () => {
    await expect(handleRokuApps.external({}, { id: 'unknown-999' }, 'UPDATE')).resolves.toBeUndefined();

    expect(requests.fetchRoku).toHaveBeenCalledWith({ key: 'launch', value: 'unknown-999' });
    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'youtubeVideos', id: '' });
    expect(requests.updateTable).toHaveBeenCalledWith({ id: 'vid-1', table: 'youtubeVideos', queue: 0 });
  });

  test('YouTube app ID preserves active YouTube selection and queue (AC-5)', async () => {
    await handleRokuApps.external({}, { id: '837' }, 'UPDATE');

    expect(requests.updateSelections).not.toHaveBeenCalled();
    expect(requests.updateTable).not.toHaveBeenCalled();
  });

  test('setRokuSearchModeSt("roku") runs in internal (even on web/non-leader) and not in external (AC-6)', async () => {
    await handleRokuApps.external({}, { id: '12' }, 'UPDATE');
    expect(mockState.setRokuSearchModeSt).not.toHaveBeenCalled();

    handleRokuApps.internal({}, { id: '12' }, 'UPDATE');
    expect(mockState.setRokuSearchModeSt).toHaveBeenCalledWith('roku');
  });

  test('internal updates Statusbar.updateAppSelected only when isAppSt && app (m1)', () => {
    mockState.isAppSt = true;

    handleRokuApps.internal({}, { id: '12' }, 'UPDATE');
    expect(Statusbar.updateAppSelected).toHaveBeenCalledWith('Netflix');

    Statusbar.updateAppSelected.mockClear();
    handleRokuApps.internal({}, { id: 'unknown-999' }, 'UPDATE');
    expect(Statusbar.updateAppSelected).not.toHaveBeenCalled();
  });
});
