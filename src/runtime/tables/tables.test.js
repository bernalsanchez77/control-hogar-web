import { createUserSlice } from '../../store/slices/userSlice';

jest.mock('../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

jest.mock('../global/roku', () => ({
  __esModule: true,
  default: {
    playStateInterval: null,
    activatePlayStateListener: jest.fn(),
    stopPlayStateListener: jest.fn(),
    updateDataInSelections: jest.fn(),
    getPlayState: jest.fn(),
    updatePlayStateInSelections: jest.fn(),
  },
}));

jest.mock('../global/runtimeRequests', () => ({
  __esModule: true,
  default: {
    fetchRoku: jest.fn(),
    sendIfttt: jest.fn(),
  },
}));

jest.mock('../global/statusbar', () => ({
  __esModule: true,
  default: {
    updatePlayState: jest.fn(),
  },
}));

jest.mock('./modules/screensHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/devicesHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/userDevicesHandler', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('./modules/youtubeVideosHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/rokuAppsHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/toolbarHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/hdmiSalaHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/cableChannelsHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/arrowsHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/levelsHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));
jest.mock('./modules/searchHandler', () => ({ __esModule: true, default: { external: jest.fn(), internal: jest.fn() } }));

import { store } from '../../store/store';
import roku from '../global/roku';
import requests from '../global/runtimeRequests';
import tables from './tables';

const realArrowsHandler = jest.requireActual('./modules/arrowsHandler').default;
const realToolbarHandler = jest.requireActual('./modules/toolbarHandler').default;

describe('Tables leader gate and leader change handling', () => {
  let mockState;

  beforeEach(() => {
    tables.userNameDevice = '';
    mockState = {
      userNameDevicesSt: 'user-a',
      skipLeaderSt: false,
      wifiNameSt: 'Noky',
      selectionsSt: [{ table: 'leader', id: 'user-a' }],
    };
    store.getState.mockImplementation(() => mockState);
    roku.playStateInterval = null;
    roku.activatePlayStateListener.mockImplementation(() => {});
    roku.stopPlayStateListener.mockImplementation(() => {});
    roku.updateDataInSelections.mockResolvedValue(undefined);
    roku.getPlayState.mockResolvedValue('pause');
    roku.updatePlayStateInSelections.mockResolvedValue(undefined);
    requests.fetchRoku.mockResolvedValue(undefined);
    requests.sendIfttt.mockResolvedValue(undefined);
  });

  describe('verifyUser() and handleChange() in leader mode (skipLeaderSt === false)', () => {
    test('non-leader client does not call fn.external and still calls fn.internal, even when leader triggered the change', async () => {
      mockState.userNameDevicesSt = 'user-b';
      mockState.selectionsSt = [{ table: 'leader', id: 'user-a' }];
      const fn = { external: jest.fn().mockResolvedValue(undefined), internal: jest.fn() };

      await tables.handleChange(fn, { id: 'old' }, { id: 'new', triggerUser: 'user-a' }, 'UPDATE');

      expect(fn.external).not.toHaveBeenCalled();
      expect(fn.internal).toHaveBeenCalledTimes(1);
    });

    test('leader client calls both fn.external and fn.internal, even when a non-leader triggered the change', async () => {
      mockState.userNameDevicesSt = 'user-a';
      mockState.selectionsSt = [{ table: 'leader', id: 'user-a' }];
      const fn = { external: jest.fn().mockResolvedValue(undefined), internal: jest.fn() };

      await tables.handleChange(fn, { id: 'old' }, { id: 'new', triggerUser: 'user-b' }, 'UPDATE');

      expect(fn.external).toHaveBeenCalledTimes(1);
      expect(fn.internal).toHaveBeenCalledTimes(1);
    });

    test('missing leader row in selectionsSt denies fn.external and still calls fn.internal', async () => {
      mockState.userNameDevicesSt = 'user-a';
      mockState.selectionsSt = [];
      const fn = { external: jest.fn().mockResolvedValue(undefined), internal: jest.fn() };

      await tables.handleChange(fn, { id: 'old' }, { id: 'new', triggerUser: 'user-a' }, 'UPDATE');

      expect(fn.external).not.toHaveBeenCalled();
      expect(fn.internal).toHaveBeenCalledTimes(1);
    });

    test('empty userNameDevicesSt and empty leader id denies fn.external (does not match empty strings)', async () => {
      mockState.userNameDevicesSt = '';
      mockState.selectionsSt = [{ table: 'leader', id: '' }];
      const fn = { external: jest.fn().mockResolvedValue(undefined), internal: jest.fn() };

      await tables.handleChange(fn, { id: 'old' }, { id: 'new', triggerUser: '' }, 'UPDATE');

      expect(tables.verifyUser('')).toBe(false);
      expect(fn.external).not.toHaveBeenCalled();
      expect(fn.internal).toHaveBeenCalledTimes(1);
    });
  });

  describe('development bypass characterization (skipLeaderSt === true)', () => {
    test('userSlice keeps skipLeaderSt default as true', () => {
      const slice = createUserSlice(jest.fn(), jest.fn());
      expect(slice.skipLeaderSt).toBe(true);
    });

    test('when skipLeaderSt is true, self-triggered command runs fn.external even on a non-leader client', async () => {
      mockState.skipLeaderSt = true;
      mockState.userNameDevicesSt = 'user-b';
      mockState.selectionsSt = [{ table: 'leader', id: 'user-a' }];
      const fn = { external: jest.fn().mockResolvedValue(undefined), internal: jest.fn() };

      await tables.handleChange(fn, { id: 'old' }, { id: 'new', triggerUser: 'user-b' }, 'UPDATE');

      expect(fn.external).toHaveBeenCalledTimes(1);
      expect(fn.internal).toHaveBeenCalledTimes(1);
    });

    test('when skipLeaderSt is true, other-user or missing triggerUser skips fn.external and runs fn.internal', async () => {
      mockState.skipLeaderSt = true;
      mockState.userNameDevicesSt = 'user-a';
      mockState.selectionsSt = [{ table: 'leader', id: 'user-a' }];
      const fn = { external: jest.fn().mockResolvedValue(undefined), internal: jest.fn() };

      await tables.handleChange(fn, { id: 'old' }, { id: 'new', triggerUser: 'user-b' }, 'UPDATE');
      await tables.handleChange(fn, { id: 'old' }, { id: 'new' }, 'UPDATE');

      expect(fn.external).not.toHaveBeenCalled();
      expect(fn.internal).toHaveBeenCalledTimes(2);
    });
  });

  describe('handleChange guards fn.external failures (S02-04)', () => {
    const oldItem = { id: 'old' };
    const newItem = { id: 'new', triggerUser: 'user-a' };
    let errorSpy;

    beforeEach(() => {
      mockState.userNameDevicesSt = 'user-a';
      mockState.selectionsSt = [{ table: 'leader', id: 'user-a' }];
      errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      errorSpy.mockRestore();
    });

    test('async rejection: logs the error, still runs fn.internal once with the same args, and resolves', async () => {
      const fn = { external: jest.fn().mockRejectedValue(new Error('roku down')), internal: jest.fn() };

      await expect(tables.handleChange(fn, oldItem, newItem, 'UPDATE')).resolves.toBeUndefined();

      expect(fn.internal).toHaveBeenCalledTimes(1);
      expect(fn.internal).toHaveBeenCalledWith(oldItem, newItem, 'UPDATE');
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0].join(' ')).toContain('roku down');
    });

    test('synchronous throw: same outcome as an async rejection', async () => {
      const fn = {
        external: jest.fn(() => { throw new Error('sync failure'); }),
        internal: jest.fn(),
      };

      await expect(tables.handleChange(fn, oldItem, newItem, 'UPDATE')).resolves.toBeUndefined();

      expect(fn.internal).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0].join(' ')).toContain('sync failure');
    });

    test('non-Error rejection (string or undefined): logging does not throw and fn.internal still runs', async () => {
      const stringFn = { external: jest.fn().mockRejectedValue('plain string failure'), internal: jest.fn() };
      const undefinedFn = { external: jest.fn().mockRejectedValue(undefined), internal: jest.fn() };

      await expect(tables.handleChange(stringFn, oldItem, newItem, 'UPDATE')).resolves.toBeUndefined();
      await expect(tables.handleChange(undefinedFn, oldItem, newItem, 'UPDATE')).resolves.toBeUndefined();

      expect(stringFn.internal).toHaveBeenCalledTimes(1);
      expect(undefinedFn.internal).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(2);
    });

    test('success path is unchanged: external runs first, then internal, with no error log', async () => {
      const calls = [];
      const fn = {
        external: jest.fn(async () => { calls.push('external'); }),
        internal: jest.fn(() => { calls.push('internal'); }),
      };

      await tables.handleChange(fn, oldItem, newItem, 'UPDATE');

      expect(calls).toEqual(['external', 'internal']);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    test('non-leader client in leader mode: fn.external is skipped, fn.internal runs, and nothing is logged', async () => {
      mockState.userNameDevicesSt = 'user-b';
      const fn = { external: jest.fn().mockRejectedValue(new Error('must not run')), internal: jest.fn() };

      await tables.handleChange(fn, oldItem, newItem, 'UPDATE');

      expect(fn.external).not.toHaveBeenCalled();
      expect(fn.internal).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    test('skipLeaderSt true with a self-triggered change whose fn.external rejects: fn.internal still runs', async () => {
      mockState.skipLeaderSt = true;
      mockState.userNameDevicesSt = 'user-b';
      const fn = { external: jest.fn().mockRejectedValue(new Error('ifttt down')), internal: jest.fn() };

      await expect(
        tables.handleChange(fn, oldItem, { id: 'new', triggerUser: 'user-b' }, 'UPDATE')
      ).resolves.toBeUndefined();

      expect(fn.external).toHaveBeenCalledTimes(1);
      expect(fn.internal).toHaveBeenCalledTimes(1);
    });
  });

  describe('onSelectionsTableChange case "leader" -> handleLeaderChange', () => {
    test('starts Roku polling and updates selections once when gaining leadership on Noky (even with cold userNameDevice)', async () => {
      mockState.userNameDevicesSt = 'user-a';
      mockState.wifiNameSt = 'Noky';

      await tables.onSelectionsTableChange(
        { table: 'leader', id: 'user-b' },
        { table: 'leader', id: 'user-a' },
        'UPDATE'
      );

      expect(roku.activatePlayStateListener).toHaveBeenCalledTimes(1);
      expect(roku.updateDataInSelections).toHaveBeenCalledTimes(1);
      expect(roku.stopPlayStateListener).not.toHaveBeenCalled();
    });

    test('does not start Roku polling when gaining leadership off Noky and stops active interval', async () => {
      mockState.userNameDevicesSt = 'user-a';
      mockState.wifiNameSt = 'Cometa';
      roku.playStateInterval = 123;

      await tables.onSelectionsTableChange(
        { table: 'leader', id: 'user-b' },
        { table: 'leader', id: 'user-a' },
        'UPDATE'
      );

      expect(roku.activatePlayStateListener).not.toHaveBeenCalled();
      expect(roku.updateDataInSelections).not.toHaveBeenCalled();
      expect(roku.stopPlayStateListener).toHaveBeenCalledTimes(1);
    });

    test('stops Roku polling once when losing leadership while playStateInterval is active', async () => {
      mockState.userNameDevicesSt = 'user-a';
      mockState.wifiNameSt = 'Noky';
      roku.playStateInterval = 456;

      await tables.onSelectionsTableChange(
        { table: 'leader', id: 'user-a' },
        { table: 'leader', id: 'user-b' },
        'UPDATE'
      );

      expect(roku.activatePlayStateListener).not.toHaveBeenCalled();
      expect(roku.updateDataInSelections).not.toHaveBeenCalled();
      expect(roku.stopPlayStateListener).toHaveBeenCalledTimes(1);
    });

    test('is a no-op when leader id has not changed', async () => {
      mockState.userNameDevicesSt = 'user-a';
      mockState.wifiNameSt = 'Noky';
      roku.playStateInterval = 789;

      await tables.onSelectionsTableChange(
        { table: 'leader', id: 'user-a' },
        { table: 'leader', id: 'user-a' },
        'UPDATE'
      );

      expect(roku.activatePlayStateListener).not.toHaveBeenCalled();
      expect(roku.updateDataInSelections).not.toHaveBeenCalled();
      expect(roku.stopPlayStateListener).not.toHaveBeenCalled();
    });

    test('does not start Roku polling when userNameDevicesSt and new leader id are both empty', async () => {
      mockState.userNameDevicesSt = '';
      mockState.wifiNameSt = 'Noky';

      await tables.onSelectionsTableChange(
        { table: 'leader', id: 'user-a' },
        { table: 'leader', id: '' },
        'UPDATE'
      );

      expect(roku.activatePlayStateListener).not.toHaveBeenCalled();
      expect(roku.updateDataInSelections).not.toHaveBeenCalled();
    });
  });

  describe('arrowsHandler and toolbarHandler wifiNameSt === "Noky" gating (AC-4)', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    test('arrowsHandler select timer calls roku.updatePlayStateInSelections when wifiNameSt === "Noky" and skips when off Noky', async () => {
      jest.useFakeTimers();

      mockState.wifiNameSt = 'Noky';
      await realArrowsHandler.external({}, { table: 'select' }, 'UPDATE');
      jest.advanceTimersByTime(2000);
      expect(requests.fetchRoku).toHaveBeenCalledWith({ key: 'keypress', value: 'Select' });
      expect(roku.updatePlayStateInSelections).toHaveBeenCalledTimes(1);

      roku.updatePlayStateInSelections.mockClear();
      mockState.wifiNameSt = 'Cometa';
      await realArrowsHandler.external({}, { table: 'select' }, 'UPDATE');
      jest.advanceTimersByTime(2000);
      expect(requests.sendIfttt).toHaveBeenCalledWith({ device: 'rokuSala', key: 'command', value: 'select' });
      expect(roku.updatePlayStateInSelections).not.toHaveBeenCalled();
    });

    test('toolbarHandler playState queries Roku when wifiNameSt === "Noky" and uses IFTTT when off Noky', async () => {
      mockState.wifiNameSt = 'Noky';
      await realToolbarHandler.external({}, { table: 'playState', id: 'play' }, 'UPDATE');
      expect(roku.getPlayState).toHaveBeenCalledWith('state');
      expect(requests.fetchRoku).toHaveBeenCalledWith({ key: 'keypress', value: 'Play' });
      expect(requests.sendIfttt).not.toHaveBeenCalled();

      jest.clearAllMocks();
      mockState.wifiNameSt = '';
      await realToolbarHandler.external({}, { table: 'playState', id: 'play' }, 'UPDATE');
      expect(roku.getPlayState).not.toHaveBeenCalled();
      expect(requests.sendIfttt).toHaveBeenCalledWith({ device: 'rokuSala', key: 'command', value: 'play' });
    });
  });
});
