import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Settings } from './settings.js';
import { HEIGHT_SETTING_IDS, convertHeightSettings, getHeightSettingMeters, metersToStoredHeight } from './heightUnits.js';
import { getSeparationFromTAS } from './jumpPlanner.js';

let inputs;
beforeEach(() => {
    inputs = {};
    vi.stubGlobal('document', { getElementById: id => inputs[id] ?? null, querySelector: () => null });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    Settings.state.userSettings = { ...Settings.defaultSettings };
    HEIGHT_SETTING_IDS.forEach(id => { inputs[id] = { value: String(Settings.defaultSettings[id] ?? 0) }; });
});

describe('Umschalten der Höheneinheit', () => {
    it('rechnet Eingabefelder und gespeicherte Werte gemeinsam um', () => {
        Settings.state.userSettings.heightUnit = 'ft';
        convertHeightSettings('ft');
        expect(inputs.exitAltitude.value).toBe(9843);
        expect(Settings.state.userSettings.exitAltitude).toBe(9843);
        expect(Settings.state.userSettings.upperLimit).toBe(9843);
        const saved = JSON.parse(localStorage.setItem.mock.calls.at(-1)[1]);
        expect(saved.exitAltitude).toBe(9843);
    });

    it('landet nach m -> ft -> m wieder bei den Ausgangswerten', () => {
        const before = HEIGHT_SETTING_IDS.map(id => Number(Settings.state.userSettings[id] ?? 0));
        convertHeightSettings('ft');
        convertHeightSettings('m');
        expect(HEIGHT_SETTING_IDS.map(id => Settings.state.userSettings[id])).toEqual(before);
    });

    it('liefert gespeicherte Höhen unabhängig von der Einheit in Metern', () => {
        Object.assign(Settings.state.userSettings, { heightUnit: 'ft', exitAltitude: 13123 });
        expect(getHeightSettingMeters('exitAltitude', 3000)).toBeCloseTo(4000, 0);
        expect(metersToStoredHeight(-100)).toBe(-328);
        Settings.state.userSettings.exitAltitude = '';
        expect(getHeightSettingMeters('exitAltitude', 3000)).toBe(3000);
    });

    it('empfiehlt in ft dieselbe Separation wie in m', () => {
        for (const ias of [70, 80, 90, 100]) {
            Object.assign(Settings.state.userSettings, { heightUnit: 'm', exitAltitude: 4000 });
            const inMeters = getSeparationFromTAS(ias);
            Object.assign(Settings.state.userSettings, { heightUnit: 'ft', exitAltitude: 13123 });
            expect(getSeparationFromTAS(ias)).toBe(inMeters);
        }
    });
});
