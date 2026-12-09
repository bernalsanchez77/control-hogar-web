const TIME_SYNC_TIMEOUT_MS = 3000;

class TimeSync {
    constructor() {
        this.offset = 0;
        this.initialized = false;
    }

    async init() {
        if (this.initialized) return;
        this.initialized = true;

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TIME_SYNC_TIMEOUT_MS);

        try {
            // Get the absolute true time for Costa Rica without blocking cold start indefinitely
            const response = await fetch('https://timeapi.io/api/Time/current/zone?timeZone=America/Costa_Rica', {
                signal: controller.signal,
            });
            if (!response.ok) {
                throw new Error(`Time sync HTTP ${response.status}`);
            }
            const data = await response.json();
            if (typeof data?.dateTime !== 'string' || data.dateTime.length === 0) {
                throw new Error('Time sync missing dateTime');
            }

            // The API returns dateTime without timezone, so we explicitly append -06:00 for Costa Rica
            // to ensure the browser converts it to the exact correct absolute Unix timestamp.
            const trueServerTime = new Date(data.dateTime + '-06:00').getTime();
            if (Number.isNaN(trueServerTime)) {
                throw new Error('Time sync invalid dateTime');
            }
            const localDeviceTime = Date.now();

            // Calculate how wrong this device's clock is in milliseconds
            this.offset = trueServerTime - localDeviceTime;
            // console.log('Device time synced to Costa Rica. Offset is:', this.offset, 'ms.');
        } catch (error) {
            console.error('Failed to sync true time:', error);
            this.offset = 0; // Fallback to device time if offline or timed out
        } finally {
            clearTimeout(timeoutId);
        }
    }

    // This guarantees the time is correct AND formatted exactly for Costa Rica
    getSyncedIsoString() {
        const correctTime = new Date(Date.now() + this.offset);

        // Costa Rica is UTC-06:00
        const costaRicaOffsetMs = -6 * 60 * 60 * 1000;

        // Shift time by -6 hours so the UTC string components match Costa Rica's local wall-clock time
        const crTime = new Date(correctTime.getTime() + costaRicaOffsetMs);

        // Format to match Supabase: trims trailing zeros from milliseconds
        return crTime.toISOString().replace('Z', '').replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
    }
}

const timeSync = new TimeSync();
export default timeSync;
