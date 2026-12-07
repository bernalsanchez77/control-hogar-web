import { store } from '../../../store/store';
import Roku from '../../global/roku';

/**
 * Single active handler for `selections` (`table: 'leader'`) transitions.
 * Starts Roku play-state polling + initial sync when this client becomes the
 * elected leader on `Noky`, and stops polling whenever leadership is lost so
 * deposed leaders never keep sending external Roku queries.
 */
export const handleLeaderChange = async (oldItem, newItem, eventType, userNameDevice) => {
    if (newItem?.id !== oldItem?.id) {
        if (userNameDevice && store.getState().wifiNameSt === 'Noky' && newItem?.id === userNameDevice) {
            Roku.activatePlayStateListener();
            await Roku.updateDataInSelections();
        } else {
            if (Roku.playStateInterval) {
                Roku.stopPlayStateListener();
            }
        }
    }
};
