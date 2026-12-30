import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const cap = vi.hoisted(() => ({
    isNative: true, isInitialized: true, Capacitor: { getPlatform: () => 'android' },
    Geolocation: { checkPermissions: async () => ({ location: 'granted' }) },
    BackgroundGeolocation: {}, TrackingWakeLock: {},
}));
const saveRecordedTrack = vi.hoisted(() => vi.fn());
const buffer = vi.hoisted(() => ({ data: null, resume: null }));
vi.mock('./capacitor-adapter.js', () => ({ getCapacitor: async () => cap }));
vi.mock('./trackManager.js', () => ({ saveRecordedTrack }));
vi.mock('../ui-mobile/ui.js', () => ({ showDisclosureModal: vi.fn() }));
vi.mock('@capacitor/app', () => ({ App: { addListener: async (_, cb) => { buffer.resume = cb; return { remove() { } }; } } }));
vi.mock('@capacitor/filesystem', () => ({ Filesystem: { readFile: async () => { if (!buffer.data) throw new Error('File does not exist'); return { data: buffer.data }; }, deleteFile: async () => { buffer.data = null; } }, Directory: {}, Encoding: {} }));

import { AppState } from './state.js';
import { Settings } from './settings.js';
import { Utils } from './utils.js';
import { startPositionTracking, stopPositionTracking, startRecording, stopRecording, toggleManualRecording } from './liveTrackingManager.js';

let watchers, pendingAdds, wakeLock, events;
beforeEach(() => {
    ['log', 'warn', 'error'].forEach(m => vi.spyOn(console, m).mockImplementation(() => { }));
    vi.spyOn(Utils, 'handleError').mockImplementation(() => { });
    vi.spyOn(Utils, 'handleMessage').mockImplementation(() => { });
    [watchers, pendingAdds, wakeLock, events] = [new Set(), [], [], []];
    cap.BackgroundGeolocation.addWatcher = vi.fn(() => new Promise(resolve => {
        const id = `w${cap.BackgroundGeolocation.addWatcher.mock.calls.length}`;
        pendingAdds.push(() => { watchers.add(id); resolve(id); });
    }));
    cap.BackgroundGeolocation.removeWatcher = vi.fn(async ({ id }) => { watchers.delete(id); });
    cap.TrackingWakeLock.setActive = vi.fn(async ({ active }) => { wakeLock.push(active); });
    vi.stubGlobal('window', { Capacitor: cap.Capacitor });
    vi.stubGlobal('localStorage', { getItem: () => 'true', setItem: () => { } });
    vi.stubGlobal('document', { getElementById: () => null, dispatchEvent: (e) => events.push(e.type) });
    Settings.state.userSettings = { ...Settings.defaultSettings, trackPosition: true };
    Object.assign(AppState, { watchId: null, isManualRecording: false, isAutoRecording: false, recordedTrackPoints: [], liveMarker: null, accuracyCircle: null });
    saveRecordedTrack.mockClear();
});
afterEach(async () => { await stopPositionTracking(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const addRequested = (n) => vi.waitFor(() => expect(pendingAdds).toHaveLength(n));

describe('Start und Stopp des Trackings', () => {
    it('ein Doppelstart erzeugt nur einen Watcher', async () => {
        const starts = [startPositionTracking(), startPositionTracking()];
        await addRequested(1);
        starts.push(startPositionTracking());
        pendingAdds[0]();
        await Promise.all(starts);
        expect(cap.BackgroundGeolocation.addWatcher).toHaveBeenCalledTimes(1);
        expect(AppState.watchId).toBe('w1');
        expect(events.filter(e => e === 'tracking:started')).toHaveLength(1);
        await stopPositionTracking();
        expect(watchers.size).toBe(0);
    });

    it('ein Stopp während des Starts lässt keinen Watcher zurück', async () => {
        const start = startPositionTracking();
        await addRequested(1);
        await stopPositionTracking();
        pendingAdds[0]();
        await start;
        expect(watchers.size).toBe(0);
        expect(AppState.watchId).toBeNull();
        expect(events).not.toContain('tracking:started');
    });

    it('schnelles Aus- und Einschalten endet mit genau einem laufenden Watcher', async () => {
        const first = startPositionTracking();
        await addRequested(1);
        pendingAdds[0]();
        await first;
        const stop = stopPositionTracking();
        const second = startPositionTracking();
        await addRequested(2);
        pendingAdds[1]();
        await Promise.all([stop, second]);
        expect([...watchers]).toEqual(['w2']);
        expect(AppState.watchId).toBe('w2');
    });

    it('fordert den Android-Wake-Lock nur für die Dauer des Trackings an', async () => {
        const start = startPositionTracking();
        await addRequested(1);
        expect(wakeLock).toEqual([]);
        pendingAdds[0]();
        await start;
        expect(wakeLock).toEqual([true]);
        await stopPositionTracking();
        expect(wakeLock).toEqual([true, false]);
    });
});

describe('Aufzeichnung', () => {
    const points = [{ lat: 48 }, { lat: 49 }];

    it('ein Knopfdruck während der automatischen Aufzeichnung speichert sie, statt sie zu löschen', () => {
        startRecording('auto');
        AppState.recordedTrackPoints = points;
        toggleManualRecording();
        expect(saveRecordedTrack).toHaveBeenCalledTimes(1);
        expect(AppState.recordedTrackPoints).toBe(points);
        expect([AppState.isAutoRecording, AppState.isManualRecording]).toEqual([false, false]);
    });

    it('ein erkannter Freifall lässt eine laufende manuelle Aufzeichnung unangetastet', () => {
        toggleManualRecording();
        AppState.recordedTrackPoints = points;
        expect(startRecording('auto')).toBe(false);
        expect(AppState.recordedTrackPoints).toBe(points);
        expect(AppState.isManualRecording).toBe(true);
        stopRecording();
        expect(saveRecordedTrack).toHaveBeenCalledTimes(1);
    });
});

describe('Punkte aus dem Android-Hintergrundpuffer', () => {
    it('erhalten dieselbe Höhenkorrektur, ohne Doppelte und ohne Steigflug vor der Aufzeichnung', async () => {
        const marker = { addTo() { return this; }, setLatLng() { }, setIcon() { } };
        vi.stubGlobal('L', { marker: () => marker, circle: () => marker, divIcon: () => ({}) });
        Object.assign(AppState, { map: { distance: () => 0, removeLayer() { } }, lastAltitude: 600, altitudeCorrectionPerformed: false, altitudeCorrectionOffset: 0 });
        startRecording('manual');
        await addRequested(1);
        pendingAdds[0]();
        await startPositionTracking();
        const onLocation = cap.BackgroundGeolocation.addWatcher.mock.calls[0][1];
        const gpsTime = Date.now() + 2000; // weicht von der Empfangszeit ab
        onLocation({ latitude: 48, longitude: 11, accuracy: 5, altitude: 648, time: gpsTime });
        await vi.waitFor(() => expect(AppState.recordedTrackPoints).toHaveLength(1));

        const line = (time, alt) => JSON.stringify({ lat: 48, lon: 11, alt, time });
        buffer.data = [line(gpsTime - 60000, 3048), line(gpsTime, 648), line(gpsTime + 1000, 658), line(gpsTime + 2000, null)].join('\n');
        await buffer.resume({ isActive: true });

        expect(AppState.recordedTrackPoints.map(p => p.ele)).toEqual([600, 610, null]);
    });
});
