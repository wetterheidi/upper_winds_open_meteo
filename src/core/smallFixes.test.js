import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { AppState } from './state.js';
import { Settings } from './settings.js';
import { Utils } from './utils.js';
import { I18n } from './i18n.js';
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
