import lifecycle from './lifecycle';
import { store } from '../../store/store';
import requests from '../../global/globalRequests';
import utils from '../../utils/utils';
import BackgroundService from '../global/backgroundService';
import perfTimer from '../../utils/perfTimer';

jest.mock('../../global/globalRequests', () => ({
  __esModule: true,
  default: {
    updateTable: jest.fn(),
    getRokuData: jest.fn(),
  },
}));

jest.mock('../../utils/utils', () => ({
  __esModule: true,
  default: {
    getIsConnectedToInternet: jest.fn(),
  },
}));

jest.mock('../global/backgroundService', () => ({
  __esModule: true,
  default: {
    getWifiName: jest.fn(),
    getNetworkType: jest.fn(),
  },
}));

jest.mock('../../utils/perfTimer', () => ({
  __esModule: true,
  default: {
    start: jest.fn(),
    mark: jest.fn(),
    reset: jest.fn(),
  },
}));

describe('lifecycle.onResume', () => {
  beforeEach(() => {
    store.setState({
      isAppSt: true,
      isPcSt: false,
      isInForegroundSt: false,
      isConnectedToInternetSt: true,
      wifiNameSt: 'Noky',
      networkTypeSt: 'wifi',
      userNameDevicesSt: 'Bernal Cel',
      isInPresenceSt: true,
      screenSelectedSt: 'teleSala',
      isLoadingSt: false,
      userDevicesSt: [{ id: 'Bernal Cel', date: '2026-12-08T12:00:00' }],
    });

    utils.getIsConnectedToInternet.mockResolvedValue(true);
    BackgroundService.getWifiName.mockResolvedValue('Noky');
    BackgroundService.getNetworkType.mockResolvedValue('wifi');
    requests.updateTable.mockResolvedValue({ status: 200 });
    requests.getRokuData.mockResolvedValue(null);
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('emits resumeStart, single connectionUpdated, and resumeComplete around onResume', async () => {
    // Simulate useLoad finishing load() once isLoadingSt transitions to true
    const unsub = store.subscribe((state, prev) => {
      if (state.isLoadingSt && !prev.isLoadingSt) {
        Promise.resolve().then(() => store.getState().setIsLoadingSt(false));
      }
    });

    await lifecycle.onResume();
    unsub();

    expect(perfTimer.start).toHaveBeenCalledWith('resume', 'resumeStart');
    expect(perfTimer.mark).toHaveBeenCalledWith('resume', 'connectionUpdated');
    expect(perfTimer.mark).toHaveBeenCalledWith('resume', 'resumeComplete');
    expect(perfTimer.reset).toHaveBeenCalledWith('resume');
    expect(requests.updateTable).toHaveBeenCalledTimes(1);
  });

  test('emits connectionUpdated only once even when unknown-wifi triggers a second updateConnection()', async () => {
    BackgroundService.getWifiName
      .mockResolvedValueOnce('unknown-wifi')
      .mockResolvedValueOnce('Noky');

    const unsub = store.subscribe((state, prev) => {
      if (state.isLoadingSt && !prev.isLoadingSt) {
        Promise.resolve().then(() => store.getState().setIsLoadingSt(false));
      }
    });

    await lifecycle.onResume();
    unsub();

    const connectionUpdatedCalls = perfTimer.mark.mock.calls.filter(
      ([flow, label]) => flow === 'resume' && label === 'connectionUpdated'
    );
    expect(connectionUpdatedCalls).toHaveLength(1);
    expect(perfTimer.mark).toHaveBeenCalledWith('resume', 'resumeComplete');
    expect(perfTimer.reset).toHaveBeenCalledWith('resume');
  });
});
