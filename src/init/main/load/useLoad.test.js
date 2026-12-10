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

const DYNAMIC_TABLES = [
  'selections',
  'hdmiSala',
  'userDevices',
  'screens',
  'youtubeVideos',
  'devices',
];

const CACHEABLE_TABLES = [
  'rokuApps',
  'youtubeChannels',
  'youtubeChannelsImages',
  'cableChannels',
];

const EXPECTED_TABLES = [...DYNAMIC_TABLES, ...CACHEABLE_TABLES];

const CACHE_OFF_SELECTIONS = [
  { table: 'hdmiSala', id: 'roku' },
  { table: 'cache', id: 'off' },
];

const CACHE_ON_SELECTIONS = [
  { table: 'hdmiSala', id: 'roku' },
  { table: 'cache', id: 'on' },
];

const TABLE_ROWS = {
  selections: CACHE_OFF_SELECTIONS,
  hdmiSala: [{ id: 'roku', order: 1 }],
  userDevices: [{ id: 'Bernal Cel', date: '2026-12-08T12:00:00' }],
  screens: [{ id: 'screen-1', order: 1 }],
  youtubeVideos: [{ id: 'video-1', order: 1 }],
  devices: [{ id: 'device-1', order: 1 }],
  rokuApps: [{ id: 'netflix', order: 1 }],
  youtubeChannels: [{ id: 'yt-1', order: 1 }],
  youtubeChannelsImages: [{ id: 'yt-img-1', order: 1 }],
  cableChannels: [{ id: 'cable-1', order: 1 }],
};

const CACHED_STATIC_ROWS = {
  rokuApps: [{ id: 'cached-netflix', order: 9 }],
  youtubeChannels: [{ id: 'cached-yt-1', order: 9 }],
  youtubeChannelsImages: [{ id: 'cached-yt-img-1', order: 9 }],
  cableChannels: [{ id: 'cached-cable-1', order: 9 }],
};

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
    getTables: jest.fn(),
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

const flushPromises = async (ticks = 20) => {
  await act(async () => {
    for (let i = 0; i < ticks; i += 1) {
      await Promise.resolve();
    }
  });
};

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

// Mirrors the real endpoint: only the requested tables come back.
const batchFor = (tables, overrides = {}) => ({
  status: 200,
  data: tables.reduce((data, table) => {
    data[table] = overrides[table] || TABLE_ROWS[table] || [];
    return data;
  }, {}),
});

const mockBatch = (selections = CACHE_OFF_SELECTIONS) => {
  requests.getTables.mockImplementation(async (tables) => batchFor(tables, { selections }));
};

const seedStaticCache = (rows = CACHED_STATIC_ROWS) => {
  Object.entries(rows).forEach(([table, data]) => {
    localStorage.setItem(table, JSON.stringify(data));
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
      hdmiSalaSt: [],
      devicesSt: [],
      rokuAppsSt: [],
      youtubeChannelsSt: [],
      youtubeChannelsImagesSt: [],
      cableChannelsSt: [],
      youtubeVideosSt: [],
      viewSt: { selected: '', cable: { channels: { category: [] } }, roku: { apps: { selected: '', youtube: { mode: '', channel: '' } } }, devices: { device: '' } },
    });

    mockErudaInit.mockReset();
    requests.getTable.mockReset();
    requests.getTables.mockReset();
    requests.updateTable.mockReset();
    supabaseChannels.subscribe.mockReset();
    viewRouter.onHdmiSalaTableChange.mockReset();
    Object.values(Tables).forEach((handler) => handler.mockReset());

    mockBatch();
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
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
      }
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
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
      }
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
    requests.getTables.mockClear();

    await act(async () => {
      store.getState().supabaseSetTimeoutSt(false);
      for (let i = 0; i < 80; i += 1) {
        await Promise.resolve();
      }
    });

    expect(supabaseChannels.subscribe).toHaveBeenCalledTimes(1);
    expect(requests.getTables).toHaveBeenCalled();
    expect(store.getState().screensSt.length).toBeGreaterThan(0);
  });

  test('AC-4: with cache on and every static table cached, one batch fetches only the 6 dynamic tables', async () => {
    seedStaticCache();
    mockBatch(CACHE_ON_SELECTIONS);

    render(<LoadHarness />);
    await flushPromises();

    expect(requests.getTables).toHaveBeenCalledTimes(1);
    expect(requests.getTables.mock.calls[0][0]).toEqual(DYNAMIC_TABLES);

    const expectedBatchRows = { ...TABLE_ROWS, selections: CACHE_ON_SELECTIONS };
    DYNAMIC_TABLES.forEach((table) => {
      expect(store.getState()[`${table}St`]).toEqual(expectedBatchRows[table]);
    });
    CACHEABLE_TABLES.forEach((table) => {
      expect(store.getState()[`${table}St`]).toEqual(CACHED_STATIC_ROWS[table]);
    });

    expect(store.getState().isLoadingMessageShowingSt).toBe(false);
    expect(store.getState().isLoadingSt).toBe(false);
    expect(requests.updateTable).toHaveBeenCalledTimes(1);
  });

  test('AC-5: corrupt or missing static cache entries are fetched once with the dynamic tables and persisted', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      seedStaticCache({
        rokuApps: CACHED_STATIC_ROWS.rokuApps,
        youtubeChannels: CACHED_STATIC_ROWS.youtubeChannels,
      });
      localStorage.setItem('youtubeChannelsImages', '{not valid json');
      localStorage.setItem('cableChannels', JSON.stringify({ not: 'an array' }));
      mockBatch(CACHE_ON_SELECTIONS);

      render(<LoadHarness />);
      await flushPromises();

      expect(consoleError).toHaveBeenCalled();
      expect(requests.getTables).toHaveBeenCalledTimes(1);
      expect(requests.getTables.mock.calls[0][0]).toEqual([
        ...DYNAMIC_TABLES,
        'youtubeChannelsImages',
        'cableChannels',
      ]);

      expect(store.getState().youtubeChannelsImagesSt).toEqual(TABLE_ROWS.youtubeChannelsImages);
      expect(store.getState().cableChannelsSt).toEqual(TABLE_ROWS.cableChannels);
      expect(store.getState().rokuAppsSt).toEqual(CACHED_STATIC_ROWS.rokuApps);
      expect(store.getState().youtubeChannelsSt).toEqual(CACHED_STATIC_ROWS.youtubeChannels);

      expect(JSON.parse(localStorage.getItem('youtubeChannelsImages'))).toEqual(
        TABLE_ROWS.youtubeChannelsImages
      );
      expect(JSON.parse(localStorage.getItem('cableChannels'))).toEqual(TABLE_ROWS.cableChannels);
    } finally {
      consoleError.mockRestore();
    }
  });

  test('AC-6: with cache off, one fallback batch refreshes only the skipped static tables', async () => {
    seedStaticCache();
    mockBatch(CACHE_OFF_SELECTIONS);

    render(<LoadHarness />);
    await flushPromises();

    expect(requests.getTables).toHaveBeenCalledTimes(2);
    expect(requests.getTables.mock.calls[0][0]).toEqual(DYNAMIC_TABLES);
    expect(requests.getTables.mock.calls[1][0]).toEqual(CACHEABLE_TABLES);

    CACHEABLE_TABLES.forEach((table) => {
      expect(store.getState()[`${table}St`]).toEqual(TABLE_ROWS[table]);
      expect(JSON.parse(localStorage.getItem(table))).toEqual(TABLE_ROWS[table]);
    });
    expect(store.getState().isLoadingMessageShowingSt).toBe(false);
    expect(store.getState().isLoadingSt).toBe(false);
  });

  test('AC-6: a failed cache-off fallback keeps cached values without throwing', async () => {
    seedStaticCache();
    requests.getTables
      .mockImplementationOnce(async (tables) => batchFor(tables, { selections: CACHE_OFF_SELECTIONS }))
      .mockResolvedValueOnce({ status: 500, data: { error: 'fallback failed' } });

    render(<LoadHarness />);
    await flushPromises();

    CACHEABLE_TABLES.forEach((table) => {
      expect(store.getState()[`${table}St`]).toEqual(CACHED_STATIC_ROWS[table]);
    });
    expect(store.getState().isLoadingMessageShowingSt).toBe(false);
    expect(store.getState().isLoadingSt).toBe(false);
  });

  test('AC-7: batch fetch and Realtime JOIN overlap and the loading message survives a pending subscribe', async () => {
    const batchDeferred = createDeferred();
    const subscribeDeferred = createDeferred();
    requests.getTables.mockReturnValue(batchDeferred.promise);
    supabaseChannels.subscribe.mockReturnValue(subscribeDeferred.promise);

    render(<LoadHarness />);
    await flushPromises();

    // Both requests started before either settled.
    expect(requests.getTables).toHaveBeenCalledTimes(1);
    expect(supabaseChannels.subscribe).toHaveBeenCalledTimes(1);
    expect(store.getState().isLoadingMessageShowingSt).toBe(true);

    await act(async () => {
      batchDeferred.resolve(batchFor(DYNAMIC_TABLES, { selections: CACHE_OFF_SELECTIONS }));
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
    });

    // Data arrived but Realtime is still pending, so buttons must stay blocked.
    expect(store.getState().isLoadingMessageShowingSt).toBe(true);

    await act(async () => {
      subscribeDeferred.resolve({ success: true, msg: 'SUBSCRIBED' });
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
    });

    expect(store.getState().isLoadingMessageShowingSt).toBe(false);
  });

  test.each([
    ['a 500 response', () => ({ status: 500, data: { error: 'batch failed' } })],
    ['a null transport result', () => null],
    ['an empty payload', () => ({ status: 200, data: null })],
    ['a payload without selections', () => ({ status: 200, data: { screens: [] } })],
  ])('AC-8: a batch failure (%s) clears loading without throwing', async (_label, failure) => {
    const unhandledRejections = [];
    const onUnhandledRejection = (reason) => unhandledRejections.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      // Real cold start: userDevicesSt is still `''` until the table hydrates.
      store.setState({ userDevicesSt: '' });
      requests.getTables.mockResolvedValue(failure());

      render(<LoadHarness />);
      await flushPromises();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(unhandledRejections).toEqual([]);
      expect(store.getState().isLoadingMessageShowingSt).toBe(false);
      expect(store.getState().isLoadingSt).toBe(false);
      expect(store.getState().screensSt).toEqual([]);
      expect(requests.updateTable).not.toHaveBeenCalled();
      expect(viewRouter.onHdmiSalaTableChange).not.toHaveBeenCalled();
    } finally {
      process.removeListener('unhandledRejection', onUnhandledRejection);
    }
  });

  test('m1 (review): a malformed 200 payload on a resume load does not write userDevices', async () => {
    render(<LoadHarness />);
    await flushPromises();

    expect(requests.updateTable).toHaveBeenCalledTimes(1);
    const screensBefore = store.getState().screensSt;

    // Resume load: userDevicesSt is already hydrated, but the batch response
    // comes back 200 with no `selections` array.
    requests.updateTable.mockClear();
    requests.getTables.mockResolvedValue({ status: 200, data: { screens: [] } });

    await act(async () => {
      store.getState().setIsLoadingSt(true);
      for (let i = 0; i < 30; i += 1) {
        await Promise.resolve();
      }
    });

    expect(requests.getTables).toHaveBeenCalledTimes(2);
    expect(requests.updateTable).not.toHaveBeenCalled();
    expect(store.getState().screensSt).toBe(screensBefore);
    expect(store.getState().isLoadingSt).toBe(false);
  });

  test('a missing cache row in selections defaults to the non-cached fallback without throwing', async () => {
    seedStaticCache();
    requests.getTables.mockImplementation(async (tables) => batchFor(tables, {
      selections: [{ table: 'hdmiSala', id: 'roku' }],
    }));

    render(<LoadHarness />);
    await flushPromises();

    expect(requests.getTables).toHaveBeenCalledTimes(2);
    expect(store.getState().isLoadingMessageShowingSt).toBe(false);
    expect(store.getState().isLoadingSt).toBe(false);
  });

  test('TIMED_OUT on cold start with the real empty userDevicesSt does not throw or write userDevices (AC-8)', async () => {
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
