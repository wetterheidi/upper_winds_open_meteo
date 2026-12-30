import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const native = vi.hoisted(() => ({ isNative: false, CapacitorHttp: { get: null } }));
vi.mock('./capacitor-adapter.js', () => ({ getCapacitor: async () => native }));

import { AppState } from './state.js';
import { Settings } from './settings.js';
import { Utils } from './utils.js';
import { I18n } from './i18n.js';
import { findAndSelectJumpShip } from './adsbManager.js';
import * as RainRadar from './rainRadarManager.js';

let events;
beforeEach(() => {
    events = [];
    ['log', 'warn', 'error'].forEach(m => vi.spyOn(console, m).mockImplementation(() => { }));
    vi.spyOn(Utils, 'handleError').mockImplementation(() => { });
    vi.spyOn(Utils, 'handleMessage').mockImplementation(() => { });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { } });
    vi.stubGlobal('document', { documentElement: {}, getElementById: () => null, querySelectorAll: () => [], dispatchEvent: (e) => events.push(e) });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Sprache beim ersten Start', () => {
    it('folgt der Browsersprache', async () => {
        vi.stubGlobal('navigator', { language: 'de-AT' });
        vi.stubGlobal('__APP_VERSION__', 'test');
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
        Settings.state.userSettings = { ...Settings.defaultSettings };
        await I18n.initialize();
        expect(fetch.mock.calls[0][0]).toContain('locales/de.json');
        expect(Settings.state.userSettings.language).toBe('de');
    });
});

describe('Flugzeugsuche', () => {
    beforeEach(() => Object.assign(AppState, { lastLat: 48.123456, lastLng: 11.567891 }));

    it('fragt in der App adsb.lol direkt und nur mit gerundeten Koordinaten', async () => {
        native.isNative = true;
        native.CapacitorHttp.get = vi.fn(async () => ({ status: 200, data: { ac: [{ hex: 'abc', lat: 48, lon: 11, alt_baro: 5000 }] } }));
        await findAndSelectJumpShip();
        expect(native.CapacitorHttp.get.mock.calls[0][0].url).toBe('https://api.adsb.lol/v2/lat/48.12/lon/11.57/dist/15');
        expect(events.at(-1).type).toBe('adsb:showSelection');
    });

    it('verwendet im Browser keine fremden Proxys', async () => {
        native.isNative = false;
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
        await findAndSelectJumpShip();
        expect(fetch.mock.calls.map(c => new URL(c[0]).host)).toEqual(['api.adsb.lol']);
        expect(Utils.handleError).toHaveBeenCalled();
    });
});

describe('Regenradar-Aktualisierung', () => {
    let layers;
    const visible = () => layers.filter(l => l.onMap && l.opacity > 0).length;
    const frames = () => new Response(JSON.stringify({ radar: { past: [{ time: 1, path: '/a' }, { time: 2, path: '/b' }] } }));
    beforeEach(() => {
        vi.useFakeTimers();
        layers = [];
        AppState.map = { removeLayer: (l) => { l.onMap = false; } };
        vi.stubGlobal('L', { tileLayer: () => { const l = { opacity: 0, onMap: false, addTo() { l.onMap = true; }, setOpacity(o) { l.opacity = o; } }; layers.push(l); return l; } });
        vi.stubGlobal('fetch', vi.fn(async () => frames()));
    });
    afterEach(() => RainRadar.hideRadar());

    it('blendet ein wegen der Zeitauswahl ausgeblendetes Radar nicht wieder ein', async () => {
        await RainRadar.showRadar();
        expect(visible()).toBe(1);
        RainRadar.handleTimeChange(new Date(Date.now() + 5 * 3600e3).toISOString());
        expect(visible()).toBe(0);
        await vi.advanceTimersByTimeAsync(10 * 60e3);
        expect(layers).toHaveLength(4);
        expect(visible()).toBe(0);
        RainRadar.handleTimeChange(new Date().toISOString());
        expect(visible()).toBe(1);
    });

    it('verwirft eine laufende Aktualisierung, wenn das Radar inzwischen ausgeschaltet wurde', async () => {
        await RainRadar.showRadar();
        let answer;
        vi.stubGlobal('fetch', vi.fn(() => new Promise(r => { answer = r; })));
        await vi.advanceTimersByTimeAsync(10 * 60e3);
        RainRadar.hideRadar();
        answer(frames());
        await vi.advanceTimersByTimeAsync(10);
        expect(layers.filter(l => l.onMap)).toHaveLength(0);
    });
});
