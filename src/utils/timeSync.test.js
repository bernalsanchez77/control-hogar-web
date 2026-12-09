import timeSync from './timeSync';

describe('timeSync', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    timeSync.initialized = false;
    timeSync.offset = 0;
    jest.restoreAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  test('aborts a hanging timeapi.io fetch after 3000ms and keeps offset at 0', async () => {
    jest.useFakeTimers();

    let capturedSignal;
    global.fetch = jest.fn((url, options = {}) => {
      capturedSignal = options.signal;
      return new Promise((_, reject) => {
        if (options.signal) {
          options.signal.addEventListener('abort', () => {
            const abortError = new Error('The operation was aborted.');
            abortError.name = 'AbortError';
            reject(abortError);
          });
        }
      });
    });

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const initPromise = timeSync.init();
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal.aborted).toBe(false);

    jest.advanceTimersByTime(3000);
    await initPromise;

    expect(capturedSignal.aborted).toBe(true);
    expect(timeSync.offset).toBe(0);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  test('computes offset from valid dateTime string and formats Costa Rica ISO string', async () => {
    const fakeNow = new Date('2026-12-08T18:00:00.000Z').getTime();
    jest.spyOn(Date, 'now').mockReturnValue(fakeNow);

    // Costa Rica is UTC-06:00, so 12:00:05 corresponds to 18:00:05.000Z (+5000ms offset)
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dateTime: '2026-12-08T12:00:05.000' }),
    });

    await timeSync.init();

    expect(timeSync.offset).toBe(5000);
    expect(timeSync.getSyncedIsoString()).toBe('2026-12-08T12:00:05');
  });

  test('keeps offset at 0 on non-200 HTTP status', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ dateTime: '2026-12-08T12:00:05' }),
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(timeSync.init()).resolves.toBeUndefined();
    expect(timeSync.offset).toBe(0);
  });

  test('keeps offset at 0 when dateTime is missing or non-string', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
    await timeSync.init();
    expect(timeSync.offset).toBe(0);

    timeSync.initialized = false;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dateTime: 1733680800 }),
    });
    await timeSync.init();
    expect(timeSync.offset).toBe(0);
  });

  test('only runs one fetch when init() is called multiple times', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dateTime: '2026-12-08T12:00:00' }),
    });

    await timeSync.init();
    await timeSync.init();

    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
