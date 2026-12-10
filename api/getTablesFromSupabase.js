import { supabase } from './_lib/supabase';

// Same 10 tables the client is allowed to hydrate during `useLoad`. Keeping
// this allowlist server-side prevents the batched endpoint from becoming a
// generic "read any table" proxy for the public Supabase project.
const ALLOWED_TABLES = new Set([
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
]);

const parseTables = (rawTables) => {
    const values = Array.isArray(rawTables) ? rawTables : [rawTables];
    const tables = values
        .filter((value) => typeof value === 'string')
        .flatMap((value) => value.split(','))
        .map((value) => value.trim())
        .filter(Boolean);

    return Array.from(new Set(tables));
};

export default async function handler(req, res) {
    const tables = parseTables(req.query && req.query.tables);

    if (tables.length === 0) {
        return res.status(400).json({ error: 'At least one table must be requested.' });
    }

    const disallowed = tables.filter((table) => !ALLOWED_TABLES.has(table));
    if (disallowed.length > 0) {
        return res.status(400).json({ error: `Table(s) not allowed: ${disallowed.join(', ')}` });
    }

    // Query every table concurrently so the batch costs one serverless
    // invocation instead of one per table.
    const results = await Promise.all(tables.map(async (table) => {
        const { data, error } = await supabase
            .from(table)
            .select('*')
            .order('order', { ascending: true });
        return { table, data, error };
    }));

    // Fail atomically: never return `200` with partial data, otherwise the
    // client could hydrate a half-empty store as if the cold start succeeded.
    const failed = results.find((result) => result.error);
    if (failed) {
        return res.status(500).json({ error: failed.error.message });
    }

    const payload = results.reduce((data, result) => {
        data[result.table] = result.data;
        return data;
    }, {});

    return res.status(200).json(payload);
}
