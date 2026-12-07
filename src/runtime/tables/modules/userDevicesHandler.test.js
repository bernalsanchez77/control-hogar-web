jest.mock('../../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

jest.mock('../../global/runtimeRequests', () => ({
  __esModule: true,
  default: {
    updateSelections: jest.fn(),
  },
}));

jest.mock('../../global/roku', () => ({
  __esModule: true,
  default: {
    playStateInterval: null,
    activatePlayStateListener: jest.fn(),
    stopPlayStateListener: jest.fn(),
    updateDataInSelections: jest.fn(),
  },
}));

jest.mock('../../../utils/utils', () => ({
  __esModule: true,
  default: {
    getExpectedLeader: jest.fn(),
  },
}));

jest.mock('../../global/statusbar', () => ({
  __esModule: true,
  default: {
    updatePlayState: jest.fn(),
    updateScreenSelected: jest.fn(),
    updateScreenState: jest.fn(),
    updateMuteState: jest.fn(),
    updateAppSelected: jest.fn(),
  },
}));

jest.mock('../../global/backgroundService', () => ({
  __esModule: true,
  default: {
    getPermissions: jest.fn(),
    startWifiNameListener: jest.fn(),
    startNetworkTypeListener: jest.fn(),
  },
}));

jest.mock('../../global/supabasePeers', () => ({
  __esModule: true,
  default: {
    subscribeToPeersChannel: jest.fn(),
    killPeersChannel: jest.fn(),
    removeChannel: jest.fn(),
    consumePendingLeaderClaimDate: jest.fn(),
  },
}));

jest.mock('../../global/lifecycle', () => ({
  __esModule: true,
  default: {
    startEventListeners: jest.fn(),
  },
}));

import { store } from '../../../store/store';
import requests from '../../global/runtimeRequests';
import roku from '../../global/roku';
import utils from '../../../utils/utils';
import supabasePeers from '../../global/supabasePeers';
import handleUserDevices from './userDevicesHandler';
import { handleLeaderChange } from './leaderHandler';

describe('handleUserDevices presenceDateChange and restart coordination', () => {
  let mockState;

  beforeEach(() => {
    jest.useFakeTimers();
    mockState = {
      userDevicesSt: [{ id: 'user-a', date: '2026-11-24T10:00:00Z', wifiName: 'Noky', isInPresence: true }],
      peersSt: [{ id: 'user-a', date: '2026-11-24T10:00:00Z' }],
      wifiNameSt: 'Noky',
      isRestartingSt: false,
      isInForegroundSt: true,
      isConnectedToInternetIntervalSt: null,
      supabasePeersSt: { id: 'mock-channel' },
      setIsRestartingSt: jest.fn((v) => { mockState.isRestartingSt = v; }),
      setIsLoadingMessageShowingSt: jest.fn(),
      setIsConnectedToInternetIntervalSt: jest.fn(),
      setSupabasePeersSt: jest.fn((v) => { mockState.supabasePeersSt = v; }),
    };
    store.getState.mockImplementation(() => mockState);
    utils.getExpectedLeader.mockReturnValue('user-a');
    requests.updateSelections.mockResolvedValue(undefined);
    roku.activatePlayStateListener.mockImplementation(() => {});
    roku.updateDataInSelections.mockResolvedValue(undefined);
    supabasePeers.killPeersChannel.mockImplementation(() => {});
    supabasePeers.removeChannel.mockImplementation(() => {});
    supabasePeers.consumePendingLeaderClaimDate.mockReturnValue(false);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('when newly gaining leadership (leader !== userNameDevice), presenceDateChange does not duplicate updateSelections or start Roku before handleLeaderChange', async () => {
    const userBefore = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T09:00:00Z' };
    const userNow = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T10:00:00Z' };

    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-b');

    expect(requests.updateSelections).not.toHaveBeenCalled();
    expect(roku.activatePlayStateListener).not.toHaveBeenCalled();
    expect(roku.updateDataInSelections).not.toHaveBeenCalled();
  });

  test('when returning as already-elected Noky leader (leader === userNameDevice), presenceDateChange starts Roku once without duplicating updateSelections', async () => {
    const userBefore = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T09:00:00Z' };
    const userNow = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T10:00:00Z' };

    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');

    expect(requests.updateSelections).not.toHaveBeenCalled();
    expect(roku.activatePlayStateListener).toHaveBeenCalledTimes(1);
    expect(roku.updateDataInSelections).toHaveBeenCalledTimes(1);
  });

  test('restart() delegates peers teardown to supabasePeers.killPeersChannel()', async () => {
    const userBefore = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T09:00:00Z' };
    const userNow = { id: 'user-a', isConnectedToInternet: false, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T09:00:00Z' };

    const restartPromise = handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');
    expect(supabasePeers.killPeersChannel).toHaveBeenCalledTimes(1);
    expect(supabasePeers.removeChannel).not.toHaveBeenCalled();

    jest.advanceTimersByTime(2000);
    await restartPromise;
  });

  test('when selections leader change arrives before userDevices presenceDateChange, Roku starts once total', async () => {
    supabasePeers.consumePendingLeaderClaimDate.mockReturnValueOnce(true);

    await handleLeaderChange({ table: 'leader', id: 'user-b' }, { table: 'leader', id: 'user-a' }, 'UPDATE', 'user-a');

    const userBefore = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T09:00:00Z' };
    const userNow = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T10:00:00Z' };
    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');

    expect(supabasePeers.consumePendingLeaderClaimDate).toHaveBeenCalledWith('2026-11-24T10:00:00Z');
    expect(roku.activatePlayStateListener).toHaveBeenCalledTimes(1);
    expect(roku.updateDataInSelections).toHaveBeenCalledTimes(1);
  });

  test('presence-loss drift update (isInPresence: true -> false, isInForeground: true -> false) when leader !== userNameDevice does not duplicate updateSelections or query Roku', async () => {
    const userBefore = {
      id: 'user-b',
      isConnectedToInternet: true,
      initDate: '2026-11-24T09:00:00Z',
      date: '2026-11-24T09:00:00Z',
      wifiName: 'Noky',
      networkType: 'wifi',
      isInPresence: true,
      isInForeground: true,
    };
    const userNow = {
      ...userBefore,
      isInPresence: false,
      isInForeground: false,
    };

    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-b');

    expect(requests.updateSelections).not.toHaveBeenCalled();
    expect(roku.updateDataInSelections).not.toHaveBeenCalled();
  });

  test('presence-loss drift update (isInPresence: true -> false, isInForeground: true -> false) when leader === userNameDevice does not duplicate updateSelections or query Roku', async () => {
    const userBefore = {
      id: 'user-b',
      isConnectedToInternet: true,
      initDate: '2026-11-24T09:00:00Z',
      date: '2026-11-24T09:00:00Z',
      wifiName: 'Noky',
      networkType: 'wifi',
      isInPresence: true,
      isInForeground: true,
    };
    const userNow = {
      ...userBefore,
      isInPresence: false,
      isInForeground: false,
    };

    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');

    expect(requests.updateSelections).not.toHaveBeenCalled();
    expect(roku.updateDataInSelections).not.toHaveBeenCalled();
  });

  test('resuming to foreground while not in presence still triggers restart()', async () => {
    const userBefore = {
      id: 'user-a',
      isConnectedToInternet: true,
      initDate: '2026-11-24T09:00:00Z',
      date: '2026-11-24T09:00:00Z',
      wifiName: 'Noky',
      networkType: 'wifi',
      isInPresence: false,
      isInForeground: false,
    };
    const userNow = {
      ...userBefore,
      isInForeground: true,
    };

    const restartPromise = handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');
    expect(supabasePeers.killPeersChannel).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(2000);
    await restartPromise;
  });

  test('when wifiNameSt is not "Noky", presenceDateChange as already-elected leader does not start Roku (AC-4)', async () => {
    mockState.wifiNameSt = 'Cometa';
    const userBefore = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T09:00:00Z' };
    const userNow = { id: 'user-a', isConnectedToInternet: true, initDate: '2026-11-24T09:00:00Z', date: '2026-11-24T10:00:00Z' };

    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');

    expect(roku.activatePlayStateListener).not.toHaveBeenCalled();
    expect(roku.updateDataInSelections).not.toHaveBeenCalled();
  });

  test('isInForegroundChange as current leader while in presence queries Roku when wifiNameSt === "Noky" and skips when off Noky (AC-4, m2)', async () => {
    const userBefore = {
      id: 'user-a',
      isConnectedToInternet: true,
      initDate: '2026-11-24T09:00:00Z',
      date: '2026-11-24T09:00:00Z',
      wifiName: 'Noky',
      networkType: 'wifi',
      isInPresence: true,
      isInForeground: false,
    };
    const userNow = {
      ...userBefore,
      isInForeground: true,
    };

    mockState.wifiNameSt = 'Noky';
    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');
    expect(roku.updateDataInSelections).toHaveBeenCalledTimes(1);

    roku.updateDataInSelections.mockClear();
    mockState.wifiNameSt = 'Cometa';
    await handleUserDevices(userBefore, userNow, 'UPDATE', 'user-a', 'user-a');
    expect(roku.updateDataInSelections).not.toHaveBeenCalled();
  });
});
