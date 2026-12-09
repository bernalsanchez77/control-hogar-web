import perfTimer from './perfTimer';

describe('perfTimer', () => {
  const originalPerformance = global.performance;

  beforeEach(() => {
    perfTimer.reset();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(global, 'performance', {
      value: originalPerformance,
      configurable: true,
      writable: true,
    });
  });

  test('logs elapsed ms on start and mark and clears flow on reset', () => {
    let now = 1000;
    jest.spyOn(global.performance, 'now').mockImplementation(() => now);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    perfTimer.start('cold-start', 'mainInitStart');
    expect(logSpy).toHaveBeenCalledWith('[Perf][cold-start] mainInitStart: 0ms');

    now = 1245.7;
    const elapsed = perfTimer.mark('cold-start', 'uiVisible');
    expect(elapsed).toBe(246);
    expect(logSpy).toHaveBeenCalledWith('[Perf][cold-start] uiVisible: 246ms');

    perfTimer.reset('cold-start');
    expect(perfTimer.mark('cold-start', 'afterReset')).toBeNull();
  });

  test('returns null and does not log when mark is called for an unstarted flow', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const result = perfTimer.mark('resume', 'connectionUpdated');

    expect(result).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();
  });

  test('falls back to Date.now() when performance.now is unavailable', () => {
    Object.defineProperty(global, 'performance', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    let fakeNow = 5000;
    jest.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    perfTimer.start('resume', 'resumeStart');
    fakeNow = 5150;
    const elapsed = perfTimer.mark('resume', 'resumeComplete');

    expect(elapsed).toBe(150);
    expect(logSpy).toHaveBeenCalledWith('[Perf][resume] resumeStart: 0ms');
    expect(logSpy).toHaveBeenCalledWith('[Perf][resume] resumeComplete: 150ms');
  });
});
