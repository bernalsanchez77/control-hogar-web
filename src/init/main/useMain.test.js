import React from 'react';
import { render, act } from '@testing-library/react';
import { useMain } from './useMain';
import { store } from '../../store/store';
import timeSync from '../../utils/timeSync';
import perfTimer from '../../utils/perfTimer';

jest.mock('../../utils/timeSync', () => ({
  __esModule: true,
  default: {
    init: jest.fn(),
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

function TestHarness({ onResult }) {
  const result = useMain();
  onResult(result);
  return null;
}

describe('useMain', () => {
  const originalCordova = window.cordova;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    localStorage.setItem('user-type', 'owner');
    localStorage.setItem('user-name', 'Bernal');
    localStorage.setItem('user-device', 'Bernal Cel');
    localStorage.setItem('theme', 'dark');
    window.cordova = undefined;

    timeSync.init.mockImplementation(() => new Promise(() => {}));
  });

  afterEach(() => {
    jest.useRealTimers();
    window.cordova = originalCordova;
  });

  test('sets isReadySt to true without waiting on a hanging timeSync.init() and emits no render-phase warnings', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let latest;

    render(
      <React.StrictMode>
        <TestHarness onResult={(r) => { latest = r; }} />
      </React.StrictMode>
    );

    expect(timeSync.init).toHaveBeenCalledTimes(1);
    expect(perfTimer.start).toHaveBeenCalledWith('cold-start', 'mainInitStart');
    expect(latest.isReadySt).toBe(false);
    expect(perfTimer.mark).not.toHaveBeenCalledWith('cold-start', 'mainReady');

    await act(async () => {
      jest.runAllTimers();
    });

    expect(latest.isReadySt).toBe(true);
    expect(store.getState().userTypeSt).toBe('owner');
    expect(perfTimer.mark).toHaveBeenCalledWith('cold-start', 'mainReady');
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  test('waits for deviceready when running inside Cordova', async () => {
    window.cordova = {};
    let latest;

    render(<TestHarness onResult={(r) => { latest = r; }} />);

    expect(timeSync.init).not.toHaveBeenCalled();
    expect(latest.isReadySt).toBe(false);

    await act(async () => {
      document.dispatchEvent(new Event('deviceready'));
    });

    expect(timeSync.init).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.runAllTimers();
    });

    expect(latest.isReadySt).toBe(true);
    expect(store.getState().isAppSt).toBe(true);
  });
});
