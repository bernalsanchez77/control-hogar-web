import handler from '../../api/getTablesFromSupabase';

const mockFrom = jest.fn();

jest.mock('../../api/_lib/supabase', () => ({
  __esModule: true,
  supabase: {
    from: (...args) => mockFrom(...args),
  },
}));

const createRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const createQuery = (result) => ({
  select: jest.fn().mockReturnThis(),
  order: jest.fn().mockResolvedValue(result),
});

const mockRows = (rowsByTable) => {
  mockFrom.mockImplementation((table) => createQuery(
    rowsByTable[table] || { data: [], error: null },
  ));
};

describe('getTablesFromSupabase handler', () => {
  beforeEach(() => {
    mockFrom.mockReset();
    mockRows({
      selections: { data: [{ table: 'cache', id: 'on' }], error: null },
      screens: { data: [{ id: 'screen-1', order: 1 }], error: null },
      devices: { data: [{ id: 'device-1', order: 1 }], error: null },
    });
  });

  it('AC-1: queries every requested table concurrently and returns a table-keyed 200 payload', async () => {
    const req = { query: { tables: 'selections,screens,devices' } };
    const res = createRes();

    await handler(req, res);

    expect(mockFrom).toHaveBeenCalledTimes(3);
    expect(mockFrom.mock.calls.map(([table]) => table)).toEqual([
      'selections',
      'screens',
      'devices',
    ]);

    mockFrom.mock.results.forEach(({ value }) => {
      expect(value.select).toHaveBeenCalledWith('*');
      expect(value.order).toHaveBeenCalledWith('order', { ascending: true });
    });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      selections: [{ table: 'cache', id: 'on' }],
      screens: [{ id: 'screen-1', order: 1 }],
      devices: [{ id: 'device-1', order: 1 }],
    });
  });

  it('AC-1: starts all table queries before any of them resolves (server-side parallelism)', async () => {
    const pending = [];
    mockFrom.mockImplementation(() => ({
      select: jest.fn().mockReturnThis(),
      order: jest.fn(() => new Promise((resolve) => pending.push(resolve))),
    }));
    const res = createRes();

    const request = handler({ query: { tables: 'screens,devices' } }, res);
    await Promise.resolve();

    expect(mockFrom).toHaveBeenCalledTimes(2);
    expect(pending).toHaveLength(2);

    pending.forEach((resolve) => resolve({ data: [], error: null }));
    await request;

    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('deduplicates repeated table names before querying Supabase', async () => {
    const req = { query: { tables: 'screens, screens ,screens,devices' } };
    const res = createRes();

    await handler(req, res);

    expect(mockFrom).toHaveBeenCalledTimes(2);
    expect(mockFrom.mock.calls.map(([table]) => table)).toEqual(['screens', 'devices']);
  });

  it('accepts an array of table query params', async () => {
    const req = { query: { tables: ['screens', 'devices'] } };
    const res = createRes();

    await handler(req, res);

    expect(mockFrom.mock.calls.map(([table]) => table)).toEqual(['screens', 'devices']);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it.each([
    ['missing', {}],
    ['empty', { tables: '' }],
    ['blank', { tables: '   ' }],
    ['disallowed', { tables: 'users,selections' }],
  ])('AC-2: returns 400 without querying Supabase when tables is %s', async (_label, query) => {
    const res = createRes();

    await handler({ query }, res);

    expect(mockFrom).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: expect.any(String) });
  });

  it('AC-3: returns 500 instead of partial 200 data when any table query fails', async () => {
    mockRows({
      selections: { data: [{ table: 'cache', id: 'on' }], error: null },
      screens: { data: null, error: { message: 'screens query failed' } },
    });
    const res = createRes();

    await handler({ query: { tables: 'selections,screens' } }, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'screens query failed' });
    expect(res.status).not.toHaveBeenCalledWith(200);
  });
});
