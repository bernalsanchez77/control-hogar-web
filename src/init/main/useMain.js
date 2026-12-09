import { useState, useCallback, useRef, useEffect } from 'react';
import { store } from '../../store/store';
import timeSync from '../../utils/timeSync';
import perfTimer from '../../utils/perfTimer';

export function useMain() {
    // 1. Store / Global State
    const themeSt = store(v => v.themeSt);
    const setThemeSt = store(v => v.setThemeSt);
    const userTypeSt = store(v => v.userTypeSt);
    const setUserTypeSt = store(v => v.setUserTypeSt);
    const setUserNameSt = store(v => v.setUserNameSt);
    const setUserDevicesSt = store(v => v.setUserDevicesSt);
    const setScreenSelectedSt = store(v => v.setScreenSelectedSt);
    const setSendEnabledSt = store(v => v.setSendEnabledSt);
    const setSimulatePlayStateSt = store(v => v.setSimulatePlayStateSt);
    const isConnectedToInternetSt = store(v => v.isConnectedToInternetSt);
    const wifiNameSt = store(v => v.wifiNameSt);
    const setIsPcSt = store(v => v.setIsPcSt);
    const setIsAppSt = store(v => v.setIsAppSt);
    const setLizEnabledSt = store(v => v.setLizEnabledSt);
    const setIsInForegroundSt = store(v => v.setIsInForegroundSt);
    const setSkipLeaderSt = store(v => v.setSkipLeaderSt);

    // 2. Local State
    const [isReadySt, setIsReadySt] = useState(false);

    // 4. Refs
    const initializedRef = useRef(false);

    // 5. Callbacks / Functions
    const init = useCallback((isApp) => {
        perfTimer.start('cold-start', 'mainInitStart');
        // Run time sync in the background so cold start never blocks on timeapi.io.
        timeSync.init().catch(() => {});
        localStorage.removeItem('userDevices');
        const userName = localStorage.getItem('user-name');
        const userDevice = localStorage.getItem('user-device');
        const urlParams = new URLSearchParams(window.location.search);
        setIsInForegroundSt(urlParams.get('isInBackground') !== 'true');
        urlParams.delete('isInBackground');
        const newSearch = urlParams.toString() ? '?' + urlParams.toString() : '';

        if (document.readyState === 'complete') {
            window.history.replaceState(null, "", window.location.pathname + newSearch);
        } else {
            window.addEventListener('load', async () => {
                window.history.replaceState(null, "", window.location.pathname + newSearch);
            });
        }
        const screenId = localStorage.getItem('screen-id') || 'teleSala';

        setIsAppSt(isApp);
        setIsPcSt(window.location.hostname === 'localhost' && !isApp);
        setThemeSt(localStorage.getItem('theme'));
        setScreenSelectedSt(screenId);
        setUserTypeSt(localStorage.getItem('user-type'));
        setUserNameSt(userName);
        setUserDevicesSt(userDevice);
        setLizEnabledSt(localStorage.getItem('liz-enabled') === 'true' ? true : false);
        if (localStorage.getItem('send-enabled') && localStorage.getItem('send-enabled') === 'false' && localStorage.getItem('user-type') === 'dev') {
            setSendEnabledSt(false);
        }
        if (localStorage.getItem('simulate-playstate') && localStorage.getItem('simulate-playstate') === 'true' && localStorage.getItem('user-type') === 'dev') {
            setSimulatePlayStateSt(true);
        }
        if (localStorage.getItem('skip-leader') && localStorage.getItem('skip-leader') === 'false' && localStorage.getItem('user-type') === 'dev') {
            setSkipLeaderSt(false);
        }
        // await lifecycle.updateConnection();

        // if (store.getState().isConnectedToInternetSt) {
        //     //requests.sendLogs('entro', user);
        //     // requests.updateTable({ id: userName, table: 'users', state: 'foreground' });
        // } else {
        //     // lifecycle.onNoInternet();
        // }
        setTimeout(() => {
            setIsReadySt(true);
            perfTimer.mark('cold-start', 'mainReady');
        }, 0);
    }, [setSendEnabledSt, setSimulatePlayStateSt, setLizEnabledSt, setSkipLeaderSt, setUserNameSt, setUserDevicesSt, setIsAppSt, setThemeSt, setUserTypeSt, setScreenSelectedSt, setIsPcSt, setIsInForegroundSt]);

    // 6. Effects — run one-time initialization outside render so synchronous Zustand
    // hydration never fires mid-render under React 19 StrictMode.
    useEffect(() => {
        if (initializedRef.current) return;
        initializedRef.current = true;

        const isApp = window.cordova ? true : false;
        if (isApp) {
            const onDeviceReady = () => init(true);
            document.addEventListener('deviceready', onDeviceReady, { once: true });
            return () => document.removeEventListener('deviceready', onDeviceReady);
        }
        init(false);
    }, [init]);

    return {
        isReadySt,
        themeSt,
        isConnectedToInternetSt,
        userTypeSt,
        wifiNameSt
    };
}
