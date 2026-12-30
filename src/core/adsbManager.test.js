import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const native = vi.hoisted(() => ({ isNative: true, CapacitorHttp: { get: null } }));
vi.mock('./capacitor-adapter.js', () => ({ getCapacitor: async () => native }));


const AC = { hex: 'abc123', flight: 'DROP1 ', lat: 48, lon: 11, alt_baro: 5000 };
const ok = (ac = [AC]) => ({ status: 200, data: { ac } });
const LOL = 'https://api.adsb.lol';
const FI = 'https://opendata.adsb.fi/api';

let events, get, adsb;
const urls = () => get.mock.calls.map(c => c[0].url);
const updates = () => events.filter(e => e.type === 'adsb:aircraftUpdated');
// adsbManager wird je Test neu geladen (Merker für Ausfälle), daher auch AppState/Utils frisch holen
const fresh = async () => {
    vi.resetModules();
    adsb = await import('./adsbManager.js');
    const state = (await import('./state.js')).AppState;
    const utils = (await import('./utils.js')).Utils;
    Object.assign(state, { lastLat: 48.123456, lastLng: 11.567891 });
    vi.spyOn(utils, 'handleError').mockImplementation(() => { });
    vi.spyOn(utils, 'handleMessage').mockImplementation(() => { });
    return { state, utils };
};

beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    ['log', 'warn', 'error'].forEach(m => vi.spyOn(console, m).mockImplementation(() => { }));
    vi.stubGlobal('document', { getElementById: () => null, dispatchEvent: (e) => events.push(e) });
    native.isNative = true;
    get = native.CapacitorHttp.get = vi.fn(async () => ok());
});
afterEach(() => { adsb.stopAircraftTracking(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('Flugzeugsuche in der App', () => {
    it('fragt zuerst adsb.lol und nur mit gerundeten Koordinaten', async () => {
        await fresh();
        await adsb.findAndSelectJumpShip();
        expect(urls()).toEqual([`${LOL}/v2/lat/48.12/lon/11.57/dist/15`]);
        expect(events.at(-1).type).toBe('adsb:showSelection');
    });

    it.each([
        ['Abfragelimit', async () => ({ status: 429, data: 'Too many requests' })],
        ['Netzfehler', async () => { throw new Error('timeout'); }],
        ['unlesbarer Antwort', async () => ({ status: 200, data: '<html>' })],
    ])('weicht bei %s auf adsb.fi aus', async (_, failure) => {
        await fresh();
        get.mockImplementation(async ({ url }) => url.startsWith(LOL) ? failure() : ok());
        await adsb.findAndSelectJumpShip();
        expect(urls().at(-1)).toBe(`${FI}/v3/lat/48.12/lon/11.57/dist/15`);
        expect(events.at(-1).detail.aircraftList).toHaveLength(1);
    });

    it('überspringt den ausgefallenen Dienst zehn Minuten lang', async () => {
        await fresh();
        get.mockImplementation(async ({ url }) => url.startsWith(LOL) ? { status: 429 } : ok());
        await adsb.findAndSelectJumpShip();
        await adsb.findAndSelectJumpShip();
        expect(urls().filter(u => u.startsWith(LOL))).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(10 * 60e3);
        await adsb.findAndSelectJumpShip();
        expect(urls().filter(u => u.startsWith(LOL))).toHaveLength(2);
    });

    it('wechselt nicht, nur weil kein Flugzeug in der Nähe ist', async () => {
        await fresh();
        get.mockResolvedValue(ok([]));
        await adsb.findAndSelectJumpShip();
        expect(get).toHaveBeenCalledTimes(1);
    });

    it('meldet einen Fehler, wenn beide ausfallen, und versucht es danach wieder bei beiden', async () => {
        const { utils } = await fresh();
        get.mockResolvedValue({ status: 503 });
        await adsb.findAndSelectJumpShip();
        expect(utils.handleError).toHaveBeenCalledTimes(1);
        await adsb.findAndSelectJumpShip();
        expect(get).toHaveBeenCalledTimes(4);
    });
});

describe('Verfolgung', () => {
    const start = () => adsb.startAircraftTracking({ icao24: 'abc123', callsign: 'DROP1', lat: 48, lon: 11 });

    it('läuft bei erreichtem Limit mit adsb.fi weiter', async () => {
        await fresh();
        start();
        await vi.advanceTimersByTimeAsync(0);
        get.mockImplementation(async ({ url }) => url.startsWith(LOL) ? { status: 429 } : ok());
        await vi.advanceTimersByTimeAsync(20e3);
        expect(updates()).toHaveLength(3);
        expect(urls().at(-1)).toBe(`${FI}/v2/hex/abc123`);
    });

    it('stapelt keine Abfragen und verwirft Antworten nach dem Stoppen', async () => {
        const { state } = await fresh();
        let answer;
        get.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
        start();
        await vi.advanceTimersByTimeAsync(30e3);
        expect(get).toHaveBeenCalledTimes(1);
        adsb.stopAircraftTracking();
        answer(ok());
        await vi.advanceTimersByTimeAsync(0);
        expect(updates()).toHaveLength(0);
        expect(state.adsbTrackPoints).toEqual([]);
    });
});

describe('Flugzeugsuche im Browser', () => {
    beforeEach(() => {
        native.isNative = false;
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ac: [AC] }))));
    });

    it('fragt ohne eigene Weiterleitung keinen Dienst ab', async () => {
        const { utils } = await fresh();
        await adsb.findAndSelectJumpShip();
        expect(fetch).not.toHaveBeenCalled();
        expect(utils.handleError).toHaveBeenCalled();
    });

    it('nutzt die eigene Weiterleitung, wenn sie eingerichtet ist', async () => {
        vi.stubEnv('VITE_ADSB_PROXY', '/adsb');
        await fresh();
        await adsb.findAndSelectJumpShip();
        expect(fetch.mock.calls.map(c => c[0])).toEqual(['/adsb/v3/lat/48.12/lon/11.57/dist/15']);
        expect(events.at(-1).type).toBe('adsb:showSelection');
    });
});
