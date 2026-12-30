import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const loads = vi.hoisted(() => ({ fetchModelLevelData: null }));
vi.mock('./modelLevelManager.js', async (original) => ({
    ...(await original()),
    fetchModelLevelData: (...args) => loads.fetchModelLevelData(...args),
    fetchIconRunMeta: async () => { throw new Error('offline'); },
}));

import { AppState } from './state.js';
import { Settings } from './settings.js';
import { Utils } from './utils.js';
import { calculateCanopyCircles, calculateExitCircle, calculateFreeFall } from './jumpPlanner.js';
import { analyzeCloudLayers, fetchWeatherForLocation, findTimeIndex, interpolateWeatherData } from './weatherManager.js';

beforeEach(() => {
    ['log', 'warn', 'error'].forEach(m => vi.spyOn(console, m).mockImplementation(() => { }));
    vi.spyOn(Utils, 'handleError').mockImplementation(() => { });
    vi.spyOn(Utils, 'handleMessage').mockImplementation(() => { });
    vi.stubGlobal('document', { getElementById: (id) => ({ value: Settings.state.userSettings[id] ?? '' }), querySelector: () => null });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { }, removeItem: () => { } });
    Settings.state.userSettings = { ...Settings.defaultSettings, calculateJump: true, showCanopyArea: true, showExitArea: true };
    Object.assign(AppState, { lastLat: 48, lastLng: 11, lastAltitude: 500, customPressureLevels: null, cloudThresholds: [], weatherData: { time: ['2026-01-01T12:00'] } });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const profile = (windAt) => Array.from({ length: 51 }, (_, i) => ({ height: 500 + i * 100, displayHeight: i * 100, ...windAt(i * 100) }));

describe('Wind über Nord', () => {
    it('interpoliert zwischen 350° und 10° über 0° statt über 180°', () => {
        const run = (windAt) => calculateFreeFall(AppState.weatherData, 3050, 1200, profile(windAt), 48, 11, 500, 0);
        const crossing = run(h => ({ spd: 60, dir: h <= 3000 ? 350 : 10 }));
        const north = run(() => ({ spd: 60, dir: 0 }));
        // Gegenwind bleibt Gegenwind: Die Wurfweite darf nicht um das Doppelte des Windes springen
        expect(Math.abs(crossing.distance - north.distance)).toBeLessThan(40);
    });
});

describe('Safety Height', () => {
    it('Schirmfahrt- und Exitkreise mitteln den Wind über dieselbe Schicht', () => {
        Object.assign(Settings.state.userSettings, { safetyHeight: 300, openingAltitude: 1200, exitAltitude: 3000 });
        const spy = vi.spyOn(Utils, 'calculateMeanWind');
        const data = profile(h => ({ spd: 10 + h / 100, dir: 270 }));
        const layers = (fn) => { spy.mockClear(); expect(fn(data)).toBeTruthy(); return spy.mock.calls.slice(0, 2).map(c => c.slice(3)); };
        const canopy = layers(calculateCanopyCircles);
        expect(canopy).toEqual(layers(calculateExitCircle));
        expect(canopy[0][1]).toBe(500 + 1200 - 200); // nie oberhalb der Öffnungshöhe
    });
});

describe('findTimeIndex', () => {
    const time = Array.from({ length: 48 }, (_, i) => new Date(Date.UTC(2026, 0, 1, i)).toISOString().slice(0, 16));
    it('findet den Treffer bzw. den nächstgelegenen Zeitpunkt', () => {
        expect(findTimeIndex({ time }, '2026-01-02T03:00')).toBe(27);
        expect(findTimeIndex({ time }, '2026-01-02T03:00:00Z')).toBe(27);
        expect(findTimeIndex({ time }, '2026-01-05T00:00')).toBe(47);
        expect(findTimeIndex({ time }, '2025-12-30T00:00')).toBe(0);
        expect(findTimeIndex({ time: ['2026-01-01T00:00', '2026-01-01T03:00', '2026-01-01T06:00'] }, '2026-01-01T05:00')).toBe(2);
    });
});

/** Native Level: Schlüssel aus Stunde 0, tatsächlicher Druck in Stunde 1 um `drop` hPa tiefer. */
function nativeWeather(drop, speed = 20) {
    const time = [0, 1].map(i => new Date(Date.now() + i * 3600e3).toISOString().slice(0, 13) + ':00');
    const two = (v) => [v, v];
    const h = {
        time, surface_pressure: [955, 955 - drop], surface_pressure_model: [955, 955 - drop], temperature_2m: two(12),
        relative_humidity_2m: two(60), wind_speed_10m: two(10), wind_direction_10m: two(270),
    };
    [[950, 540], [900, 990], [850, 1460], [700, 3010]].forEach(([p, z]) => Object.assign(h, {
        [`pressure_${p}hPa`]: [p, p - drop], [`geopotential_height_${p}hPa`]: two(z), [`temperature_${p}hPa`]: two(5),
        [`relative_humidity_${p}hPa`]: two(50), [`cloud_cover_${p}hPa`]: two(0), [`wind_speed_${p}hPa`]: two(speed), [`wind_direction_${p}hPa`]: two(270),
    }));
    return h;
}

describe('Druck auf nativen Leveln', () => {
    it('gilt für die gewählte Stunde, nicht für die erste', () => {
        AppState.customPressureLevels = [950, 900, 850, 700];
        AppState.cloudThresholds = analyzeCloudLayers(nativeWeather(20));
        const at = (i) => interpolateWeatherData(nativeWeather(20), i, 100, 500, 'm').find(d => d.displayHeight === 1000).pressure;
        expect(at(0) - at(1)).toBeCloseTo(20, 0);
    });
});

describe('Mehrere Wetterabrufe kurz nacheinander', () => {
    it('übernimmt nur den jüngsten, auch wenn der ältere später fertig wird', async () => {
        const pending = {};
        loads.fetchModelLevelData = (lat, lon, model, start, end, state) => new Promise((resolve) => {
            pending[lat] = () => {
                state.customPressureLevels = lat === 48 ? [111] : [950, 900, 850, 700];
                state.lastDataServer = { host: `server-${lat}`, fallback: false };
                resolve(nativeWeather(0, lat));
            };
        });
        vi.stubGlobal('document', {
            getElementById: (id) => (id === 'modelSelect' ? { value: 'icon_d2', options: [], add() { }, innerHTML: '', appendChild() { } } : null),
            createElement: () => ({}), dispatchEvent: () => true, querySelector: () => null, querySelectorAll: () => [],
        });
        vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ hourly: { temperature_2m: [1] } })));
        const first = fetchWeatherForLocation(48, 11);
        await vi.waitFor(() => expect(pending[48]).toBeTruthy());
        const second = fetchWeatherForLocation(50, 8);
        await vi.waitFor(() => expect(pending[50]).toBeTruthy());
        pending[50]();
        const result = await second;
        pending[48]();
        expect(await first).toBe(result);
        expect(result.wind_speed_950hPa[0]).toBe(50);
        expect(AppState.weatherData).toBe(result);
        expect(AppState.customPressureLevels).toEqual([950, 900, 850, 700]);
        expect(AppState.lastDataServer.host).toBe('server-50');
        expect(Utils.handleError).not.toHaveBeenCalled();
    });
});
