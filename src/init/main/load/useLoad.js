import { useEffect, useCallback, useRef } from 'react';
import supabaseChannels from '../../global/supabaseChannels';
import viewRouter from '../../global/viewRouter';
import requests from '../../global/initRequests';
import Tables from '../../../runtime/tables/tables';
import events from './events/events';
import timeSync from '../../../utils/timeSync';
import perfTimer from '../../../utils/perfTimer';
import { store } from '../../../store/store';

const REALTIME_TABLES = [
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
];

// Tables fetched fresh on every load (mutable per-user data) versus the
// rarely-changing tables that may be served from `localStorage` when the
// household has `cache === 'on'`.
const DYNAMIC_TABLES = [
    'selections',
    'hdmiSala',
    'userDevices',
    'screens',
    'youtubeVideos',
    'devices',
];

const CACHEABLE_TABLES = [
    'rokuApps',
    'youtubeChannels',
    'youtubeChannelsImages',
    'cableChannels',
];

/**
 * Reads the cacheable static tables from `localStorage`.
 *
 * Returns `{ cached, missing }`: `cached` holds only entries that parse to an
 * array (the shape every table must have), while `missing` lists absent,
 * corrupt, or non-array entries so they can be included in the batch fetch.
 * Parsing is guarded so one bad entry can never abort the cold start.
 */
function readCachedStaticTables() {
    const cached = {};
    const missing = [];

    CACHEABLE_TABLES.forEach((tableName) => {
        try {
            const rawTable = localStorage.getItem(tableName);
            if (!rawTable) {
                missing.push(tableName);
                return;
            }

            const parsedTable = JSON.parse(rawTable);
            if (Array.isArray(parsedTable)) {
                cached[tableName] = parsedTable;
            } else {
                missing.push(tableName);
            }
        } catch (error) {
            console.error(`Failed to read cached "${tableName}" table:`, error);
            missing.push(tableName);
        }
    });

    return { cached, missing };
}

// Tables without a handler (rokuApps, youtubeChannels, youtubeChannelsImages,
// cableChannels) still sync Zustand but have no `Tables.on*TableChange` side
// effects, matching the previous per-table subscriptions.
const REALTIME_TABLE_HANDLERS = {
    selections: 'onSelectionsTableChange',
    hdmiSala: 'onHdmiSalaTableChange',
    userDevices: 'onUserDevicesTableChange',
    screens: 'onScreensTableChange',
    youtubeVideos: 'onYoutubeVideosTableChange',
    devices: 'onDevicesTableChange',
};

export function useLoad() {
    // 1. Store / Global State
    const isLoadingMessageShowingSt = store(v => v.isLoadingMessageShowingSt);
    const setIsLoadingMessageShowingSt = store(v => v.setIsLoadingMessageShowingSt);
    const userTypeSt = store(v => v.userTypeSt);
    const isConnectedToInternetSt = store(v => v.isConnectedToInternetSt);
    const userNameDevicesSt = store(v => v.userNameDevicesSt);
    const wifiNameSt = store(v => v.wifiNameSt);
    const supabaseTimeoutSt = store(v => v.supabaseTimeoutSt);
    const updateTablesSt = store((v) => v.updateTablesSt);
    const setTableSt = store((v) => v.setTableSt);
    const screensSt = store(v => v.screensSt);
    const devicesSt = store(v => v.devicesSt);
    const viewSt = store(v => v.viewSt);
    const isAppSt = store(v => v.isAppSt);
    const isLoadInitializedSt = store(v => v.isLoadInitializedSt);
    const setIsLoadInitializedSt = store(v => v.setIsLoadInitializedSt);
    const isRestartingSt = store(v => v.isRestartingSt);
    const showDevViewSt = store(v => v.showDevViewSt);

    // 2. Refs
    const isReadyRef = useRef(false);

    // 3. Callbacks / Functions
    /**
     * Subscribes once to the multiplexed `db-changes` channel and wires each
     * table's Realtime events to its original Zustand + `Tables` behavior.
     */
    const subscribeToRealtime = useCallback(async () => {
        const tableCallbacks = {};

        REALTIME_TABLES.forEach((tableName) => {
            tableCallbacks[tableName] = async (change) => {
                // DELETE carries no authoritative row payload; only
                // INSERT/UPDATE need to sync state and run table handlers.
                if (change.eventType !== 'INSERT' && change.eventType !== 'UPDATE') return;

                updateTablesSt(tableName + 'St', change.new);

                const handlerName = REALTIME_TABLE_HANDLERS[tableName];
                const handler = handlerName ? Tables[handlerName] : null;
                if (typeof handler === 'function') {
                    await handler.call(Tables, change.old, change.new, change.eventType);
                }
            };
        });

        try {
            const response = await supabaseChannels.subscribe(tableCallbacks);
            return response && response.success ? 'SUBSCRIBED' : response?.msg;
        } catch (error) {
            console.error('Failed to subscribe to the Realtime channel:', error);
            return 'CHANNEL_ERROR';
        }
    }, [updateTablesSt]);

    const load = useCallback(async (isFirstLoad = false) => {
        // if (store.getState().isLoadingSt) return;

        // console.log('load');
        if (isFirstLoad) {
            perfTimer.mark('cold-start', 'loadStart');
        }
        let uiVisibleMarked = false;
        const hideLoadingMessage = () => {
            setIsLoadingMessageShowingSt(false);
            if (isFirstLoad && !uiVisibleMarked) {
                uiVisibleMarked = true;
                perfTimer.mark('cold-start', 'uiVisible');
            }
        };
        store.getState().setIsLoadingSt(true);
        // if (isFirstLoad) {
        //     setIsLoadingMessageShowingSt(true);
        // }

        // Serve the rarely-changing static tables from `localStorage` when
        // possible; anything absent or corrupt is fetched in the same batch.
        const { cached, missing } = readCachedStaticTables();
        const tablesToFetch = [...DYNAMIC_TABLES, ...missing];

        // One batched HTTP request and one WebSocket JOIN start together, so
        // the cold start no longer serializes 6-10 table fetches behind the
        // Realtime handshake. Both must settle before the UI is clickable.
        const [batchResponse, subscriptionResponse] = await Promise.all([
            requests.getTables(tablesToFetch),
            subscribeToRealtime(),
        ]);

        const batchData = batchResponse && batchResponse.status === 200 &&
            batchResponse.data && typeof batchResponse.data === 'object'
            ? batchResponse.data
            : null;

        // Single source of truth for "this load actually hydrated state".
        // Both hydration and the userDevices presence write key off it, so a
        // malformed 200 payload can never trigger side effects on a resume
        // where `userDevicesSt` is already an array.
        const canHydrate = Boolean(
            batchData && Array.isArray(batchData.selections) && subscriptionResponse === 'SUBSCRIBED'
        );

        if (canHydrate) {
            // Hydrate every table returned by the batch. Guarding on
            // `Array.isArray` keeps a malformed response from overwriting a
            // good Zustand slice with `undefined`/an object.
            Object.keys(batchData).forEach((tableName) => {
                if (Array.isArray(batchData[tableName])) {
                    setTableSt(tableName + 'St', batchData[tableName]);
                }
            });

            // Persist freshly fetched static tables (cache misses/corrupt
            // entries) so the next cold start can reuse them.
            CACHEABLE_TABLES.forEach((tableName) => {
                if (Array.isArray(batchData[tableName])) {
                    localStorage.setItem(tableName, JSON.stringify(batchData[tableName]));
                }
            });

            const isCacheOn = batchData.selections.find((sl) => sl.table === 'cache')?.id === 'on';

            if (isCacheOn) {
                // `cache === 'on'`: prefer the cached static tables.
                Object.keys(cached).forEach((tableName) => {
                    setTableSt(tableName + 'St', cached[tableName]);
                });
            } else {
                // `cache !== 'on'`: the static tables skipped from the first
                // batch still need a refresh, but they fit in one request.
                const skippedTables = Object.keys(cached);
                if (skippedTables.length > 0) {
                    const fallbackResponse = await requests.getTables(skippedTables);
                    const fallbackData = fallbackResponse && fallbackResponse.status === 200 &&
                        fallbackResponse.data && typeof fallbackResponse.data === 'object'
                        ? fallbackResponse.data
                        : null;

                    skippedTables.forEach((tableName) => {
                        if (fallbackData && Array.isArray(fallbackData[tableName])) {
                            setTableSt(tableName + 'St', fallbackData[tableName]);
                            localStorage.setItem(tableName, JSON.stringify(fallbackData[tableName]));
                        } else {
                            // Fallback failed: keep the cached rows rather
                            // than emptying a static table mid-session.
                            setTableSt(tableName + 'St', cached[tableName]);
                        }
                    });
                }
            }

            const hdmiSelectionId = store.getState().selectionsSt.find(el => el.table === 'hdmiSala')?.id;
            if (hdmiSelectionId) {
                await viewRouter.onHdmiSalaTableChange(hdmiSelectionId);
            }
        }

        hideLoadingMessage();
        store.getState().setIsLoadingSt(false);
        if (isFirstLoad) {
            perfTimer.mark('cold-start', 'loadComplete');
            perfTimer.reset('cold-start');
        }

        // Only write userDevices once the table actually hydrated. On a failed
        // or timed-out cold start `userDevicesSt` is still `''` (userSlice
        // default), so `.find` would throw a TypeError.
        if (canHydrate && Array.isArray(store.getState().userDevicesSt)) {
            requests.updateTable({
                id: store.getState().userNameDevicesSt,
                table: 'userDevices',
                date: store.getState().userDevicesSt.find(el => el.id === store.getState().userNameDevicesSt)?.date,
                isInForeground: store.getState().isInForegroundSt,
                isInPresence: true,
                wifiName: store.getState().wifiNameSt,
                networkType: store.getState().networkTypeSt,
                screenSelected: store.getState().screenSelectedSt,
                isConnectedToInternet: true,
                initDate: timeSync.getSyncedIsoString(),
            });
        }
    }, [setTableSt, setIsLoadingMessageShowingSt, subscribeToRealtime]);

    const onSupabaseTimeout = async () => {
        await load();
    };

    const init = useCallback(async () => {
        if (localStorage.getItem('user-type') === 'dev') {
            import('eruda')
                .then((mod) => mod.default.init())
                .catch((err) => console.error('Failed to load eruda:', err));
        }
        await load(true);

        // await supabasePeers.subscribeToPeersChannel();
        isReadyRef.current = true;
    }, [load]);

    // 4. Effects
    useEffect(() => {
        const unsub = store.subscribe(
            async (newState, oldState) => {
                if (newState.isLoadingSt && !oldState.isLoadingSt) {
                    await load();
                }
            }
        );
        return unsub;
    }, [userNameDevicesSt, load]);

    useEffect(() => {
        // The channel may auto-recover in the background and clear
        // `supabaseTimeoutSt` without `load()` ever running again, leaving the
        // tables skipped by the failed cold start empty. Trigger the existing
        // isLoadingSt → load() listener (same pattern as lifecycle resume) so
        // the reload runs exactly once.
        const unsub = store.subscribe((newState, oldState) => {
            const wasTimedOut = oldState.supabaseTimeoutSt === true;
            const recovered = newState.supabaseTimeoutSt === false;
            const tablesMissing = (newState.screensSt || []).length === 0 ||
                (newState.hdmiSalaSt || []).length === 0;
            if (wasTimedOut && recovered && !newState.isLoadingSt && tablesMissing) {
                store.getState().setIsLoadingSt(true);
            }
        });
        return unsub;
    }, []);

    useEffect(() => {
        if (isAppSt) {
            document.addEventListener("backbutton", events.onNavigationBack);
            document.addEventListener("volumeupbutton", events.onVolumeUp);
            document.addEventListener("volumedownbutton", events.onVolumeDown);
        }
        window.addEventListener("popstate", events.onNavigationBack);

        return () => {
            if (isAppSt) {
                document.removeEventListener("backbutton", events.onNavigationBack);
                document.removeEventListener("volumeupbutton", events.onVolumeUp);
                document.removeEventListener("volumedownbutton", events.onVolumeDown);
            }
            window.removeEventListener("popstate", events.onNavigationBack);
        };
    }, [isAppSt]);

    // 5. Initialization
    if (!isLoadInitializedSt) {
        setIsLoadInitializedSt(true);
        init();
    }

    return {
        viewSt,
        isLoadingMessageShowingSt,
        userTypeSt,
        wifiNameSt,
        isConnectedToInternetSt,
        supabaseTimeoutSt,
        screensSt,
        devicesSt,
        isRestartingSt,
        showDevViewSt,
        onSupabaseTimeout
    };
}
