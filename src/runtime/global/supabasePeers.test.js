jest.mock('./supabaseClientPeers', () => ({
  __esModule: true,
  default: {
    channel: jest.fn(),
    removeChannel: jest.fn(),
  },
}));

jest.mock('./runtimeRequests', () => ({
  __esModule: true,
  default: {
    updateTable: jest.fn(),
    updateSelections: jest.fn(),
  },
}));

jest.mock('../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

jest.mock('../../utils/timeSync', () => ({
  __esModule: true,
  default: {
    getSyncedIsoString: jest.fn(),
  },
}));

jest.mock('../../utils/utils', () => ({
  __esModule: true,
  default: {
    getExpectedLeader: jest.fn(),
  },
}));

import supabase from './supabaseClientPeers';
import requests from './runtimeRequests';
import { store } from '../../store/store';
import timeSync from '../../utils/timeSync';
import utils from '../../utils/utils';
import peersChannel from './supabasePeers';

describe('PeersChannel presence sync, leader write, and reconnect handling', () => {
  let mockState;
  let createdChannels;

  const createMockChannel = (presenceData = {}) => {
    const channel = {
      state: 'joined',
      syncCallback: null,
      statusCallback: null,
      presenceState: jest.fn(() => presenceData),
      track: jest.fn().mockResolvedValue(undefined),
      on: jest.fn((event, filter, cb) => {
        if (event === 'presence' && filter?.event === 'sync') {
          channel.syncCallback = cb;
        }
        return channel;
      }),
      subscribe: jest.fn((cb) => {
        channel.statusCallback = cb;
        return channel;
      }),
    };
    return channel;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    createdChannels = [];
    peersChannel.syncTimeout = null;
    peersChannel.reconnectTimeout = null;
    peersChannel.pendingLeaderClaimDate = null;

    mockState = {
      supabasePeersSt: null,
      userNameDevicesSt: 'user-b',
      selectionsSt: [{ table: 'leader', id: 'user-a' }],
      userDevicesSt: [
        {
          id: 'user-a',
          date: '2026-11-24T10:00:00+00:00',
          isInPresence: true,
          isInForeground: true,
          wifiName: 'Noky',
          networkType: 'wifi',
          screenSelected: 's1',
          initDate: '2026-11-24T09:00:00+00:00',
        },
        {
          id: 'user-b',
          date: '2026-11-24T10:01:00+00:00',
          isInPresence: true,
          isInForeground: true,
          wifiName: 'Noky',
          networkType: 'wifi',
          screenSelected: 's1',
          initDate: '2026-11-24T09:01:00+00:00',
        },
      ],
      isInForegroundSt: true,
      wifiNameSt: 'Noky',
      networkTypeSt: 'wifi',
      screenSelectedSt: 's1',
      isConnectedToInternetSt: true,
      isRestartingSt: false,
      setSupabasePeersSt: jest.fn((ch) => { mockState.supabasePeersSt = ch; }),
      setPeersSt: jest.fn(),
    };

    store.getState.mockImplementation(() => mockState);
    timeSync.getSyncedIsoString.mockReturnValue('2026-11-24T10:01:00');
    utils.getExpectedLeader.mockReturnValue('user-b');
    requests.updateTable.mockResolvedValue(undefined);
    requests.updateSelections.mockResolvedValue(undefined);

    supabase.channel.mockImplementation(() => {
      const ch = createMockChannel({
        'user-b': [{ id: 'user-b', date: '2026-11-24T10:01:00' }],
      });
      createdChannels.push(ch);
      return ch;
    });
    supabase.removeChannel.mockImplementation(() => {});
  });

  afterEach(() => {
    if (peersChannel.syncTimeout) {
      clearTimeout(peersChannel.syncTimeout);
      peersChannel.syncTimeout = null;
    }
    if (peersChannel.reconnectTimeout) {
      clearTimeout(peersChannel.reconnectTimeout);
      peersChannel.reconnectTimeout = null;
    }
    peersChannel.pendingLeaderClaimDate = null;
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('presence loss repairs userDevices drift AND updates selections.leader on the same sync', () => {
    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];

    channel.syncCallback();
    jest.advanceTimersByTime(500);

    const updatePayload = requests.updateTable.mock.calls[0][0];
    expect(updatePayload).toEqual(
      expect.objectContaining({
        id: 'user-a',
        table: 'userDevices',
        isInPresence: false,
        wifiName: 'Noky',
      })
    );
    expect('isConnectedToNoky' in updatePayload).toBe(false);
    expect(requests.updateSelections).toHaveBeenCalledTimes(1);
    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'leader', id: 'user-b' });
  });

  test('repeated sync events within 500ms debounce to a single leader update', () => {
    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];

    channel.syncCallback();
    jest.advanceTimersByTime(200);
    channel.syncCallback();
    jest.advanceTimersByTime(200);
    channel.syncCallback();
    jest.advanceTimersByTime(500);

    expect(requests.updateSelections).toHaveBeenCalledTimes(1);
    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'leader', id: 'user-b' });
  });

  test('missing leader row in selectionsSt does not throw during sync and updates leader to expectedLeader', () => {
    mockState.selectionsSt = [];
    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];

    expect(() => {
      channel.syncCallback();
      jest.advanceTimersByTime(500);
    }).not.toThrow();

    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'leader', id: 'user-b' });
  });

  test.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])(
    '%s while online cleans up channel and schedules a single 3s reconnect',
    async (status) => {
      peersChannel.subscribeToPeersChannel();
      const firstChannel = createdChannels[0];

      await firstChannel.statusCallback(status);
      // Duplicate status on stale channel should be ignored
      await firstChannel.statusCallback(status);

      expect(supabase.removeChannel).toHaveBeenCalledTimes(1);
      expect(supabase.removeChannel).toHaveBeenCalledWith(firstChannel);
      expect(mockState.supabasePeersSt).toBeNull();
      expect(supabase.channel).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(3000);

      expect(supabase.channel).toHaveBeenCalledTimes(2);
    }
  );

  test('CHANNEL_ERROR while offline cleans up channel and does NOT schedule reconnect', async () => {
    mockState.isConnectedToInternetSt = false;
    peersChannel.subscribeToPeersChannel();
    const firstChannel = createdChannels[0];

    await firstChannel.statusCallback('CHANNEL_ERROR');
    jest.advanceTimersByTime(5000);

    expect(supabase.removeChannel).toHaveBeenCalledTimes(1);
    expect(mockState.supabasePeersSt).toBeNull();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('killPeersChannel() clears pending syncTimeout and does not reconnect when removeChannel emits CLOSED', () => {
    supabase.removeChannel.mockImplementation((ch) => {
      if (ch?.statusCallback) {
        ch.statusCallback('CLOSED');
      }
    });

    peersChannel.subscribeToPeersChannel();
    const firstChannel = createdChannels[0];
    firstChannel.syncCallback();

    expect(() => {
      peersChannel.killPeersChannel();
      jest.advanceTimersByTime(5000);
    }).not.toThrow();

    expect(mockState.supabasePeersSt).toBeNull();
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('does not subscribe or reconnect while isRestartingSt is true', async () => {
    mockState.isRestartingSt = true;
    peersChannel.subscribeToPeersChannel();
    expect(supabase.channel).not.toHaveBeenCalled();

    mockState.isRestartingSt = false;
    peersChannel.subscribeToPeersChannel();
    const firstChannel = createdChannels[0];
    mockState.isRestartingSt = true;

    await firstChannel.statusCallback('CLOSED');
    jest.advanceTimersByTime(5000);

    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  test('SUBSCRIBED calls channel.track on the active channel and ignores a stale channel', async () => {
    peersChannel.subscribeToPeersChannel();
    const firstChannel = createdChannels[0];

    await firstChannel.statusCallback('SUBSCRIBED');
    expect(firstChannel.track).toHaveBeenCalledTimes(1);
    expect(firstChannel.track).toHaveBeenCalledWith({
      id: 'user-b',
      date: '2026-11-24T10:01:00',
    });

    // Simulate channel replacement; stale SUBSCRIBED must be ignored
    mockState.supabasePeersSt = createMockChannel();
    await firstChannel.statusCallback('SUBSCRIBED');
    expect(firstChannel.track).toHaveBeenCalledTimes(1);
  });

  test('when getExpectedLeader returns undefined (even with empty/undefined userNameDevicesSt), sync does not write selections or userDevices', () => {
    utils.getExpectedLeader.mockReturnValue(undefined);
    mockState.userNameDevicesSt = undefined;

    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];

    channel.syncCallback();
    jest.advanceTimersByTime(500);

    expect(requests.updateSelections).not.toHaveBeenCalled();
    expect(requests.updateTable).not.toHaveBeenCalled();
  });

  test('claiming leadership alongside own userDevices.date update records pendingLeaderClaimDate once', () => {
    mockState.userDevicesSt[1].date = '2026-11-24T09:59:00+00:00';
    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];

    channel.syncCallback();
    jest.advanceTimersByTime(500);

    expect(requests.updateTable).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-b', table: 'userDevices', date: '2026-11-24T10:01:00' })
    );
    expect(requests.updateSelections).toHaveBeenCalledWith({ table: 'leader', id: 'user-b' });
    expect(peersChannel.consumePendingLeaderClaimDate('2026-11-24T10:01:00+00:00')).toBe(true);
    expect(peersChannel.consumePendingLeaderClaimDate('2026-11-24T10:01:00+00:00')).toBe(false);
  });

  test('peer-repaired reconnect with wifiName "Noky" preserves wifiName and omits isConnectedToNoky (AC-3)', () => {
    mockState.userDevicesSt[0] = {
      ...mockState.userDevicesSt[0],
      isInPresence: false,
      isInForeground: true,
      wifiName: 'Noky',
      networkType: 'wifi',
      screenSelected: 's2',
      initDate: '2026-11-24T09:00:00+00:00',
    };
    supabase.channel.mockImplementation(() => {
      const ch = createMockChannel({
        'user-a': [{ id: 'user-a', date: '2026-11-24T10:02:00' }],
        'user-b': [{ id: 'user-b', date: '2026-11-24T10:01:00' }],
      });
      createdChannels.push(ch);
      return ch;
    });

    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];
    channel.syncCallback();
    jest.advanceTimersByTime(500);

    const payload = requests.updateTable.mock.calls.find(c => c[0].id === 'user-a')[0];
    expect(payload).toEqual({
      id: 'user-a',
      table: 'userDevices',
      date: '2026-11-24T10:02:00',
      isInForeground: true,
      wifiName: 'Noky',
      networkType: 'wifi',
      isInPresence: true,
      screenSelected: 's2',
      isConnectedToInternet: true,
      initDate: '2026-11-24T09:00:00+00:00',
    });
    expect('isConnectedToNoky' in payload).toBe(false);
  });

  test.each(['OtherWifi', null])(
    'peer-repaired reconnect with non-Noky wifiName (%p) preserves wifiName and omits isConnectedToNoky (AC-3)',
    (wifiName) => {
      mockState.userDevicesSt[0] = {
        ...mockState.userDevicesSt[0],
        isInPresence: false,
        isInForeground: false,
        wifiName,
        networkType: 'cellular',
        screenSelected: 's3',
        initDate: '2026-11-24T09:00:00+00:00',
      };
      supabase.channel.mockImplementation(() => {
        const ch = createMockChannel({
          'user-a': [{ id: 'user-a', date: '2026-11-24T10:03:00' }],
          'user-b': [{ id: 'user-b', date: '2026-11-24T10:01:00' }],
        });
        createdChannels.push(ch);
        return ch;
      });

      peersChannel.subscribeToPeersChannel();
      const channel = createdChannels[0];
      channel.syncCallback();
      jest.advanceTimersByTime(500);

      const payload = requests.updateTable.mock.calls.find(c => c[0].id === 'user-a')[0];
      expect(payload).toEqual({
        id: 'user-a',
        table: 'userDevices',
        date: '2026-11-24T10:03:00',
        isInForeground: false,
        wifiName,
        networkType: 'cellular',
        isInPresence: true,
        screenSelected: 's3',
        isConnectedToInternet: true,
        initDate: '2026-11-24T09:00:00+00:00',
      });
      expect('isConnectedToNoky' in payload).toBe(false);
    }
  );

  test('self-repair writes wifiName from wifiNameSt and omits isConnectedToNoky key (AC-3)', () => {
    mockState.wifiNameSt = 'Cometa';
    mockState.userDevicesSt[1] = {
      ...mockState.userDevicesSt[1],
      isInPresence: false,
      wifiName: 'Noky',
    };

    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];
    channel.syncCallback();
    jest.advanceTimersByTime(500);

    const payload = requests.updateTable.mock.calls.find(c => c[0].id === 'user-b')[0];
    expect(payload).toEqual(
      expect.objectContaining({
        id: 'user-b',
        table: 'userDevices',
        isInPresence: true,
        wifiName: 'Cometa',
      })
    );
    expect('isConnectedToNoky' in payload).toBe(false);
  });

  test('absent row with legacy isConnectedToNoky: true (and isInPresence: false, isInForeground: false) triggers zero updateTable writes (F-4)', () => {
    mockState.userDevicesSt[0] = {
      ...mockState.userDevicesSt[0],
      isInPresence: false,
      isInForeground: false,
      isConnectedToNoky: true,
    };

    peersChannel.subscribeToPeersChannel();
    const channel = createdChannels[0];
    channel.syncCallback();
    jest.advanceTimersByTime(500);

    expect(requests.updateTable).not.toHaveBeenCalled();
  });

  test('trackPeers(date) tracks wifiName from wifiNameSt and omits isConnectedToNoky (F-2)', async () => {
    const activeChannel = createMockChannel({});
    mockState.supabasePeersSt = activeChannel;
    mockState.wifiNameSt = 'Noky';

    await peersChannel.trackPeers('2026-12-07T10:00:00');

    expect(activeChannel.track).toHaveBeenCalledTimes(1);
    const tracked = activeChannel.track.mock.calls[0][0];
    expect(tracked).toEqual({
      id: 'user-b',
      date: '2026-12-07T10:00:00',
      wifiName: 'Noky',
      isInForeground: true,
      isLeader: false,
      updatedAt: '2026-11-24T10:01:00',
    });
    expect('isConnectedToNoky' in tracked).toBe(false);
  });
});
