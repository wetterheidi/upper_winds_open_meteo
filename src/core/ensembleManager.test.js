import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppState } from './state.js';
import { Settings } from './settings.js';
import { Utils } from './utils.js';
import { I18n } from './i18n.js';
import { fetchEnsembleWeatherData, processAndVisualizeEnsemble } from './ensembleManager.js';

const LEVELS = [[1000, 110], [950, 540], [925, 760], [900, 990], [850, 1460], [800, 1960], [700, 3010], [600, 4210], [500, 5570]];
const TIMES = ['2026-01-01T00:00', '2026-01-01T01:00', '2026-01-01T02:00'];

/** Stündliche API-Antwort; die Windrichtung unterscheidet sich je Stunde (90/180/270°). */
function hourly(suffix = '') {
    const row = fn => TIMES.map((_, i) => fn(i));
    const h = {
        [`surface_pressure${suffix}`]: row(() => 1010), [`temperature_2m${suffix}`]: row(() => 12),
        [`relative_humidity_2m${suffix}`]: row(() => 60),
        [`wind_speed_10m${suffix}`]: row(() => 15), [`wind_direction_10m${suffix}`]: row(i => 90 * (i + 1)),
    };
    LEVELS.forEach(([p, z], n) => {
        h[`geopotential_height_${p}hPa${suffix}`] = row(() => z);
        h[`temperature_${p}hPa${suffix}`] = row(() => 10 - 5 * n);
        h[`relative_humidity_${p}hPa${suffix}`] = row(() => 50);
        h[`cloud_cover_${p}hPa${suffix}`] = row(() => 0);
        h[`wind_speed_${p}hPa${suffix}`] = row(() => 30);
        h[`wind_direction_${p}hPa${suffix}`] = row(i => 90 * (i + 1));
    });
    return h;
}

let circles;
let responses;
let inputs;
beforeEach(() => {
    circles = [];
    const layer = { addTo: () => layer, bindTooltip: text => { circles.at(-1).tooltip = text; } };
    vi.stubGlobal('L', { layerGroup: () => layer, circle: center => { circles.push({ center }); return layer; } });
    inputs = {
        openingAltitude: '1200', exitAltitude: '3000', interpStep: '200', canopySpeed: '20', descentRate: '3.5',
        legHeightDownwind: '300', legHeightBase: '200', legHeightFinal: '100',
    };
    vi.stubGlobal('document', { getElementById: id => (inputs[id] ? { value: inputs[id] } : null), querySelector: () => null });
    responses = [];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => responses.shift() })));
    vi.spyOn(I18n, 't').mockClear();
    vi.spyOn(Utils, 'handleMessage').mockImplementation(() => { });
    vi.spyOn(console, 'log').mockImplementation(() => { });
    Settings.state.userSettings = { ...Settings.defaultSettings, currentEnsembleScenario: 'all_models' };
    Object.assign(AppState, {
        map: { removeLayer: () => { } }, lastLat: 48 + Math.random(), lastLng: 11, lastAltitude: 30,
        ensembleModelsData: null, ensembleLayerGroup: null, cloudThresholds: ['main'],
        customPressureLevels: [1009.1, 1005.2, 998.3], // native Level des Hauptmodells
        weatherData: { time: TIMES },
    });
});

const load = (models, h) => {
    Settings.state.userSettings.selectedEnsembleModels = models;
    responses.push({ hourly: { time: TIMES, ...h } });
    return fetchEnsembleWeatherData();
};

describe('Ensemble-Kreise', () => {
    it('zeichnet einen Kreis je Modell, auch wenn das Hauptmodell native Level nutzt', async () => {
        await load(['icon_global', 'gfs_global'], { ...hourly('_icon_global'), ...hourly('_gfs_global') });
        processAndVisualizeEnsemble(0);
        expect(circles).toHaveLength(2);
        expect(AppState.customPressureLevels).toEqual([1009.1, 1005.2, 998.3]);
        expect(AppState.cloudThresholds).toEqual(['main']);
        expect(AppState.weatherData.time).toBe(TIMES);
    });

    it('übernimmt die Daten auch bei nur einem Modell (Antwort ohne Modellnamen)', async () => {
        await load(['gfs_global'], hourly());
        processAndVisualizeEnsemble(0);
        expect(circles).toHaveLength(1);
    });

    it('ordnet nach Uhrzeit zu, nicht nach Slider-Index', async () => {
        await load(['gfs_global'], hourly());
        AppState.weatherData = { time: ['2026-01-01T02:00', '2026-01-01T03:00'] };
        processAndVisualizeEnsemble(0);
        const [shown] = circles.splice(0);
        AppState.weatherData = { time: TIMES };
        processAndVisualizeEnsemble(2); // dieselbe Uhrzeit auf der anderen Zeitachse
        processAndVisualizeEnsemble(0); // andere Uhrzeit, anderer Wind
        expect(shown.center).toEqual(circles[0].center);
        expect(shown.center).not.toEqual(circles[1].center);

        circles.length = 0;
        AppState.weatherData = { time: ['2026-01-01T02:00', '2026-01-01T03:00'] };
        processAndVisualizeEnsemble(1); // 03:00 fehlt im Ensemble
        processAndVisualizeEnsemble(1);
        expect(circles).toHaveLength(0);
        expect(Utils.handleMessage).toHaveBeenCalledTimes(1);
    });

    it('zeichnet in ft dieselben Kreise wie in m', async () => {
        await load(['gfs_global'], hourly());
        processAndVisualizeEnsemble(0);
        Settings.state.userSettings.heightUnit = 'ft';
        Object.assign(inputs, {
            openingAltitude: '3937', exitAltitude: '9843',
            interpStep: '656', legHeightDownwind: '984', legHeightBase: '656', legHeightFinal: '328',
        });
        processAndVisualizeEnsemble(0);
        expect(circles).toHaveLength(2);
        expect(circles[1].center[0]).toBeCloseTo(circles[0].center[0], 4);
        expect(circles[1].center[1]).toBeCloseTo(circles[0].center[1], 4);
        const layers = I18n.t.mock.calls.filter(([key]) => key === 'ensemble.tooltip_mean_wind').map(([, values]) => values);
        // 30 km/h = 16,2 kt
        expect(layers).toMatchObject([
            { lower: 300, upper: 1000, unit: 'm', dir: 90, speed: '16.2' },
            { lower: 984, upper: 3281, unit: 'ft', dir: 90, speed: '16.2' },
        ]);
    });

    it('holt die Daten nach einem DIP-Wechsel neu, statt die alten zu zeichnen', async () => {
        await load(['gfs_global'], hourly());
        AppState.lastLat += 1;
        responses.push({ hourly: { time: TIMES, ...hourly() } });
        processAndVisualizeEnsemble(0);
        processAndVisualizeEnsemble(0);
        expect(circles).toHaveLength(0);
        await vi.waitFor(() => expect(circles).toHaveLength(1));
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
