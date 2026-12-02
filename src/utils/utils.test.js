import utils from './utils';

const HOME_LAT = 9.9333;
const HOME_LON = -84.0845;

const setGeolocation = (getCurrentPosition) => {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  });
};

const positionAt = (latitude, longitude) => ({ coords: { latitude, longitude } });

describe('utils.getGeolocationPosition', () => {
  afterEach(() => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: undefined,
    });
  });

  it('returns true when the position is inside the home area', async () => {
    setGeolocation(jest.fn((success) => success(positionAt(HOME_LAT, HOME_LON))));

    await expect(utils.getGeolocationPosition()).resolves.toBe(true);
  });

  it('returns false when the position is outside the home area', async () => {
    setGeolocation(jest.fn((success) => success(positionAt(10.5, -84.5))));

    await expect(utils.getGeolocationPosition()).resolves.toBe(false);
  });

  it('returns false when the success callback provides a falsy position', async () => {
    setGeolocation(jest.fn((success) => success(null)));

    await expect(utils.getGeolocationPosition()).resolves.toBe(false);
  });

  it('returns false when the geolocation error callback fires', async () => {
    setGeolocation(jest.fn((success, error) => error(new Error('permission denied'))));

    await expect(utils.getGeolocationPosition()).resolves.toBe(false);
  });

  it('returns false when geolocation is unavailable', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: undefined,
    });

    await expect(utils.getGeolocationPosition()).resolves.toBe(false);
  });
});

describe('utils.getExpectedLeader()', () => {
  const baseUsers = [
    { id: 'user-old-noky', date: '2026-11-24T09:00:00Z', isConnectedToNoky: true, isInPresence: true },
    { id: 'user-new-noky', date: '2026-11-24T10:00:00Z', isConnectedToNoky: true, isInPresence: true },
    { id: 'user-newest-other-wifi', date: '2026-11-24T11:00:00Z', isConnectedToNoky: false, isInPresence: true },
  ];

  test('prefers newest user present on Noky over newer user on wrong Wi-Fi', () => {
    const usersInPresence = [
      { id: 'user-old-noky' },
      { id: 'user-new-noky' },
      { id: 'user-newest-other-wifi' },
    ];

    expect(utils.getExpectedLeader(baseUsers, usersInPresence)).toBe('user-new-noky');
  });

  test('falls back to newest present user when no present user is connected to Noky', () => {
    const users = [
      { id: 'user-1', date: '2026-11-24T09:00:00Z', isConnectedToNoky: false, isInPresence: true },
      { id: 'user-2', date: '2026-11-24T10:00:00Z', isConnectedToNoky: false, isInPresence: true },
    ];
    const usersInPresence = [{ id: 'user-1' }, { id: 'user-2' }];

    expect(utils.getExpectedLeader(users, usersInPresence)).toBe('user-2');
  });

  test('returns matching user for single presence entry', () => {
    const usersInPresence = [{ id: 'user-newest-other-wifi' }];

    expect(utils.getExpectedLeader(baseUsers, usersInPresence)).toBe('user-newest-other-wifi');
  });

  test('does not throw when single presence entry has no matching userDevices row and falls back safely', () => {
    const usersInPresence = [{ id: 'ghost-user' }];

    expect(() => utils.getExpectedLeader(baseUsers, usersInPresence)).not.toThrow();
    expect(utils.getExpectedLeader(baseUsers, usersInPresence)).toBe('user-newest-other-wifi');
    expect(utils.getExpectedLeader([], usersInPresence)).toBeUndefined();
  });

  test('when presence is empty, falls back to newest row in usersInTable even if an older row has stale isInPresence: true', () => {
    const usersWithStaleFlag = [
      { id: 'user-stale-older', date: '2026-11-24T08:00:00Z', isConnectedToNoky: true, isInPresence: true },
      { id: 'user-last-connected', date: '2026-11-24T12:00:00Z', isConnectedToNoky: false, isInPresence: false },
    ];

    expect(utils.getExpectedLeader(usersWithStaleFlag, [])).toBe('user-last-connected');
  });

  test('excludes departed leader passed as leftUser and falls back to next eligible user', () => {
    const usersInPresence = [
      { id: 'user-old-noky' },
      { id: 'user-newest-other-wifi' },
    ];

    expect(utils.getExpectedLeader(baseUsers, usersInPresence, 'user-new-noky')).toBe('user-old-noky');
  });

  test('simultaneous multi-user departure does not elect an offline non-leftUser row with stale isInPresence: true', () => {
    const usersWithStaleDeparted = [
      { id: 'departed-leader', date: '2026-11-24T12:00:00Z', isConnectedToNoky: true, isInPresence: true },
      { id: 'departed-other-noky', date: '2026-11-24T11:30:00Z', isConnectedToNoky: true, isInPresence: true },
      { id: 'online-1', date: '2026-11-24T10:00:00Z', isConnectedToNoky: false, isInPresence: true },
      { id: 'online-2', date: '2026-11-24T11:00:00Z', isConnectedToNoky: false, isInPresence: true },
    ];
    const usersInPresence = [{ id: 'online-1' }, { id: 'online-2' }];

    expect(
      utils.getExpectedLeader(usersWithStaleDeparted, usersInPresence, 'departed-leader')
    ).toBe('online-2');
  });

  test('returns undefined when usersInTable is empty or empty after excluding leftUser', () => {
    expect(utils.getExpectedLeader([], [])).toBeUndefined();
    expect(
      utils.getExpectedLeader(
        [{ id: 'only-user', date: '2026-11-24T10:00:00Z', isConnectedToNoky: true, isInPresence: true }],
        [],
        'only-user'
      )
    ).toBeUndefined();
  });
});
