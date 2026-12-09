import React from 'react';
import { render, act } from '@testing-library/react';
import { useLoad } from './useLoad';
import { store } from '../../../store/store';
import requests from '../../global/initRequests';
import supabaseChannels from '../../global/supabaseChannels';
import viewRouter from '../../global/viewRouter';
import Tables from '../../../runtime/tables/tables';
import perfTimer from '../../../utils/perfTimer';

const mockErudaInit = jest.fn();

const EXPECTED_TABLES = [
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

jest.mock('eruda', () => ({
  __esModule: true,
  default: {
    init: (...args) => mockErudaInit(...args),
  },
}));

jest.mock('../../global/initRequests', () => ({
  __esModule: true,
  default: {
    getTable: jest.fn(),
    updateTable: jest.fn(),
  },
}));

jest.mock('../../global/supabaseChannels', () => ({
  __esModule: true,
  default: {
    subscribe: jest.fn(),
  },
}));

jest.mock('../../global/viewRouter', () => ({
  __esModule: true,
  default: {
    onHdmiSalaTableChange: jest.fn(),
  },
}));

jest.mock('../../../runtime/tables/tables', () => ({
  __esModule: true,
  default: {
    onSelectionsTableChange: jest.fn(),
    onHdmiSalaTableChange: jest.fn(),
    onUserDevicesTableChange: jest.fn(),
    onScreensTableChange: jest.fn(),
    onYoutubeVideosTableChange: jest.fn(),
    onDevicesTableChange: jest.fn(),
  },
}));

jest.mock('./events/events', () => ({
  __esModule: true,
  default: {
    onNavigationBack: jest.fn(),
    onVolumeUp: jest.fn(),
    onVolumeDown: jest.fn(),
  },
}));

jest.mock('../../../utils/timeSync', () => ({
  __esModule: true,
  default: {
    getSyncedIsoString: jest.fn(() => '2026-12-08T12:00:00'),
  },
}));

jest.mock('../../../utils/perfTimer', () => ({
  __esModule: true,
  default: {
    start: jest.fn(),
    mark: jest.fn(),
    reset: jest.fn(),
  },
}));

function LoadHarness() {
  useLoad();
  return null;
}

const flushPromises = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('useLoad', () => {
  beforeEach(() => {
    localStorage.clear();
    store.setState({
      isLoadInitializedSt: false,
      isLoadingMessageShowingSt: true,
      isLoadingSt: false,
      isAppSt: false,
      userNameDevicesSt: 'Bernal Cel',
      isInForegroundSt: true,
      wifiNameSt: 'Noky',
      networkTypeSt: 'wifi',
      screenSelectedSt: 'teleSala',
      userDevicesSt: [{ id: 'Bernal Cel', date: '2026-12-08T12:00:00' }],
      selectionsSt: [{ table: 'hdmiSala', id: 'roku' }],
      supabaseTimeoutSt: false,
      screensSt: [],
      viewSt: { selected: '', cable: { channels: { category: [] } }, roku: { apps: { selected: '', youtube: { mode: '', channel: '' } } }, devices: { device: '' } },
    });

    mockErudaInit.mockReset();
    requests.getTable.mockReset();
    requests.updateTable.mockReset();
    supabaseChannels.subscribe.mockReset();
    viewRouter.onHdmiSalaTableChange.mockReset();
    Object.values(Tables).forEach((handler) => handler.mockReset());

    requests.getTable.mockResolvedValue({
      status: 200,
      data: [
        { table: 'hdmiSala', id: 'roku' },
        { table: 'cache', id: 'off' },
      ],
    });
    requests.updateTable.mockResolvedValue({ status: 200 });
    supabaseChannels.subscribe.mockResolvedValue({ success: true, msg: 'SUBSCRIBED' });
    viewRouter.onHdmiSalaTableChange.mockResolvedValue();
  });

  test.each(['owner', 'guest', '', null])(
    'does not import or initialize eruda when user-type is %p',
    async (userType) => {
      if (userType !== null) {
        localStorage.setItem('user-type', userType);
      }

      render(<LoadHarness />);
      await flushPromises();

      expect(mockErudaInit).not.toHaveBeenCalled();
    }
  );

  test('dynamically imports and initializes eruda when user-type is dev without blocking load', async () => {
    localStorage.setItem('user-type', 'dev');

    render(<LoadHarness />);
    await flushPromises();

    expect(mockErudaInit).toHaveBeenCalledTimes(1);
    expect(perfTimer.mark).toHaveBeenCalledWith('cold-start', 'loadStart');
    expect(perfTimer.mark).toHaveBeenCalledWith('cold-start', 'uiVisible');
    expect(perfTimer.mark).toHaveBeenCalledWith('cold-start', 'loadComplete');
    expect(perfTimer.reset).toHaveBeenCalledWith('cold-start');
  });

  test('does not re-emit cold-start perf marks on subsequent resume load(false)', async () => {
    localStorage.setItem('user-type', 'owner');

    render(<LoadHarness />);
    await flushPromises();

    perfTimer.mark.mockClear();
    perfTimer.reset.mockClear();

    await act(async () => {
      store.getState().setIsLoadingSt(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(perfTimer.mark).not.toHaveBeenCalledWith('cold-start', expect.any(String));
  });

  test('subscribes to the multiplexed channel once per load with callbacks for all 10 tables (AC-1, AC-7)', async () => {
    render(<LoadHarness />);
    await flushPromises();

    expect(supabaseChannels.subscribe).toHaveBeenCalledTimes(1);

    const tableCallbacks = supabaseChannels.subscribe.mock.calls[0][0];
    expect(Object.keys(tableCallbacks).sort()).toEqual([...EXPECTED_TABLES].sort());

    // A resume load reuses the same single subscribe API (not one call per table).
    await act(async () => {
      store.getState().setIsLoadingSt(true);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(supabaseChannels.subscribe).toHaveBeenCalledTimes(2);
  });

  test('routes INSERT/UPDATE events to Zustand and the matching Tables handler (AC-2)', async () => {
    render(<LoadHarness />);
    await flushPromises();

    const tableCallbacks = supabaseChannels.subscribe.mock.calls[0][0];
    const screenChange = {
      eventType: 'UPDATE',
      old: { id: 'screen-1', name: 'Sala' },
      new: { id: 'screen-1', name: 'Sala 2' },
    };

    await act(async () => {
      await tableCallbacks.screens(screenChange);
    });

    expect(store.getState().screensSt).toContainEqual(screenChange.new);
    expect(Tables.onScreensTableChange).toHaveBeenCalledWith(
      screenChange.old,
      screenChange.new,
      'UPDATE'
    );

    const rokuAppsChange = {
      eventType: 'INSERT',
      old: null,
      new: { id: 'netflix', name: 'Netflix' },
    };

    await act(async () => {
      await tableCallbacks.rokuApps(rokuAppsChange);
    });

    expect(store.getState().rokuAppsSt).toContainEqual(rokuAppsChange.new);
  });

  test('ignores DELETE events and does not touch Zustand or Tables handlers', async () => {
    render(<LoadHarness />);
    await flushPromises();

    const tableCallbacks = supabaseChannels.subscribe.mock.calls[0][0];
    const devicesBefore = store.getState().devicesSt;

    await act(async () => {
      await tableCallbacks.devices({
        eventType: 'DELETE',
        old: { id: 'device-1' },
        new: { id: 'device-1' },
      });
    });

    expect(store.getState().devicesSt).toBe(devicesBefore);
    expect(Tables.onDevicesTableChange).not.toHaveBeenCalled();
  });

  test('reloads skipped tables when the channel recovers from a timeout (background recovery)', async () => {
    render(<LoadHarness />);
    await flushPromises();

    // Simulate a cold start that timed out before hydrating screens/hdmiSala.
    await act(async () => {
      store.setState({
        screensSt: [],
        hdmiSalaSt: [],
        supabaseTimeoutSt: true,
        isLoadingSt: false,
      });
    });

    supabaseChannels.subscribe.mockClear();
    requests.getTable.mockClear();

    await act(async () => {
      store.getState().supabaseSetTimeoutSt(false);
      for (let i = 0; i < 80; i += 1) {
        await Promise.resolve();
      }
    });

    expect(supabaseChannels.subscribe).toHaveBeenCalledTimes(1);
    expect(requests.getTable).toHaveBeenCalled();
    expect(store.getState().screensSt.length).toBeGreaterThan(0);
  });

  test('TIMED_OUT on cold start with the real empty userDevicesSt does not throw or write userDevices (AC-7)', async () => {
    const unhandledRejections = [];
    const onUnhandledRejection = (reason) => unhandledRejections.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      store.setState({ userDevicesSt: '' });
      supabaseChannels.subscribe.mockResolvedValue({ success: false, msg: 'TIMED_OUT' });

      render(<LoadHarness />);
      await flushPromises();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(unhandledRejections).toEqual([]);
      expect(requests.updateTable).not.toHaveBeenCalled();
      expect(store.getState().isLoadingSt).toBe(false);
    } finally {
      process.removeListener('unhandledRejection', onUnhandledRejection);
    }
  });
});
