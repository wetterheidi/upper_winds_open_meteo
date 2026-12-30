import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DateTime } from 'luxon';

const capacitor = vi.hoisted(() => ({ isNative: true, Filesystem: { writeFile: null }, Directory: { Documents: 'DOCUMENTS' } }));
vi.mock('./capacitor-adapter.js', () => ({ getCapacitor: async () => capacitor }));

import { AppState } from './state.js';
import { Settings } from './settings.js';
import { Utils } from './utils.js';
import { saveRecordedTrack, retryPendingTracks } from './trackManager.js';
import { analyzeTerrainClearance } from './jumpPlanner.js';
import { analyzeCloudLayers, interpolateWeatherData } from './weatherManager.js';
import { fetchSoundingData } from './soundingManager.js';

let store;
beforeEach(() => {
    vi.restoreAllMocks();
    store = {};
    vi.stubGlobal('localStorage', {
        getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; },
    });
    ['log', 'warn', 'error'].forEach(m => vi.spyOn(console, m).mockImplementation(() => { }));
    vi.spyOn(Utils, 'handleError').mockImplementation(() => { });
    vi.spyOn(Utils, 'handleMessage').mockImplementation(() => { });
    Settings.state.userSettings = { ...Settings.defaultSettings, calculateJump: true, showCanopyArea: true };
    Object.assign(AppState, { lastLat: 48, lastLng: 11, lastAltitude: 500, customPressureLevels: null, cloudThresholds: [] });
});

const levels = [[950, 540], [900, 990], [850, 1460], [800, 1960], [700, 3010], [600, 4210]];
function weather(levelList = levels, surfacePressure = 955) {
    const h = {
        time: ['2026-01-01T12:00'], surface_pressure: [surfacePressure], temperature_2m: [12], relative_humidity_2m: [60],
        wind_speed_10m: [10], wind_direction_10m: [270],
    };
    levelList.forEach(([p, z], n) => Object.assign(h, {
        [`geopotential_height_${p}hPa`]: [z], [`temperature_${p}hPa`]: [10 - 5 * n], [`relative_humidity_${p}hPa`]: [50],
        [`cloud_cover_${p}hPa`]: [0], [`wind_speed_${p}hPa`]: [20 + n], [`wind_direction_${p}hPa`]: [270],
    }));
    return h;
}

describe('Aufgezeichneter Track bei Schreibfehlern', () => {
    beforeEach(() => {
        vi.spyOn(Utils, 'getAltitude').mockResolvedValue(498);
        AppState.recordedTrackPoints = [0, 1, 2].map(i => ({ lat: 48 + i / 1000, lng: 11, ele: 900 - i, time: DateTime.utc(2026, 1, 1, 12, 0, i) }));
    });

    it('bleibt erhalten und wird beim nächsten Start nachgespeichert', async () => {
        capacitor.Filesystem.writeFile = vi.fn().mockRejectedValue(new Error('no permission'));
        expect(await saveRecordedTrack()).toBe(false);
        expect(JSON.parse(store.pendingRecordedTracks)).toHaveLength(1);

        capacitor.Filesystem.writeFile = vi.fn().mockResolvedValue({});
        expect(await retryPendingTracks()).toBe(1);
        expect(capacitor.Filesystem.writeFile.mock.calls[0][0].data.match(/<trkpt/g)).toHaveLength(3);
        expect(store.pendingRecordedTracks).toBeUndefined();
    });

    it('behält die Punkte, wenn auch die Zwischenspeicherung scheitert', async () => {
        capacitor.Filesystem.writeFile = vi.fn().mockRejectedValue(new Error('disk full'));
        localStorage.setItem = () => { throw new Error('QuotaExceeded'); };
        await saveRecordedTrack();
        expect(AppState.recordedTrackPoints).toHaveLength(3);
    });

    it('räumt nach erfolgreichem Speichern auf', async () => {
        capacitor.Filesystem.writeFile = vi.fn().mockResolvedValue({});
        expect(await saveRecordedTrack()).toBe(true);
        expect(capacitor.Filesystem.writeFile.mock.calls[0][0].data).toContain('<ele>498.00</ele>');
        expect(AppState.recordedTrackPoints).toEqual([]);
        expect(store.pendingRecordedTracks).toBeUndefined();
    });
});

describe('Geländeanalyse bei fehlenden Höhendaten', () => {
    let altitudes;
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 100 });
        const inputs = { exitAltitude: '3000', openingAltitude: '1200', legHeightDownwind: '300', legHeightBase: '200', legHeightFinal: '100', canopySpeed: '20', descentRate: '3.5', terrainClearance: '100' };
        vi.stubGlobal('document', { getElementById: id => (inputs[id] ? { value: inputs[id] } : null), querySelector: () => null });
        vi.stubGlobal('L', { latLng: (a, b) => (Array.isArray(a) ? { lat: a[0], lng: a[1] } : { lat: a, lng: b }) });
        AppState.map = { distance: (a, b) => Math.hypot(a.lat - b.lat, a.lng - b.lng) * 111320 };
        AppState.weatherData = weather();
        AppState.cloudThresholds = analyzeCloudLayers(AppState.weatherData);
        AppState.terrainAnalysisCache = null;
        altitudes = vi.spyOn(Utils, 'getMultipleAltitudes');
        return () => vi.useRealTimers();
    });

    it('meldet einen Fehler, wenn keine Höhen kommen, und fragt danach neu ab', async () => {
        altitudes.mockImplementation(async pts => pts.map(() => 'N/A'));
        await expect(analyzeTerrainClearance()).rejects.toThrow();
        expect(AppState.terrainAnalysisCache).toBeNull();
        altitudes.mockImplementation(async pts => pts.map(() => 5000));
        expect((await analyzeTerrainClearance()).length).toBeGreaterThan(0);
        expect(AppState.terrainMissingPoints).toBe(0);
        expect(AppState.terrainAnalysisCache).not.toBeNull();
    });

    it('kennzeichnet lückenhafte Daten und speichert sie nicht im Cache', async () => {
        altitudes.mockImplementation(async pts => pts.map((_, i) => (i === 0 ? 'N/A' : 400)));
        await analyzeTerrainClearance();
        expect(AppState.terrainMissingPoints).toBeGreaterThan(0);
        expect(AppState.terrainAnalysisCache).toBeNull();
    });
});

describe('Level unterhalb der Geländehöhe', () => {
    it.each([500, 540, 570, 1000])('liefert bei %i m Geländehöhe nur Winde im Bereich der Eingangsdaten', base => {
        const data = weather();
        AppState.cloudThresholds = analyzeCloudLayers(data);
        const result = interpolateWeatherData(data, 0, 100, base, 'm');
        expect(result.length).toBeGreaterThan(10);
        result.forEach(({ spd, dir }) => {
            expect(spd).toBeGreaterThanOrEqual(9.9);
            expect(spd).toBeLessThanOrEqual(25.1);
            expect(dir).toBe(270);
        });
    });
});

describe('Progtemp', () => {
    const level = (p, z) => ({ p_hPa: p, z_m: z, T_C: 5, Td_C: 0, wspd_kn: 10, wdir_deg: 270, clc_pct: 0 });
    const file = [{ run_date: '20260101', run_hour: '00', surface_p_hPa: 940, valid_time: '2026-01-01T00:00', levels: [level(939, 10), level(900, 370), level(800, 1330)] }];
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async url => (String(url).endsWith('index.json')
            ? { ok: true, json: async () => ['sounding_ICON-D2_20260101_00Z_48.00N_11.00E.json'] }
            : String(url).includes('sounding_') ? { ok: true, json: async () => file } : { ok: false, status: 500 })));
    });

    it('lässt die Geländehöhe des DIP unverändert und bezieht die Level darauf', async () => {
        const data = await fetchSoundingData(48, 11, null);
        expect(AppState.lastAltitude).toBe(500);
        expect(data.geopotential_height_900hPa).toEqual([870]);
    });

    it('schätzt die Geländehöhe nur, wenn sie fehlt', async () => {
        AppState.lastAltitude = 'N/A';
        await fetchSoundingData(48, 11, null);
        expect(AppState.lastAltitude).toBeGreaterThan(600);
        expect(AppState.lastAltitude).toBeLessThan(660);
    });
});
