import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.REACT_APP_SUPABASE_URL;
const supabaseAnonKey = process.env.REACT_APP_SUPABASE_ANON_KEY;

/**
 * Capped exponential backoff for Realtime reconnects: 1s, 2s, 4s, 8s, then a
 * 10s cap. Exported so the backoff curve is unit-testable and so
 * `supabaseChannels` reuses the exact same curve for its channel-level retries.
 */
export const reconnectAfterMs = (tries) =>
  Math.min(1000 * Math.pow(2, Math.max(0, tries - 1)), 10000);

const supabaseClientChannels = createClient(supabaseUrl, supabaseAnonKey, {
  realtime: {
    params: { // optional
      // usually channel params like 'schema', 'events'
    },
    timeout: 10000, // milliseconds — default is 10000 (10 seconds)
    heartbeatIntervalMs: 30000,
    reconnectAfterMs,
  }
});

export default supabaseClientChannels;
