jest.mock('../../../store/store', () => ({
  store: {
    getState: jest.fn(),
  },
}));

jest.mock('../../global/runtimeRequests', () => ({
  __esModule: true,
  default: {
    fetchRoku: jest.fn(),
    sendIfttt: jest.fn(),
  },
}));

jest.mock('../../global/roku', () => ({
  __esModule: true,
  default: {
    getPlayState: jest.fn(),
  },
}));

jest.mock('../../global/statusbar', () => ({
  __esModule: true,
  default: {
    updatePlayState: jest.fn(),
  },
}));

import { store } from '../../../store/store';
import requests from '../../global/runtimeRequests';
import roku from '../../global/roku';
import Statusbar from '../../global/statusbar';
import toolbarHandler from './toolbarHandler';

describe('toolbarHandler (S02-07)', () => {
  let mockState;

  beforeEach(() => {
    mockState = {
      wifiNameSt: 'Noky',
      isAppSt: true,
    };
    store.getState.mockImplementation(() => mockState);
    requests.fetchRoku.mockResolvedValue(undefined);
    requests.sendIfttt.mockResolvedValue(undefined);
    roku.getPlayState.mockResolvedValue('pause');
    Statusbar.updatePlayState.mockImplementation(() => {});
  });

  test.each([
    ['rev', 'Rev'],
    ['fwd', 'Fwd'],
  ])('external sends Roku keydown %s when wifiNameSt === "Noky" (AC-3)', async (table, rokuValue) => {
    await toolbarHandler.external({}, { table }, 'UPDATE');

    expect(requests.fetchRoku).toHaveBeenCalledWith({ key: 'keydown', value: rokuValue });
    expect(requests.sendIfttt).not.toHaveBeenCalled();
  });

  test.each(['rev', 'fwd'])('external sends IFTTT %s when off Noky (AC-3)', async (table) => {
    mockState.wifiNameSt = 'Cometa';

    await toolbarHandler.external({}, { table }, 'UPDATE');

    expect(requests.sendIfttt).toHaveBeenCalledWith({ device: 'rokuSala', key: 'command', value: table });
    expect(requests.fetchRoku).not.toHaveBeenCalled();
  });

  test('external playState keeps Noky and non-Noky characterization behavior', async () => {
    await toolbarHandler.external({}, { table: 'playState', id: 'play' }, 'UPDATE');
    expect(roku.getPlayState).toHaveBeenCalledWith('state');
    expect(requests.fetchRoku).toHaveBeenCalledWith({ key: 'keypress', value: 'Play' });

    jest.clearAllMocks();
    mockState.wifiNameSt = '';
    await toolbarHandler.external({}, { table: 'playState', id: 'pause' }, 'UPDATE');
    expect(requests.sendIfttt).toHaveBeenCalledWith({ device: 'rokuSala', key: 'command', value: 'pause' });
  });

  test('internal updates Statusbar.updatePlayState only for playState events and skips rev/fwd (AC-4)', () => {
    toolbarHandler.internal({}, { table: 'playState', id: 'play' }, 'UPDATE');
    expect(Statusbar.updatePlayState).toHaveBeenCalledWith(true);

    Statusbar.updatePlayState.mockClear();
    toolbarHandler.internal({}, { table: 'playState', id: 'pause' }, 'UPDATE');
    expect(Statusbar.updatePlayState).toHaveBeenCalledWith(false);

    Statusbar.updatePlayState.mockClear();
    toolbarHandler.internal({}, { table: 'rev' }, 'UPDATE');
    toolbarHandler.internal({}, { table: 'fwd' }, 'UPDATE');
    expect(Statusbar.updatePlayState).not.toHaveBeenCalled();
  });
});
