import { createDataSlice } from './dataSlice';

describe('dataSlice updateTablesSt', () => {
  test('treats a non-array (unhydrated) table as empty instead of throwing', () => {
    const set = jest.fn();
    const slice = createDataSlice(set);
    const newItem = { id: 'user-a', date: '2026-12-09T10:00:00' };

    expect(() => slice.updateTablesSt('userDevicesSt', newItem)).not.toThrow();

    const updater = set.mock.calls[0][0];
    // `userDevicesSt` initializes to '' in userSlice.js, so an early Realtime
    // event can arrive before the HTTP snapshot hydrates the array.
    const nextState = updater({ userDevicesSt: '' });

    expect(nextState).toEqual({ userDevicesSt: [newItem] });
  });

  test('updates an existing row by id for array-backed tables', () => {
    const set = jest.fn();
    const slice = createDataSlice(set);
    const existing = [{ id: 'user-a', date: '2026-12-09T09:00:00' }];
    const newItem = { id: 'user-a', date: '2026-12-09T10:00:00' };

    slice.updateTablesSt('userDevicesSt', newItem);

    const updater = set.mock.calls[0][0];
    const nextState = updater({ userDevicesSt: existing });

    expect(nextState).toEqual({ userDevicesSt: [newItem] });
  });
});
