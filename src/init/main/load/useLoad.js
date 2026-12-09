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

    /**
     * Fetches (or reuses cached) table data and hydrates Zustand. Realtime
     * subscription is intentionally handled once by `subscribeToRealtime()`.
     */
    const setData = useCallback(async (tableName, data, returnTable) => {
        const table = data || await requests.getTable(tableName);
        if (table && table.status === 200 && table.data) {
            setTableSt(tableName + 'St', table.data);
            return returnTable ? table.data : { table };
        }
        return { table: null };
    }, [setTableSt]);

    const saveTableDataInLocalStorage = useCallback(async (tableName) => {
        const tableData = await setData(tableName, null, true);
        if (Array.isArray(tableData)) {
            localStorage.setItem(tableName, JSON.stringify(tableData));
        }
    }, [setData]);

    const handleData = useCallback(async (selectionsTable, tableName) => {
        if (selectionsTable.table.data.find((sl) => sl.table === 'cache').id === 'on') {
            const tableData = localStorage.getItem(tableName);
            if (tableData) {
                const table = { data: JSON.parse(tableData), status: 200 };
                await setData(tableName, table, false);
            } else {
                await saveTableDataInLocalStorage(tableName);
            }
        } else {
            await saveTableDataInLocalStorage(tableName);
        }
    }, [saveTableDataInLocalStorage, setData]);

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

        // Fetch selections and open the single multiplexed Realtime channel
        // concurrently: cold start now performs one WebSocket JOIN instead of
        // one per table, and loading only continues once both succeed.
        const [selectionsTable, subscriptionResponse] = await Promise.all([
            setData('selections', null, false),
            subscribeToRealtime(),
        ]);

        if (selectionsTable.table && subscriptionResponse === 'SUBSCRIBED') {
            await setData('hdmiSala', null, false);
            const userDevicesTable = localStorage.getItem('userDevices');
            const userDevices = userDevicesTable ? JSON.parse(userDevicesTable) : null;
            await setData('userDevices', userDevices, false);
            await setData('screens', null, false);

            const hdmiSelectionId = store.getState().selectionsSt.find(el => el.table === 'hdmiSala')?.id;
            if (hdmiSelectionId) {
                await viewRouter.onHdmiSalaTableChange(hdmiSelectionId);
            }
            await handleData(selectionsTable, 'rokuApps');
            await handleData(selectionsTable, 'youtubeChannels');
            await handleData(selectionsTable, 'youtubeChannelsImages');
            await handleData(selectionsTable, 'cableChannels');
            if (store.getState().viewSt.roku.apps.selected === 'youtube') {
                await setData('youtubeVideos', null, false);
                hideLoadingMessage();
            } else {
                hideLoadingMessage();
                await setData('youtubeVideos', null, false);
            }
            await setData('devices', null, false);
        } else {
            hideLoadingMessage();
        }
        store.getState().setIsLoadingSt(false);
        if (isFirstLoad) {
            perfTimer.mark('cold-start', 'loadComplete');
            perfTimer.reset('cold-start');
        }

        // Only write userDevices once the table actually hydrated. On a failed
        // or timed-out cold start `userDevicesSt` is still `''` (userSlice
        // default), so `.find` would throw a TypeError.
        if (Array.isArray(store.getState().userDevicesSt)) {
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
    }, [setData, setIsLoadingMessageShowingSt, handleData, subscribeToRealtime]);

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
