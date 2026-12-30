/**
 * @file liveTrackingManager.js
 * @description Verwaltet das Live-Tracking der GPS-Position des Geräts,
 * die Verarbeitung der Positionsdaten und die manuelle Aufzeichnung von Tracks.
 * Nutzt Capacitor Geolocation für native Plattformen und `navigator.geolocation` als Fallback.
 */

import { UI_DEFAULTS, SMOOTHING_DEFAULTS } from './constants.js';
import { AppState } from './state.js';
import { Utils } from './utils.js';
import { getCapacitor } from './capacitor-adapter.js';
import { EXIT_LOOKBACK_S, findExit, findFallStart, findLanding } from './jumpDetector.js';
import { DateTime } from 'luxon';
import { saveRecordedTrack } from './trackManager.js';
import { showDisclosureModal } from '../ui-mobile/ui.js';
import { Settings } from './settings.js';
import { I18n } from './i18n.js';

/**
 * Kennung des laufenden bzw. gerade startenden Trackings. Jeder Start und jeder Stopp zählt sie
 * hoch; ein Start, der inzwischen gestoppt wurde, erkennt daran, dass er seinen Watcher wieder
 * entfernen muss.
 */
let trackingId = 0;
/** Promise des gerade laufenden Startvorgangs (Berechtigungen, Hinweisdialog, Watcher) oder null. */
let startPromise = null;

let gpsBufferAppStateListener = null;

/** Beginn der laufenden Aufzeichnung (ms); ältere Punkte aus dem GPS-Puffer gehören nicht in den Track. */
let recordingStartedAt = 0;

/** Letzte Punkte im scharfen Zustand; daraus wird der Exit rückwirkend bestimmt. */
let armedPoints = [];

/**
 * Startet die kontinuierliche Abfrage der GPS-Position des Geräts.
 * Verwendet das BackgroundGeolocation-Plugin für native Plattformen und navigator.geolocation als Fallback für Web.
 * Läuft das Tracking bereits oder startet es gerade, passiert nichts weiter.
 * Löst ein 'tracking:started'-Event aus, um andere Teile der Anwendung zu informieren.
 * @returns {Promise<void>} Erfüllt, sobald der Startvorgang abgeschlossen (oder abgebrochen) ist.
 */
export function startPositionTracking() {
    if (AppState.watchId !== null) return Promise.resolve();
    if (!startPromise) {
        const id = ++trackingId;
        const promise = _startTracking(() => id === trackingId).finally(() => {
            if (startPromise === promise) startPromise = null;
        });
        startPromise = promise;
    }
    return startPromise;
}

/**
 * Zeigt beim ersten Mal den Hinweis zur Standortnutzung.
 * @returns {Promise<boolean>} true, wenn der Nutzer zugestimmt hat.
 * @private
 */
function _confirmDisclosure() {
    if (localStorage.getItem('hasAcknowledgedLocationDisclosure')) return Promise.resolve(true);
    return new Promise((resolve) => showDisclosureModal({
        title: I18n.t('tracking.disclosure_title'),
        message: I18n.t('tracking.disclosure_message'),
        onConfirm: () => {
            localStorage.setItem('hasAcknowledgedLocationDisclosure', 'true');
            resolve(true);
        },
        onCancel: () => {
            const trackCheckbox = document.getElementById('trackPositionCheckbox');
            if (trackCheckbox) trackCheckbox.checked = false;
            Settings.state.userSettings.trackPosition = false;
            Settings.save();
            Utils.handleMessage(I18n.t('tracking.access_canceled'));
            resolve(false);
        }
    }));
}

/**
 * @param {function(): boolean} isCurrent - false, sobald dieser Start durch einen Stopp überholt ist.
 * @private
 */
async function _startTracking(isCurrent) {
    if (!await _confirmDisclosure() || !isCurrent()) return;
    const { Geolocation, BackgroundGeolocation, isNative } = await getCapacitor();
    if (!isCurrent()) return;

    if (isNative && Geolocation) {
        try {
            if (!await checkAndRequestPermissions()) {
                console.warn("[LiveTrackingManager] Permissions not granted, stopping tracking.");
                return;
            }
            if (!isCurrent()) return;

            // Starte Background-Tracking — läuft auch bei gesperrtem/ausgeschaltetem Display.
            // Auf Android wird ein Foreground-Service gestartet, auf iOS die Background-Location-API genutzt.
            const watchId = await BackgroundGeolocation.addWatcher(
                {
                    backgroundMessage: I18n.t('tracking.background_message'),
                    backgroundTitle: I18n.t('tracking.background_title'),
                    requestPermissions: true, // Plugin fragt iOS nach „Immer erlauben" für Background-Tracking
                    stale: false,
                    distanceFilter: 0
                },
                (location, error) => {
                    if (!isCurrent()) return;
                    if (error) {
                        console.error("[LiveTrackingManager] BackgroundGeolocation error:", error);
                        if (error.code === 'NOT_AUTHORIZED') {
                            Utils.handleError(I18n.t('tracking.error_gps_denied'));
                        } else {
                            Utils.handleError(I18n.t('tracking.error_geolocation', { message: error.code || 'Unknown' }));
                        }
                        stopPositionTracking();
                        return;
                    }
                    if (location) {
                        console.log("[LiveTrackingManager] Received position:", location);
                        // Normalisiere auf das Standard-GeolocationPosition-Format (position.coords.*)
                        debouncedPositionUpdate({
                            coords: {
                                latitude: location.latitude,
                                longitude: location.longitude,
                                accuracy: location.accuracy,
                                altitude: location.altitude,
                                altitudeAccuracy: location.altitudeAccuracy,
                                heading: location.bearing,
                                speed: location.speed
                            },
                            timestamp: location.time
                        });
                    }
                }
            );
            if (!isCurrent()) {
                // Während des Starts gestoppt: Der Watcher liefe sonst unbemerkt weiter
                await _removeWatcher(watchId);
                return;
            }
            AppState.watchId = watchId;
            _syncWakeLock();
            console.log("[LiveTrackingManager] BackgroundGeolocation watcher started:", watchId);

            // GPS-Puffer: beim Aufwachen aus dem Hintergrund fehlende Punkte nachladen.
            const { App } = await import('@capacitor/app');
            const listener = await App.addListener('appStateChange', async (state) => {
                if (state.isActive) await processGPSBuffer();
            });
            if (!isCurrent()) {
                listener.remove();
                return;
            }
            gpsBufferAppStateListener = listener;
            await processGPSBuffer(); // Eventuell noch Puffer von vorherigen Sessions

            if (isCurrent()) document.dispatchEvent(new CustomEvent('tracking:started'));
        } catch (error) {
            console.error("[LiveTrackingManager] Failed to start native tracking:", error);
            if (!isCurrent()) return;
            Utils.handleError(I18n.t('tracking.error_start_failed', { message: error.message || 'Unknown' }));
            stopPositionTracking();
        }
        return;
    }

    console.log("[LiveTrackingManager] Using navigator.geolocation for tracking (Web).");
    if (!navigator.geolocation) {
        Utils.handleError(I18n.t('tracking.error_not_supported'));
        document.dispatchEvent(new CustomEvent('tracking:stopped'));
        return;
    }
    AppState.watchId = navigator.geolocation.watchPosition(
        (position) => {
            if (!isCurrent()) return;
            console.log("[LiveTrackingManager] Web position:", position.coords);
            debouncedPositionUpdate(position);
        },
        (error) => {
            if (!isCurrent()) return;
            console.error("[LiveTrackingManager] Web Geolocation error:", error);
            Utils.handleError(I18n.t('tracking.error_geolocation', { message: error.message || 'Unknown' }));
            stopPositionTracking();
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
    );
    console.log("[LiveTrackingManager] Web Geolocation watcher started:", AppState.watchId);
    document.dispatchEvent(new CustomEvent('tracking:started'));
}

/** Entfernt einen Positions-Watcher. @private */
async function _removeWatcher(watchId) {
    const { isNative, BackgroundGeolocation } = await getCapacitor();
    if (isNative) {
        try {
            await BackgroundGeolocation.removeWatcher({ id: watchId });
            console.log("[LiveTrackingManager] Stopped BackgroundGeolocation watcher:", watchId);
        } catch (error) {
            console.error("[LiveTrackingManager] Error stopping background watcher:", error);
        }
    } else if (navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
        console.log("[LiveTrackingManager] Stopped navigator.geolocation watcher:", watchId);
    }
}

/**
 * Teilt der Android-App mit, ob Tracking läuft. Nur dann hält sie im Hintergrund die CPU wach
 * (s. MainActivity.java).
 * @private
 */
async function _syncWakeLock() {
    try {
        const { Capacitor, TrackingWakeLock } = await getCapacitor();
        if (Capacitor?.getPlatform() === 'android') await TrackingWakeLock.setActive({ active: AppState.watchId !== null });
    } catch (error) {
        console.warn('[LiveTrackingManager] Could not update wake lock:', error);
    }
}

/**
 * Beginnt eine Aufzeichnung und startet bei Bedarf das Tracking. Manuell beginnt der Track leer,
 * automatisch mit den bereits vorliegenden Punkten seit dem Exit.
 * Eine laufende Aufzeichnung bleibt unangetastet.
 * @param {'manual'|'auto'} mode
 * @returns {boolean} true, wenn eine neue Aufzeichnung begonnen hat.
 */
export function startRecording(mode) {
    if (AppState.isManualRecording || AppState.isAutoRecording) return false;
    AppState.isManualRecording = mode === 'manual';
    AppState.isAutoRecording = mode === 'auto';
    // Automatisch: ab dem Exit, der beim Erkennen schon einige Sekunden zurückliegt
    AppState.recordedTrackPoints = mode === 'auto' ? armedPoints.slice(findFallStart(armedPoints)) : [];
    recordingStartedAt = AppState.recordedTrackPoints[0]?.time.toMillis() ?? Date.now();
    armedPoints = [];
    startPositionTracking();
    document.dispatchEvent(new CustomEvent('recording:changed'));
    return true;
}

/** Verwirft die im scharfen Zustand gemerkten Punkte (beim Scharfschalten). */
export function clearArmedPoints() {
    armedPoints = [];
}

/**
 * Merkt sich Punkte im scharfen Zustand und sucht darin nach einem Exit. Funktioniert allein mit
 * GPS, also auch bei gesperrtem Display, wenn die Bewegungssensoren keine Daten liefern.
 * @param {object[]} points - Neue Punkte (einzeln live oder gesammelt aus dem Android-Puffer).
 * @private
 */
function _watchForExit(points) {
    const known = new Set(armedPoints.map(p => p.time.toMillis()));
    armedPoints.push(...points.filter(p => !known.has(p.time.toMillis())));
    armedPoints.sort((a, b) => a.time.toMillis() - b.time.toMillis());

    const exit = findExit(armedPoints);
    if (exit !== -1) {
        const track = armedPoints.slice(exit);
        document.dispatchEvent(new CustomEvent('sensor:freefall_detected'));
        if (AppState.isAutoRecording) {
            AppState.recordedTrackPoints = track;
            recordingStartedAt = track[0].time.toMillis();
        }
        armedPoints = [];
        return;
    }
    const newest = armedPoints[armedPoints.length - 1]?.time.toMillis();
    armedPoints = armedPoints.filter(p => newest - p.time.toMillis() <= EXIT_LOOKBACK_S * 1000);
}

/**
 * Beendet die laufende Aufzeichnung (manuell oder automatisch) und speichert den Track.
 */
export function stopRecording() {
    if (!AppState.isManualRecording && !AppState.isAutoRecording) return;
    AppState.isManualRecording = false;
    AppState.isAutoRecording = false;

    if (AppState.recordedTrackPoints.length > 1) {
        saveRecordedTrack();
    } else {
        AppState.recordedTrackPoints = [];
    }
    if (!Settings.state.userSettings.trackPosition) stopPositionTracking();
    document.dispatchEvent(new CustomEvent('recording:changed'));
}

/**
 * Schaltet die Aufzeichnung per Knopfdruck ein oder aus. Läuft bereits eine automatische
 * Aufzeichnung, wird sie beendet und gespeichert.
 */
export function toggleManualRecording() {
    if (AppState.isManualRecording || AppState.isAutoRecording) {
        stopRecording();
        Utils.handleMessage(I18n.t('tracking.recording_stopped'));
    } else {
        startRecording('manual');
        Utils.handleMessage(I18n.t('tracking.recording_started'));
    }
}

/**
 * Beendet die kontinuierliche Abfrage der GPS-Position.
 * Löscht den Watcher, entfernt die zugehörigen Marker und Kreise von der Karte
 * und setzt die Tracking-Variablen im AppState zurück.
 * Löst ein 'tracking:stopped'-Event aus.
 * @returns {void}
 */
export async function stopPositionTracking() {
    // Zustand sofort zurücksetzen und den Watcher erst danach entfernen: So bringt ein Start, der
    // währenddessen kommt, nichts durcheinander.
    trackingId++;
    startPromise = null;
    const watchId = AppState.watchId;
    AppState.watchId = null;
    if (gpsBufferAppStateListener) {
        gpsBufferAppStateListener.remove();
        gpsBufferAppStateListener = null;
    }

    if (AppState.liveMarker) AppState.map.removeLayer(AppState.liveMarker);
    if (AppState.accuracyCircle) AppState.map.removeLayer(AppState.accuracyCircle);

    AppState.liveMarker = null;
    AppState.accuracyCircle = null;
    AppState.lastSmoothedHeading = null;
    AppState.prevLat = null;
    AppState.prevLng = null;
    AppState.altitudeCorrectionOffset = 0;
    AppState.prevTime = null;
    AppState.prevAltitude = null;
    AppState.lastSmoothedSpeedMs = 0;
    AppState.lastSmoothedRateOfClimbMps = 0;
    AppState.lastDirection = 'N/A';
    AppState.lastDeviceAltitude = null;
    AppState.lastAltitudeAccuracy = null;
    AppState.lastAccuracy = null;
    AppState.altitudeCorrectionPerformed = false;

    document.dispatchEvent(new CustomEvent('tracking:stopped'));

    if (watchId !== null) {
        _syncWakeLock();
        await _removeWatcher(watchId);
    }
}

/**
 * Zieht die beim Bodenstart ermittelte Abweichung (Ellipsoid-/Geländehöhe) von der GPS-Höhe ab.
 * @param {number|null} altitude
 * @returns {number|null}
 * @private
 */
function _correctAltitude(altitude) {
    return altitude === null ? null : altitude - AppState.altitudeCorrectionOffset;
}

/**
 * Verarbeitet die eingehenden Positionsdaten. Diese Funktion wird gedebounced aufgerufen,
 * um die App bei hoher Frequenz von GPS-Updates nicht zu überlasten.
 * Sie berechnet Geschwindigkeit, Richtung, Sinkrate, glättet die Werte,
 * aktualisiert den Live-Marker auf der Karte, zeichnet den Track auf und löst ein
 * 'tracking:positionUpdated'-Event aus.
 * @param {GeolocationPosition} position - Das Positionsobjekt von der Geolocation-API.
 * @private
 */
const debouncedPositionUpdate = Utils.debounce(async (position) => {
    if (AppState.watchId === null) return; // Tracking wurde inzwischen beendet
    console.log("[LiveTrackingManager] Received position data:", position);
    if (!AppState.map) {
        console.warn("[LiveTrackingManager] Map not initialized, skipping position update.");
        return;
    }

    const { latitude, longitude, accuracy, altitude: deviceAltitude, altitudeAccuracy } = position.coords;

    if (!AppState.altitudeCorrectionPerformed && deviceAltitude !== null && AppState.lastAltitude !== 'N/A') {
        // Flag sofort setzen, um wiederholte Ausführung zu blockieren.
        AppState.altitudeCorrectionPerformed = true;

        const heightDifference = Math.abs(deviceAltitude - AppState.lastAltitude);

        if (heightDifference < 150) {
            AppState.altitudeCorrectionOffset = deviceAltitude - AppState.lastAltitude;
            console.log(`Bodenstart erkannt. Korrektur-Offset berechnet: ${AppState.altitudeCorrectionOffset.toFixed(2)}m`);
        } else {
            AppState.altitudeCorrectionOffset = 0;
            console.warn(`Start in der Luft erkannt (Höhendifferenz: ${heightDifference.toFixed(0)}m). Es wird keine Höhenkorrektur angewendet.`);
            Utils.handleMessage(I18n.t('tracking.airborne_start_warning'));
        }
    }

    const correctedAltitude = _correctAltitude(deviceAltitude);

    const isFirstUpdate = !AppState.liveMarker;
    const accuracyThreshold = isFirstUpdate ? 500 : UI_DEFAULTS.GEOLOCATION_ACCURACY_THRESHOLD_M;

    if (accuracy > accuracyThreshold) {
        console.log(`[LiveTrackingManager] Skipping position update. Accuracy (${accuracy}m) is lower than threshold (${accuracyThreshold}m).`);
        return;
    }
    const currentTime = Date.now();
    let speedMs = 0;
    let direction = 'N/A';
    let verticalSpeedMps = 0;

    if (AppState.prevLat !== null && AppState.prevLng !== null && AppState.prevTime !== null && AppState.prevAltitude !== null) {
        const timeDiff = (currentTime - AppState.prevTime) / 1000;
        if (timeDiff > SMOOTHING_DEFAULTS.MIN_TIME_DIFF_FOR_SPEED_CALC_S) {
            const distance = AppState.map.distance([AppState.prevLat, AppState.prevLng], [latitude, longitude]);
            speedMs = distance / timeDiff;
            direction = Utils.calculateBearing(AppState.prevLat, AppState.prevLng, latitude, longitude);

            const altitudeDiff = deviceAltitude - AppState.prevAltitude; // negativ bei Sinken
            verticalSpeedMps = altitudeDiff / timeDiff;
        }
    }

    const alphaSpeed = speedMs < SMOOTHING_DEFAULTS.SPEED_SMOOTHING_THRESHOLD ? SMOOTHING_DEFAULTS.SPEED_SMOOTHING_LOW : SMOOTHING_DEFAULTS.SPEED_SMOOTHING_HIGH;
    AppState.lastSmoothedSpeedMs = alphaSpeed * speedMs + (1 - alphaSpeed) * AppState.lastSmoothedSpeedMs;
    const alphaVario = 0.5; // Fester Glättungsfaktor für das Variometer
    AppState.lastSmoothedRateOfClimbMps = alphaVario * verticalSpeedMps + (1 - alphaVario) * (AppState.lastSmoothedRateOfClimbMps || 0);


    if (!AppState.liveMarker) {
        AppState.liveMarker = L.marker([latitude, longitude], {
            icon: createLiveMarkerIcon(direction),
            zIndexOffset: 1000,
            pmIgnore: true
        }).addTo(AppState.map);
    } else {
        AppState.liveMarker.setLatLng([latitude, longitude]);
        AppState.liveMarker.setIcon(createLiveMarkerIcon(direction));
    }

    if (accuracy) {
        updateAccuracyCircle(latitude, longitude, accuracy);
    }

    AppState.prevLat = latitude;
    AppState.prevLng = longitude;
    AppState.prevTime = currentTime;
    AppState.prevAltitude = deviceAltitude;

    const event = new CustomEvent('tracking:positionUpdated', {
        detail: {
            latitude, longitude,
            deviceAltitude: correctedAltitude,
            altitudeAccuracy, accuracy,
            speedMs: AppState.lastSmoothedSpeedMs,
            rateOfClimbMps: AppState.lastSmoothedRateOfClimbMps,
            direction: typeof direction === 'number' ? direction.toFixed(0) : 'N/A',
            directionDeg: typeof direction === 'number' ? direction : null,
            gpsHeading: typeof position.coords.heading === 'number' ? position.coords.heading : null
        },
        bubbles: true, cancelable: true
    });

    console.log('[LiveTrackingManager] Dispatching tracking:positionUpdated with data:', event.detail);

    // GPS-Zeit wie im nativen Puffer, damit processGPSBuffer() doppelte Punkte erkennt
    const trackPoint = {
        lat: latitude,
        lng: longitude,
        ele: correctedAltitude,
        time: DateTime.fromMillis(position.timestamp || currentTime, { zone: 'utc' })
    };
    if (AppState.isAutoRecording || AppState.isManualRecording) {
        console.log(`Recording point. Live Altitude (deviceAltitude): ${deviceAltitude}, DIP Altitude (lastAltitude): ${AppState.lastAltitude}`);

        AppState.recordedTrackPoints.push(trackPoint);

        document.dispatchEvent(new CustomEvent('track:point_added'));
    } else if (AppState.isArmed) {
        _watchForExit([trackPoint]);
    }

    document.dispatchEvent(event);
}, 300);

/**
 * Erstellt ein benutzerdefiniertes Leaflet-Icon für den Live-Marker.
 * @param {number|string} direction - Die Bewegungsrichtung in Grad (0-360).
 * @returns {L.DivIcon} Das konfigurierte Leaflet DivIcon.
 * @private
 */
function createLiveMarkerIcon(direction) {
    const mapBearing = AppState.map?.getBearing?.() ?? 0;
    const raw = (typeof direction === 'number' && isFinite(direction)) ? direction : 0;
    const rotation = (raw + mapBearing + 360) % 360;

    const iconHtml = `
        <div class="live-marker-wrapper" style="transform: rotate(${rotation}deg);">
            <div class="live-marker-dot"></div>
            <div class="live-marker-arrow"></div>
        </div>
    `;

    return L.divIcon({
        className: 'live-marker-container', // Container-Klasse ohne Standard-Leaflet-Stile
        html: iconHtml,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
        pmIgnore: true
    });
}

/**
 * Zeichnet oder aktualisiert den Genauigkeitskreis um den Live-Marker.
 * @param {number} lat - Breite.
 * @param {number} lng - Länge.
 * @param {number} accuracy - Genauigkeit in Metern.
 * @private
 */
function updateAccuracyCircle(lat, lng, accuracy) {
    if (AppState.accuracyCircle) {
        AppState.map.removeLayer(AppState.accuracyCircle);
    }
    AppState.accuracyCircle = L.circle([lat, lng], {
        radius: accuracy, color: 'blue', fillOpacity: 0.1, weight: 1, dashArray: '5, 5', pmIgnore: true
    }).addTo(AppState.map);
}

/**
 * Liest den nativen GPS-Puffer (gps_buffer.jsonl), der von MainActivity befüllt wird,
 * wenn JavaScript im Hintergrund eingefroren ist. Fügt fehlende Punkte chronologisch
 * in den laufenden Track ein und löscht danach die Pufferdatei.
 * @private
 */
async function processGPSBuffer() {
    try {
        const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
        const result = await Filesystem.readFile({
            path: 'gps_buffer.jsonl',
            directory: Directory.Data,
            encoding: Encoding.UTF8
        });
        if (!result.data || !result.data.trim()) return;

        const lines = result.data.trim().split('\n').filter(l => l.trim());
        const points = [];
        for (const line of lines) {
            try {
                const p = JSON.parse(line);
                if (!p.lat || !p.lon || !p.time) continue;
                points.push({
                    lat: p.lat,
                    lng: p.lon,
                    ele: _correctAltitude(p.alt ?? null),
                    time: DateTime.fromMillis(p.time, { zone: 'utc' })
                });
            } catch (_) { /* Fehlerhafte Zeile überspringen */ }
        }

        if (AppState.isAutoRecording || AppState.isManualRecording) {
            const track = AppState.recordedTrackPoints;
            // Nichts von vor der Aufzeichnung (z. B. Steigflug), nichts doppelt (±500 ms)
            const missing = points.filter(p => p.time.toMillis() >= recordingStartedAt
                && !track.some(tp => Math.abs(tp.time.toMillis() - p.time.toMillis()) < 500));
            if (missing.length > 0) {
                track.push(...missing);
                track.sort((a, b) => a.time.toMillis() - b.time.toMillis());
                console.log(`[LiveTrackingManager] GPS-Puffer: ${missing.length} Punkte nachgeladen.`);
                document.dispatchEvent(new CustomEvent('track:point_added'));
            }
        } else if (AppState.isArmed) {
            _watchForExit(points);
            if (AppState.isAutoRecording) document.dispatchEvent(new CustomEvent('track:point_added'));
        }

        // War das Handy bis nach der Landung gesperrt, endet der Track rückwirkend an der Landung
        if (AppState.isAutoRecording) {
            const landing = findLanding(AppState.recordedTrackPoints);
            if (landing !== -1) {
                AppState.recordedTrackPoints.length = landing + 1;
                document.dispatchEvent(new CustomEvent('sensor:landing_detected'));
            }
        }

        await Filesystem.deleteFile({ path: 'gps_buffer.jsonl', directory: Directory.Data });
    } catch (e) {
        // Datei existiert nicht → kein Puffer, kein Problem.
        if (e?.message && !e.message.toLowerCase().includes('not exist') && !e.message.toLowerCase().includes('no such')) {
            console.warn('[LiveTrackingManager] GPS-Puffer Fehler:', e.message);
        }
    }
}

/**
 * Prüft die GPS-Berechtigungen und fordert sie bei Bedarf an (nur für native Apps).
 * @returns {Promise<boolean>} Gibt `true` zurück, wenn die Berechtigung erteilt wurde.
 * @private
 */
async function checkAndRequestPermissions() {
    try {
        const { Geolocation, isInitialized } = await getCapacitor();

        if (!isInitialized) {
            console.error('Capacitor not fully initialized');
            return false;
        }

        // Warte einen kurzen Moment, um sicherzustellen, dass das Plugin bereit ist
        await new Promise(resolve => setTimeout(resolve, 100));

        const permissions = await Geolocation.checkPermissions();
        console.log('Initial geolocation permissions state:', permissions);

        if (permissions.location === 'denied') {
            Utils.handleError(I18n.t('tracking.error_gps_denied'));
            return false;
        }

        if (permissions.location !== 'granted') {
            try {
                const requestResult = await Geolocation.requestPermissions({
                    permissions: ['location', 'coarseLocation']
                });
                console.log('New geolocation permissions state:', requestResult);

                if (requestResult.location !== 'granted') {
                    Utils.handleError(I18n.t('tracking.error_gps_denied'));
                    return false;
                }
            } catch (error) {
                console.error('[LiveTrackingManager] Permission request error:', error);
                Utils.handleError(I18n.t('tracking.error_permission_denied'));
                return false;
            }
        }

        return true;
    } catch (error) {
        console.error('Error in checkAndRequestPermissions:', error);
        Utils.handleError(I18n.t('tracking.error_location_denied', { message: error.message || 'Unknown' }));
        return false;
    }
}