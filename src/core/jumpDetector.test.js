import { describe, it, expect } from 'vitest';
import { DateTime } from 'luxon';
import { findExit, findFallStart, findLanding } from './jumpDetector.js';

/** Baut einen Track (1 Punkt/s) aus Sinkraten (m/s) und Fahrt über Grund (m/s). */
function track(rates, speed = 0, startHeight = 4000) {
    let [ele, lat] = [startHeight, 48];
    const points = [{ lat, lng: 11, ele, time: DateTime.fromMillis(0) }];
    rates.forEach((rate, i) => {
        ele -= rate;
        lat += speed / 111195;
        points.push({ lat, lng: 11, ele, time: DateTime.fromMillis((i + 1) * 1000) });
    });
    return points;
}
const hold = (rate, seconds) => Array(seconds).fill(rate);
const climb = hold(-4, 60); // letzter Punkt im Steigflug: Index 60
const halo = [12, 22, 31, 38, 43, 47, 50, 52, 54, 55, 55, 55];
const haho = [12, 22, 31, 35, 30, 18, 11, 8, 6]; // Schirm nach ca. 4 s
const canopy = hold(5, 40);

describe('findExit', () => {
    it('findet den Exit beim Freifallsprung schon im Fall', () => {
        expect(findExit(track([...climb, ...halo]))).toBe(60);
    });

    it('findet den Exit beim HAHO, sobald die Schirmfahrt feststeht', () => {
        expect(findExit(track([...climb, ...haho]))).toBe(-1);
        expect(findExit(track([...climb, ...haho, ...canopy]))).toBe(60);
    });

    it.each([[10, 5], [20, 4], [25, 3], [30, 5]])('hält einen Sinkflug des Flugzeugs mit %i m/s nicht für einen Exit', (rate, ramp) => {
        const dive = Array.from({ length: ramp }, (_, i) => rate * (i + 1) / ramp);
        expect(findExit(track([...climb, ...dive, ...hold(rate, 60), ...hold(4, 60)]))).toBe(-1);
    });

    it('fällt nicht auf Höhensprünge des GPS herein', () => {
        expect(findExit(track([...climb, 600, -600, ...climb]))).toBe(-1);
        expect(findExit(track([...climb, 600, ...hold(0, 30)]))).toBe(-1);
    });

    it('kommt mit Punkten ohne Höhe zurecht', () => {
        const points = track([...climb, ...halo]);
        points[20].ele = null;
        expect(findExit(points)).toBe(60);
        expect(findExit([])).toBe(-1);
    });
});

describe('findFallStart', () => {
    it('liefert den letzten Punkt vor dem laufenden Fall, sonst nichts', () => {
        expect(findFallStart(track([...climb, 12, 22, 31]))).toBe(60);
        expect(findFallStart(track(climb))).toBe(61);
        expect(findFallStart([])).toBe(0);
    });
});

describe('findLanding', () => {
    it('findet die Landung', () => {
        const flight = [...halo, ...canopy];
        const landing = findLanding(track([...flight, ...hold(0, 60)]));
        expect(landing).toBeGreaterThan(flight.length + 9);
        expect(landing).toBeLessThan(flight.length + 20);
    });

    it('hält Schirmfahrt ohne Sinken (Aufwind) nicht für die Landung', () => {
        expect(findLanding(track([...haho, ...canopy, ...hold(0, 30), ...canopy], 7))).toBe(-1);
    });
});
