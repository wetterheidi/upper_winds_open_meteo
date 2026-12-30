import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const NOW = Date.parse('2026-12-30T10:00Z');
const level = (p, z) => ({ p_hPa: p, z_m: z, T_C: 5, Td_C: 0, wspd_kn: 10, wdir_deg: 270, clc_pct: 0 });
const soundingFile = (start, hours, extra = {}) => Array.from({ length: hours + 1 }, (_, h) => ({
    valid_time: `${new Date(Date.parse(start) + h * 3600e3).toISOString().slice(0, 16)}Z`,
    surface_p_hPa: 940, hsurf_m: 688, dem90_m: 698,
    levels: [level(939, 10), level(900, 370), level(800, 1330), level(90, 17000)], ...extra,
}));

let files;
let publicSurface;
let dem;
let fetchSoundingFallback;
beforeEach(async () => {
    vi.useFakeTimers({ now: NOW });
    ['log', 'warn'].forEach(m => vi.spyOn(console, m).mockImplementation(() => { }));
    vi.resetModules(); // Dateiliste ist im Modul gecacht
    ({ fetchSoundingFallback } = await import('./soundingManager.js'));
    Object.assign((await import('./state.js')).AppState, { lastAltitude: 43, customPressureLevels: null });
    publicSurface = null;
    dem = 700;
    files = { 'sounding_ICON-D2_20261230_06Z_48.00N_11.00E_OM.json': soundingFile('2026-12-30T06:00Z', 36) };
    vi.stubGlobal('fetch', vi.fn(async url => {
        const name = String(url).split('/').pop();
        if (String(url).includes('/v1/elevation')) {
            if (dem === null) throw new TypeError('offline');
            return { ok: true, status: 200, text: async () => JSON.stringify({ elevation: [dem] }) };
        }
        const body = name === 'index.json' ? Object.keys(files) : files[name] ?? (String(url).includes('api.open-meteo.com') ? publicSurface : null);
        return { ok: !!body, status: body ? 200 : 503, json: async () => body, text: async () => JSON.stringify(body ?? {}) };
    }));
});
afterEach(() => vi.useRealTimers());
const state = async () => (await import('./state.js')).AppState;

describe('Progtemp als Ersatz für Modelllevel-Daten', () => {
    it('liefert das Profil mit Bezug auf die Geländehöhe des DIP', async () => {
        const data = await fetchSoundingFallback(48, 11, 'icon_d2');
        const s = await state();
        expect(data.time).toHaveLength(37);
        expect(data.time[0]).toBe('2026-12-30T06:00');
        expect(data.geopotential_height_900hPa[0]).toBe(1070);
        expect(s.lastAltitude).toBe(43); // Höhe des vorigen DIP: weder benutzt noch überschrieben
        expect(s.customPressureLevels).toEqual([939, 900, 800]);
        expect(s).toMatchObject({ lastDataSource: 'sounding', lastModelRun: '2026-12-30 06:00Z' });
        // QFE am DIP (12 m über Modellgrund) rund 1,4 hPa niedriger; nichts Erfundenes bei Sicht/Wetter
        expect(data.surface_pressure[0]).toBeCloseTo(938.6, 0);
        expect(data.surface_pressure_model[0]).toBe(939);
        expect([data.visibility[0], data.weather_code[0]]).toEqual([null, null]);
    });

    it('übernimmt Bodenwerte von Open-Meteo, soweit vorhanden', async () => {
        publicSurface = { hourly: { time: ['2026-12-30T07:00'], wind_gusts_10m: [55], surface_pressure: [937], weather_code: [61] } };
        const data = await fetchSoundingFallback(48, 11, 'icon_d2');
        expect([data.wind_gusts_10m[1], data.surface_pressure[1], data.weather_code[1]]).toEqual([55, 937, 61]);
        expect(data.wind_gusts_10m[2]).toBeCloseTo(24.1, 0);
    });

    it.each([
        ['icon_eu', 'sounding_ICON-EU_20261230_00Z_48.00N_11.00E_OM.json'],
        ['icon_global', 'sounding_ICON_20261230_00Z_48.00N_11.00E_OM.json'],
    ])('nutzt für %s das Progtemp desselben Modells', async (model, name) => {
        await expect(fetchSoundingFallback(48, 11, model)).rejects.toThrow('Kein aktuelles Progtemp');
        vi.advanceTimersByTime(11 * 60 * 1000); // Cache der Dateiliste
        files[name] = soundingFile('2026-12-30T00:00Z', 36);
        expect((await fetchSoundingFallback(48, 11, model)).time[0]).toBe('2026-12-30T00:00');
    });

    it('nutzt am Progtemp-Ort dessen Geländehöhe, wenn kein Höhenserver antwortet', async () => {
        dem = null;
        const { fetchDemElevation } = await import('./openMeteoServers.js');
        await expect(fetchSoundingFallback(48.1, 11, 'icon_d2')).rejects.toThrow('unbekannt');
        expect(await fetchDemElevation(48, 11)).toBeNull();
        await fetchSoundingFallback(48, 11, 'icon_d2');
        expect(await fetchDemElevation(48, 11)).toBe(698);
        dem = 701; // Server wieder da
        expect(await fetchDemElevation(48, 11)).toBe(701);
    });

    it('erkennt Orte auf der Süd- und Westhalbkugel', async () => {
        files = { 'sounding_ICON_20261230_06Z_32.75S_111.57W_OM.json': soundingFile('2026-12-30T06:00Z', 24) };
        await expect(fetchSoundingFallback(-32.75, -111.57, 'icon_global')).resolves.toBeTruthy();
    });

    it('lehnt zu entfernte, zu alte und nicht passende Progtemps ab', async () => {
        await expect(fetchSoundingFallback(48.3, 11, 'icon_d2')).rejects.toThrow('Kein aktuelles');
        await expect(fetchSoundingFallback(48, 11, 'icon_d2', '2027-01-01T12:00')).rejects.toThrow('Zeitpunkt');
        dem = 1200; // anderes Tal/Berg, 11 km entfernt
        await expect(fetchSoundingFallback(48.1, 11, 'icon_d2')).rejects.toThrow('DIP');
        vi.setSystemTime(Date.parse('2026-12-30T15:30Z')); // Lauf 9,5 h alt
        await expect(fetchSoundingFallback(48, 11, 'icon_d2')).rejects.toThrow('Kein aktuelles');
    });
});
