import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AppState } from './state.js';
import { Settings } from './settings.js';
import { isAutoupdateDue } from './autoupdateManager.js';

const slider = { value: '0', max: '47' };
beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 2, 3, 30) });
    vi.stubGlobal('document', { getElementById: (id) => (id === 'timeSlider' ? slider : null) });
    Settings.state.userSettings = { ...Settings.defaultSettings, autoupdate: true };
    // Daten beginnen gestern um 00 UTC: aktuelle Stunde = Index 27
    const time = Array.from({ length: 48 }, (_, i) => new Date(Date.UTC(2026, 0, 1, i)).toISOString().slice(0, 16));
    Object.assign(AppState, { lastLat: 48, lastLng: 11, weatherData: { time } });
    Object.assign(slider, { value: '27', max: '47' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); AppState.weatherData = null; });

describe('isAutoupdateDue', () => {
    it('lädt nur neu, wenn der Slider nicht auf der aktuellen Stunde steht', () => {
        expect(isAutoupdateDue(false)).toBe(false);
        expect(isAutoupdateDue(true)).toBe(true);
        vi.setSystemTime(Date.UTC(2026, 0, 2, 4, 0));
        expect(isAutoupdateDue(false)).toBe(true);
    });
    it('lädt nicht in Dauerschleife, wenn die Vorhersage vor der aktuellen Stunde endet', () => {
        Object.assign(slider, { value: '23', max: '23' });
        expect(isAutoupdateDue(false)).toBe(false);
    });
    it('wartet beim Start auf Standort und ersten Abruf', () => {
        AppState.weatherData = null;
        expect(isAutoupdateDue(true)).toBe(false);
        AppState.lastLat = null;
        expect(isAutoupdateDue(false)).toBe(false);
    });
});
