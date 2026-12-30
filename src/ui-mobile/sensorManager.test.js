import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AppState } from '../core/state.js';
import { SensorManager } from './sensorManager.js';

let now, lat, landings;
beforeEach(() => {
    [now, lat, landings] = [0, 48, 0];
    vi.spyOn(console, 'log').mockImplementation(() => { });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('document', { dispatchEvent: () => { landings++; AppState.isAutoRecording = false; } });
    AppState.isAutoRecording = true;
    AppState.recordedTrackPoints = Array(20).fill({});
    SensorManager.checkLanding(5, { lat, lng: 11 }); // Zustand zurücksetzen
});
afterEach(() => { AppState.isAutoRecording = false; AppState.recordedTrackPoints = []; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Fliegt/steht `seconds` lang mit Sinkrate und Fahrt über Grund (m/s). */
const run = (seconds, rate, speed) => {
    for (let i = 0; i < seconds; i++) {
        now += 1000;
        lat += speed / 111195;
        SensorManager.checkLanding(rate, { lat, lng: 11 });
    }
};

describe('checkLanding', () => {
    it('meldet die Landung erst nach 10 ruhigen Sekunden', () => {
        run(10, 0, 0.3);
        expect(landings).toBe(0);
        run(1, 0, 0.3);
        expect(landings).toBe(1);
    });

    it('hält Schirmfahrt ohne Sinken nicht für die Landung, erkennt sie danach aber', () => {
        run(60, 0.2, 7);
        expect(landings).toBe(0);
        run(30, 4, 7);
        run(11, 0, 0);
        expect(landings).toBe(1);
    });

    it('Abtransport nach der Landung löst nichts mehr aus', () => {
        run(11, 0, 0);
        run(300, 0, 15);
        run(60, 0, 0);
        expect(landings).toBe(1);
    });

    it('fährt der Springer vor Ablauf der 10 s los, endet die Aufzeichnung beim nächsten Halt', () => {
        run(5, 0, 0);
        run(120, 0, 15);
        expect(landings).toBe(0);
        run(25, 0, 0);
        expect(landings).toBe(1);
    });
});
