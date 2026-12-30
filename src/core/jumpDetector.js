/**
 * @file jumpDetector.js
 * @description Erkennt Exit und Landung allein aus GPS-Punkten. Ergänzt die Erkennung über die
 * Bewegungssensoren (sensorManager.js), die bei gesperrtem Display keine Daten liefern.
 *
 * Der Exit darf erst Sekunden später feststehen: Der Aufrufer hält die letzten Punkte vor und
 * beginnt den Track rückwirkend am gefundenen Punkt. Die Grenzwerte sind an echten HALO- und
 * HAHO-Tracks festgelegt.
 *
 * Punkte: { time: Luxon-DateTime, lat, lng, ele: number|null }, zeitlich sortiert.
 */

const DROP_WINDOW_S = 15;        // In dieser Zeit nach dem Exit ...
const MIN_DROP_M = 150;          // ... müssen mindestens so viele Meter verloren gehen (HAHO: ab ca. 250 m)
const ONSET_RATE = 10;           // (m/s) Sinkrate, ab der ein möglicher Exit geprüft wird
const LEVEL_RATE = 4;            // (m/s) darunter gilt der Flug vor dem Exit als noch nicht im Fall
const MAX_PLAUSIBLE_RATE = 120;  // (m/s) darüber: Messfehler
const PEAK_SPAN_S = 3;           // Zeitspanne, über die die Spitzensinkrate gemittelt wird
const FREEFALL_RATE = 35;        // (m/s) erreicht kein Absetzflugzeug: Freifall steht sofort fest
const SHORT_FALL_RATE = 18;      // (m/s) kurzer Fall (HAHO): zusätzlich muss Schirmfahrt folgen
const CANOPY_WITHIN_S = 30;      // Schirmfahrt muss so bald nach dem Exit beginnen ...
const CANOPY_SPAN_S = 10;        // ... und so lange anhalten
const CANOPY_RATE_MIN = 1.5;     // (m/s)
const CANOPY_RATE_MAX = 9.5;     // (m/s)

const LANDING_RATE = 0.5;        // (m/s) wie in sensorManager.js
const LANDING_DURATION_S = 10;   // wie in sensorManager.js
export const LANDING_MAX_SPEED = 2;     // (m/s) schließt ruhige Schirmfahrt ohne Sinken aus (kommt bei HAHO vor)

/** So viel Vorlauf (s) muss der Aufrufer vorhalten, damit ein Exit sicher gefunden wird. */
export const EXIT_LOOKBACK_S = 120;

/** Zeit (s) und geglättete Höhe (Median über drei Punkte, gegen Ausreißer) der Punkte mit Höhe. */
function _profile(points) {
    const valid = [];
    points.forEach((p, index) => {
        if (Number.isFinite(p.ele)) valid.push({ index, t: p.time.toMillis() / 1000, h: p.ele });
    });
    return valid.map((p, i) => {
        if (i === 0 || i === valid.length - 1) return p;
        const [, median] = [valid[i - 1].h, p.h, valid[i + 1].h].sort((a, b) => a - b);
        return { ...p, h: median };
    });
}

/** Mittlere Sinkrate (m/s) zwischen zwei Punkten. */
const _sinkRate = (a, b) => (a.h - b.h) / (b.t - a.t);

/** Mittlere Geschwindigkeit über Grund (m/s) zwischen zwei Punkten { lat, lng } im Abstand von `seconds`. */
export function groundSpeed(a, b, seconds) {
    const dLat = (b.lat - a.lat) * 111195;
    const dLng = (b.lng - a.lng) * 111195 * Math.cos(a.lat * Math.PI / 180);
    return Math.hypot(dLat, dLng) / seconds;
}

/** Erster Punkt ab `from`, der mindestens `span` Sekunden nach `from` liegt, sonst -1. */
function _after(profile, from, span) {
    for (let j = from + 1; j < profile.length; j++) {
        if (profile[j].t - profile[from].t >= span) return j;
    }
    return -1;
}

/** Geht vom Punkt i zurück zum letzten Punkt vor dem Fall. */
function _levelBefore(profile, i) {
    while (i > 0 && _sinkRate(profile[i - 1], profile[i]) > LEVEL_RATE) i--;
    return i;
}

function _isExit(profile, start) {
    const t0 = profile[start].t;
    let fallingSteps = 0;
    let peak = 0;
    let drop = 0;
    for (let j = start + 1; j < profile.length && profile[j].t - t0 <= DROP_WINDOW_S; j++) {
        const rate = _sinkRate(profile[j - 1], profile[j]);
        if (Math.abs(rate) > MAX_PLAUSIBLE_RATE) return false;
        if (rate >= ONSET_RATE) fallingSteps++;
        drop = Math.max(drop, profile[start].h - profile[j].h);
        const end = _after(profile, j - 1, PEAK_SPAN_S);
        if (end !== -1) peak = Math.max(peak, _sinkRate(profile[j - 1], profile[end]));
    }
    if (drop < MIN_DROP_M || fallingSteps < 2) return false;
    if (peak >= FREEFALL_RATE) return true;
    if (peak < SHORT_FALL_RATE) return false;

    // Kurzer Fall: Ein Flugzeug im steilen Sinkflug ginge nicht so bald in Schirmfahrt über
    for (let j = start + 1; j < profile.length && profile[j].t - t0 <= CANOPY_WITHIN_S; j++) {
        const end = _after(profile, j, CANOPY_SPAN_S);
        if (end === -1) return false;
        const rate = _sinkRate(profile[j], profile[end]);
        if (rate >= CANOPY_RATE_MIN && rate <= CANOPY_RATE_MAX) return true;
    }
    return false;
}

/**
 * Sucht den Exit.
 * @returns {number} Index des letzten Punkts vor dem Fall oder -1, solange keiner feststeht.
 */
export function findExit(points) {
    const profile = _profile(points);
    for (let i = 1; i < profile.length; i++) {
        if (_sinkRate(profile[i - 1], profile[i]) < ONSET_RATE) continue;
        const start = _levelBefore(profile, i);
        if (_isExit(profile, start)) return profile[start].index;
    }
    return -1;
}

/**
 * Sucht den Beginn des gerade laufenden Falls, wenn der Exit bereits anders erkannt wurde.
 * @returns {number} Index des letzten Punkts vor dem Fall; ohne laufenden Fall die Länge der Liste.
 */
export function findFallStart(points) {
    const profile = _profile(points);
    const last = profile.length - 1;
    const start = _levelBefore(profile, last);
    return last < 1 || start === last ? points.length : profile[start].index;
}

/**
 * Sucht die Landung in einem Track, der am Exit beginnt.
 * @returns {number} Index des Punkts, an dem die Landung feststeht, oder -1.
 */
export function findLanding(points) {
    const profile = _profile(points);
    let smoothed = null;
    let calmSince = null;
    for (let i = 1; i < profile.length; i++) {
        const rate = _sinkRate(profile[i - 1], profile[i]);
        smoothed = smoothed === null ? rate : 0.5 * rate + 0.5 * smoothed;
        if (i < 10 || Math.abs(smoothed) >= LANDING_RATE) {
            calmSince = null;
        } else {
            calmSince ??= profile[i];
            if (profile[i].t - calmSince.t < LANDING_DURATION_S) continue;
            const seconds = profile[i].t - calmSince.t;
            if (groundSpeed(points[calmSince.index], points[profile[i].index], seconds) < LANDING_MAX_SPEED) return profile[i].index;
            calmSince = null;
        }
    }
    return -1;
}
