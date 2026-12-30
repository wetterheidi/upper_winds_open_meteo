/**
 * @file trackManager.js
 * @description Verwaltet das Laden, Verarbeiten, Anzeigen, Speichern und Exportieren
 * von GPS-Tracks aus verschiedenen Dateiformaten (GPX, KML, CSV).
 */

import { AppState } from './state.js';
import { Utils } from "./utils.js";
import { DateTime } from 'luxon';
import * as JumpPlanner from './jumpPlanner.js';
import { interpolateWeatherData } from './weatherManager.js';
import { getCapacitor } from './capacitor-adapter.js';
import { Settings } from './settings.js';
import { I18n } from './i18n.js';
import { getHeightSettingMeters } from './heightUnits.js';
import { TRACK_REFERENCE_DEFAULTS } from './constants.js';

// ===================================================================
// 1. Öffentliche Lade- & Speicherfunktionen
// ===================================================================

/**
 * Lädt und verarbeitet eine KML-Datei. Stellt einzelne Tracks oder mehrere Polygone dar
 * und übernimmt dabei die in der KML definierten Stil-Informationen.
 * @param {File} file - Das vom Benutzer ausgewählte KML-Datei-Objekt.
 * @returns {Promise<object|null>} Ein Promise, das zu einem Erfolgsstatus auflöst.
 */
export async function loadKmlTrack(file) {
    if (!AppState.map) {
        Utils.handleError(I18n.t('tracks.error_map_init'));
        return null;
    }
    AppState.isLoadingGpx = true;

    try {
        const kmlData = await readFileContent(file);
        const parser = new DOMParser();
        const xml = parser.parseFromString(kmlData, 'text/xml');
        const geojson = toGeoJSON.kml(xml);

        if (AppState.gpxLayer && AppState.map.hasLayer(AppState.gpxLayer)) {
            AppState.map.removeLayer(AppState.gpxLayer);
        }

        const kmlLayer = L.geoJSON(geojson, {
            style: function (feature) {
                const styles = getComputedStyle(document.body);
                // .trim() ist wichtig, da getPropertyValue manchmal Leerzeichen zurückgibt
                const dangerColor = styles.getPropertyValue('--color-danger').trim() || '#ff0000';
                const style = {};
                if (feature.properties.stroke) style.color = feature.properties.stroke;
                if (feature.properties['stroke-width']) style.weight = feature.properties['stroke-width'];
                if (feature.properties['stroke-opacity']) style.opacity = feature.properties['stroke-opacity'];
                if (feature.properties.fill) style.fillColor = feature.properties.fill;
                if (feature.properties['fill-opacity']) style.fillOpacity = feature.properties['fill-opacity'];
                if (!style.color && !style.fillColor) {
                    if (feature.properties.styleUrl === '#StyleDANGER') {
                        style.color = dangerColor;
                        style.weight = 1.5;
                        style.opacity = 1.0;
                        style.fillColor = dangerColor;
                        style.fillOpacity = 0.2;
                    }
                }
                return style;
            },
            onEachFeature: function (feature, layer) {
                if (feature.properties && feature.properties.name) {
                    layer.bindTooltip(feature.properties.name);
                }
            }
        });

        if (kmlLayer.getLayers().length === 0) {
            throw new Error(I18n.t('tracks.error_kml_no_geometry'));
        }

        AppState.gpxLayer = kmlLayer;
        AppState.gpxLayer.addTo(AppState.map);
        AppState.map.fitBounds(kmlLayer.getBounds());

        return { success: true, finalPointData: null };

    } catch (error) {
        console.error('[trackManager] Error in loadKmlTrack:', error);
        Utils.handleError(I18n.t('tracks.error_kml_parse').replace('{message}', error.message));
        return null;
    } finally {
        AppState.isLoadingGpx = false;
    }
}

/**
 * Lädt und verarbeitet eine GPX-Datei.
 * @param {File} file - Das vom Benutzer ausgewählte GPX-Datei-Objekt.
 * @returns {Promise<object|null>} Ein Promise, das zu den Metadaten des Tracks auflöst.
 */
export async function loadGpxTrack(file) {
    if (!AppState.map) { Utils.handleError(I18n.t('tracks.error_map_init')); return null; }
    AppState.isLoadingGpx = true;

    try {
        const gpxData = await readFileContent(file);

        const parser = new DOMParser();
        const xml = parser.parseFromString(gpxData, 'text/xml');

        const waypoints = xml.getElementsByTagName('wpt');
        let dipWaypoint = null;
        let landingWaypoint = null;
        const symbolWaypoints = [];
        for (let i = 0; i < waypoints.length; i++) {
            const sym = waypoints[i].getElementsByTagName('sym')[0]?.textContent?.trim().toUpperCase();
            if (sym) {
                const lat = parseFloat(waypoints[i].getAttribute('lat'));
                const lng = parseFloat(waypoints[i].getAttribute('lon'));
                const ele = parseFloat(waypoints[i].getElementsByTagName('ele')[0]?.textContent);
                if (!isNaN(lat) && !isNaN(lng)) symbolWaypoints.push({ sym, lat, lng, ele: isNaN(ele) ? null : ele });
            }
            const name = waypoints[i].getElementsByTagName('name')[0]?.textContent?.trim().toUpperCase();
            if (name !== 'DIP' && name !== 'LANDING') continue;
            const lat = parseFloat(waypoints[i].getAttribute('lat'));
            const lng = parseFloat(waypoints[i].getAttribute('lon'));
            if (isNaN(lat) || isNaN(lng)) continue;
            const ele = parseFloat(waypoints[i].getElementsByTagName('ele')[0]?.textContent);
            const waypoint = { lat, lng, ele: isNaN(ele) ? null : ele };
            if (name === 'DIP' && !dipWaypoint) {
                dipWaypoint = waypoint;
                console.log(`[trackManager] DIP waypoint found in GPX file at: ${lat}, ${lng}`);
            } else if (name === 'LANDING' && !landingWaypoint) {
                landingWaypoint = waypoint;
                console.log(`[trackManager] LANDING waypoint found in GPX file at: ${lat}, ${lng}`);
            }
        }

        const trackpoints = xml.getElementsByTagName('trkpt');
        const points = [];
        for (let i = 0; i < trackpoints.length; i++) {
            const lat = parseFloat(trackpoints[i].getAttribute('lat'));
            const lng = parseFloat(trackpoints[i].getAttribute('lon'));
            if (isNaN(lat) || isNaN(lng)) continue;
            const ele = trackpoints[i].getElementsByTagName('ele')[0]?.textContent;
            const time = trackpoints[i].getElementsByTagName('time')[0]?.textContent;
            let normalizedTime = null;
            if (time) {
                if (time.includes('.')) {
                    normalizedTime = time.split('.')[0] + 'Z';
                } else {
                    normalizedTime = time;
                }
            }
            points.push({
                lat,
                lng,
                ele: ele ? parseFloat(ele) : null,
                time: normalizedTime ? DateTime.fromISO(normalizedTime, { zone: 'utc' }) : null
            });
        }
        if (points.length < 2) throw new Error(I18n.t('tracks.error_gpx_points'));

        const jumpPlan = parseJumpPlanWaypoints(symbolWaypoints);
        if (jumpPlan) {
            console.log('[trackManager] Planned jump (HEIDIS) detected:', jumpPlan);
            jumpPlan.loadWeather = await askLoadWeatherForJumpPlan();
            // Der Landeplatz der Planung liefert die Bodenhöhe auch ohne Internet.
            landingWaypoint ??= jumpPlan.landing;
        }

        const trackMetaData = await renderTrack(points, file.name, dipWaypoint, landingWaypoint, jumpPlan);
        return trackMetaData;

    } catch (error) {
        console.error('[trackManager] Error in loadGpxTrack:', error);
        Utils.handleError(I18n.t('tracks.error_gpx_parse').replace('{message}', error.message));
        return null;
    } finally {
        AppState.isLoadingGpx = false;
    }
}

/**
 * Lädt und verarbeitet eine CSV-Datei (FlySight-Format, UTC).
 * @param {File} file - Das vom Benutzer ausgewählte CSV-Datei-Objekt.
 * @returns {Promise<object|null>} Ein Promise, das zu den Metadaten des Tracks auflöst.
 */
export async function loadCsvTrackUTC(file) {
    if (!AppState.map) { Utils.handleError(I18n.t('tracks.error_map_init')); return null; }
    AppState.isLoadingGpx = true;

    try {
        const csvData = await readFileContent(file);

        return new Promise(async (resolve, reject) => {
            const points = [];
            Papa.parse(csvData, {
                skipEmptyLines: true,
                step: function (row) {
                    const data = row.data;
                    if (data[0] && data[0].toUpperCase() === '$GNSS' && data.length >= 5) {
                        let timeStr = data[1];
                        const lat = parseFloat(data[2]);
                        const lng = parseFloat(data[3]);
                        const ele = parseFloat(data[4]);
                        if (isNaN(lat) || isNaN(lng) || isNaN(ele)) return;
                        let normalizedTimeStr = null;
                        if (timeStr) {
                            if (timeStr.includes('.')) {
                                normalizedTimeStr = timeStr.split('.')[0] + 'Z';
                            } else {
                                normalizedTimeStr = timeStr;
                            }
                        }
                        let time = null;
                        try {
                            time = DateTime.fromISO(normalizedTimeStr, { setZone: true }).toUTC();
                            if (!time.isValid) time = null;
                        } catch (parseError) {
                            time = null;
                        }
                        points.push({ lat, lng, ele, time });
                    }
                },
                complete: async function () {
                    if (points.length < 2) {
                        reject(new Error(I18n.t('tracks.error_csv_points')));
                        return;
                    }
                    const trackMetaData = await renderTrack(points, file.name, null);
                    resolve(trackMetaData);
                },
                error: function (error) {
                    reject(new Error('Error parsing CSV: ' + error.message));
                }
            });
        });
    } catch (error) {
        console.error('[trackManager] Error in loadCsvTrackUTC:', error);
        Utils.handleError(I18n.t('tracks.error_csv_parse').replace('{message}', error.message));
        return null;
    } finally {
        AppState.isLoadingGpx = false;
    }
}

/** localStorage-Schlüssel für aufgezeichnete Tracks, die noch nicht als Datei geschrieben sind. */
const PENDING_TRACKS_KEY = 'pendingRecordedTracks';

/** @returns {{fileName: string, gpxContent: string}[]} */
function _readPendingTracks() {
    try {
        const pending = JSON.parse(localStorage.getItem(PENDING_TRACKS_KEY));
        return Array.isArray(pending) ? pending : [];
    } catch {
        return [];
    }
}

/**
 * Legt einen Track in der Zwischenablage ab (ersetzt einen gleichnamigen) bzw. entfernt ihn.
 * @param {string} fileName
 * @param {string|null} gpxContent - Inhalt oder null zum Entfernen.
 * @returns {boolean} false, wenn der Speicher nicht verfügbar oder voll ist.
 */
function _setPendingTrack(fileName, gpxContent) {
    try {
        const pending = _readPendingTracks().filter(track => track.fileName !== fileName);
        if (gpxContent !== null) pending.push({ fileName, gpxContent });
        if (pending.length > 0) localStorage.setItem(PENDING_TRACKS_KEY, JSON.stringify(pending));
        else localStorage.removeItem(PENDING_TRACKS_KEY);
        return true;
    } catch (error) {
        console.error('[trackManager] Pending track could not be stored:', error);
        return false;
    }
}

function _writeTrackFile({ Filesystem, Directory }, fileName, gpxContent) {
    return Filesystem.writeFile({
        path: `DZMaster/${fileName}`,
        data: gpxContent,
        directory: Directory.Documents,
        encoding: 'utf8',
        recursive: true
    });
}

/**
 * Schreibt Tracks nach, deren Speichern beim letzten Mal scheiterte oder durch das Ende der App
 * unterbrochen wurde. Beim App-Start aufrufen.
 * @returns {Promise<number>} Anzahl der nachgespeicherten Tracks.
 */
export async function retryPendingTracks() {
    const pending = _readPendingTracks();
    if (pending.length === 0) return 0;
    const capacitor = await getCapacitor();
    if (!capacitor.isNative || !capacitor.Filesystem) return 0;

    let saved = 0;
    for (const { fileName, gpxContent } of pending) {
        try {
            await _writeTrackFile(capacitor, fileName, gpxContent);
            _setPendingTrack(fileName, null);
            saved++;
        } catch (error) {
            console.error(`[trackManager] Pending track ${fileName} still cannot be saved:`, error);
        }
    }
    if (saved > 0) Utils.handleMessage(I18n.t('tracks.status_pending_saved', { count: saved }));
    if (saved < pending.length) Utils.handleError(I18n.t('tracks.error_save_retry'));
    return saved;
}

/**
 * Baut die GPX-Datei einer Aufzeichnung.
 * @param {object[]} points - Gültige Trackpunkte (lat, lng, time, ggf. ele).
 * @param {number|null} landingElevation - Geländehöhe am Landepunkt oder null (dann GPS-Höhe).
 * @private
 */
function _buildRecordedTrackGpx(points, landingElevation) {
    let dipWaypoint = '';
    if (AppState.lastLat !== null && AppState.lastLng !== null) {
        const dipElevation = Number.isFinite(AppState.lastAltitude) ? AppState.lastAltitude.toFixed(2) : '0';
        dipWaypoint = `  <wpt lat="${AppState.lastLat}" lon="${AppState.lastLng}">\n    <name>DIP</name>\n    <ele>${dipElevation}</ele>\n    <sym>Flag, Blue</sym>\n  </wpt>\n`;
    }

    // Tatsächlicher Landepunkt mit Geländehöhe, damit beim Laden gegen den DIP geprüft werden kann.
    let landingWaypoint = '';
    const lastPoint = points[points.length - 1];
    const landingEle = landingElevation ?? lastPoint.ele;
    if (Number.isFinite(landingEle)) {
        landingWaypoint = `  <wpt lat="${lastPoint.lat}" lon="${lastPoint.lng}">\n    <name>LANDING</name>\n    <ele>${landingEle.toFixed(2)}</ele>\n    <sym>Flag, Red</sym>\n  </wpt>\n`;
    }

    const trackpoints = points.map(p => {
        const ele = Number.isFinite(p.ele) ? p.ele.toFixed(2) : '0';
        return `<trkpt lat="${p.lat}" lon="${p.lng}"><ele>${ele}</ele><time>${p.time.toISO()}</time></trkpt>`;
    });

    return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="DZMaster" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>Skydive Track - ${new Date().toLocaleString()}</name></metadata>
${dipWaypoint}${landingWaypoint}<trk><name>Recorded Skydive</name><trkseg>
${trackpoints.join('\n')}
</trkseg></trk></gpx>`;
}

/**
 * Speichert die aktuell aufgezeichneten Trackpunkte als GPX-Datei.
 * In der App wird der Track zuerst zwischengespeichert, damit er weder durch einen Schreibfehler
 * noch durch das Beenden der App verloren geht (s. retryPendingTracks).
 * @returns {Promise<boolean>} true, wenn die Datei geschrieben wurde.
 */
export async function saveRecordedTrack() {
    // Snapshot, damit eine während des Speicherns neu gestartete Aufzeichnung nicht verloren geht.
    const recordedPoints = AppState.recordedTrackPoints;
    if (!recordedPoints || recordedPoints.length < 2) {
        Utils.handleError(I18n.t('tracks.error_no_data_save'));
        return false;
    }
    console.log(`--- Starte saveRecordedTrack mit ${recordedPoints.length} Punkten ---`);

    const points = recordedPoints.filter(p => p && typeof p.lat === 'number' && typeof p.lng === 'number' && p.time);
    const fileName = `Skydive_Track_${DateTime.utc().toFormat('yyyy-MM-dd_HHmm')}.gpx`;
    let written = false;
    let pending = false;

    try {
        if (points.length < 2) {
            Utils.handleError(I18n.t('tracks.error_insufficient_points'));
            return false;
        }

        const capacitor = await getCapacitor();
        if (capacitor.isNative) pending = _setPendingTrack(fileName, _buildRecordedTrackGpx(points, null));

        const lastPoint = points[points.length - 1];
        const terrainElevation = await Utils.getAltitude(lastPoint.lat, lastPoint.lng).catch(() => null);
        const gpxContent = _buildRecordedTrackGpx(points, Number.isFinite(terrainElevation) ? terrainElevation : null);

        if (capacitor.isNative) {
            if (!capacitor.Filesystem) throw new Error(I18n.t('tracks.error_filesystem_missing'));
            await _writeTrackFile(capacitor, fileName, gpxContent);
            _setPendingTrack(fileName, null);
            Utils.handleMessage(I18n.t('tracks.status_saved_docs'));
        } else {
            const blob = new Blob([gpxContent], { type: "application/gpx+xml;charset=utf-8" });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        }
        written = true;
    } catch (error) {
        console.error("Error in saveRecordedTrack:", error);
        Utils.handleError(I18n.t(pending ? 'tracks.error_save_retry' : 'tracks.error_save_failed'));
    } finally {
        // Nur verwerfen, was als Datei oder Zwischenspeicherung existiert (oder unbrauchbar ist).
        if ((written || pending || points.length < 2) && AppState.recordedTrackPoints === recordedPoints) {
            AppState.recordedTrackPoints = [];
        }
    }
    return written;
}

// ===================================================================
// 2. Öffentliche Exportfunktionen
// ===================================================================

/**
 * Erstellt eine GPX-Datei für den Jump Run Track und löst den Download aus.
 * @param {number} sliderIndex - Der Index des Zeitschiebereglers.
 * @param {number} interpStep - Der Interpolationsschritt.
 * @param {string} heightUnit - Die aktuell ausgewählte Höheneinheit.
 */
export async function exportToGpx(sliderIndex, interpStep, heightUnit) {
    console.log("--- GPX EXPORT DEBUG START ---");
    if (!Settings.getValue('showJumpRunTrack', false)) {
        Utils.handleError(I18n.t('tracks.error_activate_jrt'));
        return;
    }

    if (!AppState.weatherData || AppState.lastLat == null || AppState.lastLng == null || AppState.lastAltitude === 'N/A') {
        Utils.handleError(I18n.t('tracks.error_no_weather_dip'));
        return;
    }

    const dipLat = AppState.lastLat;
    const dipLng = AppState.lastLng;
    const dipElevation = Math.round(AppState.lastAltitude);
    const harpAnchor = AppState.harpMarker ? AppState.harpMarker.getLatLng() : null;
    let harpElevation = null;

    if (harpAnchor) {
        harpElevation = await Utils.getAltitude(harpAnchor.lat, harpAnchor.lng);
        harpElevation = harpElevation !== 'N/A' ? Math.round(harpElevation) : null;
    }

    const interpolatedData = interpolateWeatherData(
        AppState.weatherData, sliderIndex, interpStep, dipElevation, heightUnit
    );

    if (!interpolatedData || interpolatedData.length === 0) {
        Utils.handleError(I18n.t('tracks.error_no_weather_data'));
        return;
    }

    const trackData = JumpPlanner.jumpRunTrack(interpolatedData, harpAnchor);

    if (!trackData || !trackData.latlngs || !trackData.approachLatLngs) {
        Utils.handleError(I18n.t('tracks.error_jrt_calc_failed'));
        return;
    }

    const [approachStartLat, approachStartLng] = trackData.approachLatLngs[1];
    const [jumpRunStartLat, jumpRunStartLng] = trackData.latlngs[0];
    const [jumpRunEndLat, jumpRunEndLng] = trackData.latlngs[1];

    const exitAltitudeAGL = Math.round(getHeightSettingMeters('exitAltitude', 3000));
    const exitAltitudeMSL = dipElevation + exitAltitudeAGL;

    let gpxContent = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<gpx version="1.1" creator="DZMaster" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>Jump Run - ${new Date().toLocaleString()}</name>
    <desc>Generated by DZMaster. Jump Run Direction: ${trackData.direction}°</desc>
  </metadata>
`;

    gpxContent += `  <wpt lat="${dipLat}" lon="${dipLng}">\n    <name>DIP</name>\n    <ele>${dipElevation}</ele>\n    <sym>Flag, Blue</sym>\n  </wpt>\n`;
    if (harpAnchor && harpElevation !== null) {
        gpxContent += `  <wpt lat="${harpAnchor.lat}" lon="${harpAnchor.lng}">\n    <name>HARP</name>\n    <ele>${harpElevation}</ele>\n    <sym>Flag, Green</sym>\n  </wpt>\n`;
    }
    gpxContent += `  <wpt lat="${approachStartLat}" lon="${approachStartLng}">\n    <name>x-2, ${trackData.direction}°</name>\n    <ele>${exitAltitudeMSL}</ele>\n    <sym>Airplane</sym>\n  </wpt>\n`;
    gpxContent += `  <wpt lat="${jumpRunStartLat}" lon="${jumpRunStartLng}">\n    <name>First Out ${exitAltitudeAGL} m AGL</name>\n    <ele>${exitAltitudeMSL}</ele>\n    <sym>Airplane</sym>\n  </wpt>\n`;
    gpxContent += `  <wpt lat="${jumpRunEndLat}" lon="${jumpRunEndLng}">\n    <name>Last Out</name>\n    <ele>${exitAltitudeMSL}</ele>\n    <sym>Airplane</sym>\n  </wpt>\n`;

    gpxContent += `  <trk>\n    <name>Jump Run and Approach</name>\n    <trkseg>\n`;
    gpxContent += `      <trkpt lat="${approachStartLat}" lon="${approachStartLng}"><ele>${exitAltitudeMSL}</ele></trkpt>\n`;
    gpxContent += `      <trkpt lat="${jumpRunStartLat}" lon="${jumpRunStartLng}"><ele>${exitAltitudeMSL}</ele></trkpt>\n`;
    gpxContent += `      <trkpt lat="${jumpRunEndLat}" lon="${jumpRunEndLng}"><ele>${exitAltitudeMSL}</ele></trkpt>\n`;
    gpxContent += `    </trkseg>\n  </trk>\n</gpx>`;

    const time = Utils.formatTime(AppState.weatherData.time[sliderIndex]).replace(/ /g, '_').replace(/:/g, '');
    const filename = `${time}_JumpRun_Track.gpx`;

    try {
        const { Filesystem, Directory, isNative } = await getCapacitor();
        if (isNative && Filesystem) {
            await Filesystem.writeFile({
                path: `DZMaster/${filename}`,
                data: gpxContent,
                directory: Directory.Documents,
                encoding: 'utf8',
                recursive: true
            });
            Utils.handleMessage(I18n.t('tracks.status_gpx_saved'));
        } else {
            const blob = new Blob([gpxContent], { type: "application/gpx+xml;charset=utf-8" });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
        }
    } catch (error) {
        console.error("Error saving GPX file:", error);
        Utils.handleError(I18n.t('tracks.error_gpx_save_failed'));
    }
}

/**
 * Erstellt eine GPX-Datei für das Landemuster und löst den Download aus.
 */
export async function exportLandingPatternToGpx() {
    console.log("--- GPX Landing Pattern Export gestartet ---");

    const sliderIndex = parseInt(document.getElementById('timeSlider')?.value) || 0;
    const interpStep = Settings.getValue('interpStep', 'select', 200);
    const heightUnit = Settings.getValue('heightUnit', 'm');

    if (!Settings.getValue('showLandingPattern', false)) {
        Utils.handleError(I18n.t('tracks.error_pattern_activation'));
        return;
    }

    if (!AppState.weatherData || AppState.lastLat == null || AppState.lastLng == null || AppState.lastAltitude === 'N/A') {
        Utils.handleError(I18n.t('tracks.error_activate_pattern'));
        return;
    }
    console.log("Schritt 1: Vorbedingungen erfüllt. Wetterdaten und Position vorhanden.");

    const interpolatedData = interpolateWeatherData(
        AppState.weatherData, sliderIndex, interpStep, Math.round(AppState.lastAltitude), heightUnit
    );

    if (!interpolatedData || interpolatedData.length === 0) {
        Utils.handleError(I18n.t('tracks.error_interpolation_failed'));
        return;
    }
    console.log("Schritt 2: Wetterdaten erfolgreich interpoliert.");

    const patternDataForExport = JumpPlanner.calculateLandingPatternCoords(AppState.lastLat, AppState.lastLng, interpolatedData);

    console.log("Schritt 3: Ergebnis von calculateLandingPatternCoords:", patternDataForExport);
    if (!patternDataForExport) {
        Utils.handleError(I18n.t('tracks.error_pattern_coords_failed'));
        return;
    }
    console.log("Schritt 3: Koordinaten des Landemusters erfolgreich berechnet.");

    const { downwindStart, baseStart, finalStart, landingPoint } = patternDataForExport;

    const baseHeight = Math.round(AppState.lastAltitude);

    const legHeightDownwind = Math.round(getHeightSettingMeters('legHeightDownwind', 300));
    const legHeightBase = Math.round(getHeightSettingMeters('legHeightBase', 200));
    const legHeightFinal = Math.round(getHeightSettingMeters('legHeightFinal', 100));

    const eleDownwind = baseHeight + legHeightDownwind;
    const eleBase = baseHeight + legHeightBase;
    const eleFinal = baseHeight + legHeightFinal;

    let gpxContent = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<gpx version="1.1" creator="DZMaster" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>Landing Pattern - ${new Date().toLocaleString()}</name>
    <desc>Generated by DZMaster Application.</desc>
  </metadata>
`;

    gpxContent += `  <wpt lat="${downwindStart[0]}" lon="${downwindStart[1]}"><name>${Settings.state.userSettings.patternShape === 'Z' ? 'Upwind' : 'Downwind'} ${legHeightDownwind} m AGL</name><ele>${eleDownwind}</ele></wpt>\n`;
    gpxContent += `  <wpt lat="${baseStart[0]}" lon="${baseStart[1]}"><name>Base ${legHeightBase} m AGL</name><ele>${eleBase}</ele></wpt>\n`;
    gpxContent += `  <wpt lat="${finalStart[0]}" lon="${finalStart[1]}"><name>Final ${legHeightFinal} m AGL</name><ele>${eleFinal}</ele></wpt>\n`;
    gpxContent += `  <wpt lat="${landingPoint[0]}" lon="${landingPoint[1]}"><name>DIP</name><ele>${baseHeight}</ele></wpt>\n`;

    gpxContent += `  <trk>
    <name>Landing Pattern</name>
    <trkseg>
      <trkpt lat="${downwindStart[0]}" lon="${downwindStart[1]}"><ele>${eleDownwind}</ele></trkpt>
      <trkpt lat="${baseStart[0]}" lon="${baseStart[1]}"><ele>${eleBase}</ele></trkpt>
      <trkpt lat="${finalStart[0]}" lon="${finalStart[1]}"><ele>${eleFinal}</ele></trkpt>
      <trkpt lat="${landingPoint[0]}" lon="${landingPoint[1]}"><ele>${baseHeight}</ele></trkpt>
    </trkseg>
  </trk>
</gpx>`;

    console.log("Schritt 4: GPX-String wurde erfolgreich erstellt.");
    console.log(gpxContent); // Gibt den GPX-Inhalt in die Konsole aus

    const time = Utils.formatTime(AppState.weatherData.time[sliderIndex]).replace(/ /g, '_').replace(/:/g, '');
    const filename = `${time}_Landing_Pattern.gpx`;

    try {
        const { Filesystem, Directory, isNative } = await getCapacitor();
        if (isNative && Filesystem) {
            await Filesystem.writeFile({
                path: `DZMaster/${filename}`,
                data: gpxContent,
                directory: Directory.Documents,
                encoding: 'utf8',
                recursive: true
            });
            Utils.handleMessage(I18n.t('tracks.status_pattern_gpx_saved'));
        } else {
            const blob = new Blob([gpxContent], { type: "application/gpx+xml;charset=utf-8" });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
        }
    } catch (error) {
        console.error("Error saving Landing Pattern GPX file:", error);
        Utils.handleError(I18n.t('tracks.error_pattern_gpx_save_failed'));
    }
    console.log("--- GPX Landing Pattern Export beendet ---");
}

// ===================================================================
// 2b. Geplante Sprünge (HEIDIS-GPX)
// ===================================================================

/** Symbole der Anflugpunkte in HEIDIS-Dateien, vom frühesten zum spätesten. */
const HEIDIS_APPROACH_SYMBOLS = ['X-3M', 'X-1M', 'X-15S'];

/**
 * Erkennt einen mit HEIDIS geplanten Sprung anhand der Wegpunkt-Symbole und leitet
 * daraus HARP, Absetzrichtung, Länge der Absetzstrecke und die Höhen ab.
 * Erkennungsmerkmal: Wegpunkte mit den Symbolen HARP und RD (Ende Absetzen) sowie
 * mindestens ein Anflugpunkt (X-3M, X-1M, X-15S).
 * @param {{sym: string, lat: number, lng: number, ele: number|null}[]} waypoints - Wegpunkte mit Symbol (Großschreibung).
 * @returns {{harp: {lat: number, lng: number}, landing: {lat: number, lng: number, ele: number|null}|null, direction: number, trackLength: number, exitAltitudeMSL: number|null, openingAltitudeMSL: number|null}|null}
 *          Der geplante Sprung oder null, wenn es keine HEIDIS-Planung ist.
 */
export function parseJumpPlanWaypoints(waypoints) {
    const bySym = (sym) => waypoints.find(w => w.sym === sym) || null;
    const harp = bySym('HARP');
    const releaseEnd = bySym('RD');
    const approachPoint = HEIDIS_APPROACH_SYMBOLS.map(bySym).find(Boolean);
    if (!harp || !releaseEnd || !approachPoint) return null;

    // Richtung aus dem Anflug (frühester x-Punkt → HARP), Länge der Absetzstrecke HARP → RD.
    const direction = Utils.calculateBearing(approachPoint.lat, approachPoint.lng, harp.lat, harp.lng);
    const trackLength = Utils.calculateDistance(harp.lat, harp.lng, releaseEnd.lat, releaseEnd.lng);
    const freefallEnd = bySym('EFF');
    const landing = bySym('DIP');

    return {
        harp: { lat: harp.lat, lng: harp.lng },
        landing: landing ? { lat: landing.lat, lng: landing.lng, ele: landing.ele } : null,
        direction,
        trackLength,
        exitAltitudeMSL: harp.ele ?? bySym('GD')?.ele ?? null,
        openingAltitudeMSL: freefallEnd?.ele ?? null
    };
}

/**
 * Übernimmt Absetzrichtung, Absetzstrecke und Höhen eines geplanten Sprungs in die
 * Einstellungen und Eingabefelder. Den HARP-Marker setzt anschließend die UI.
 * Muss nach dem Setzen des DIP aufgerufen werden, da die Höhen auf AppState.lastAltitude bezogen werden.
 * @param {object} plan - Ergebnis von parseJumpPlanWaypoints.
 */
export function applyImportedJumpPlan(plan) {
    const userSettings = Settings.state.userSettings;
    const setInput = (id, value) => {
        const input = document.getElementById(id);
        if (input) input.value = value;
    };

    AppState.importedJumpRun = {
        harpLat: plan.harp.lat,
        harpLng: plan.harp.lng,
        direction: plan.direction,
        trackLength: plan.trackLength
    };

    // Absetzstrecke beginnt genau am HARP.
    userSettings.customJumpRunDirection = Math.round(plan.direction);
    userSettings.jumpRunTrackOffset = 0;
    userSettings.jumpRunTrackForwardOffset = 0;
    setInput('jumpRunTrackDirection', Math.round(Utils.applyNorthReference(Math.round(plan.direction), AppState.lastLat, AppState.lastLng)));
    setInput('jumpRunTrackOffset', 0);
    setInput('jumpRunTrackForwardOffset', 0);

    userSettings.showJumpRunTrack = true;
    const showTrackCheckbox = document.getElementById('showJumpRunTrack');
    if (showTrackCheckbox) showTrackCheckbox.checked = true;

    // Höhen aus der Datei sind MSL; DZMaster rechnet AGL in der eingestellten Höheneinheit.
    const groundAltitude = parseFloat(AppState.lastAltitude);
    if (!isNaN(groundAltitude)) {
        const heightUnit = Settings.getValue('heightUnit', 'm');
        const toDisplayAgl = (msl) => Math.round(Utils.convertHeight(msl - groundAltitude, heightUnit));
        const exitAgl = plan.exitAltitudeMSL !== null ? toDisplayAgl(plan.exitAltitudeMSL) : null;
        const openingAgl = plan.openingAltitudeMSL !== null ? toDisplayAgl(plan.openingAltitudeMSL) : null;
        if (exitAgl !== null && exitAgl > 0) {
            userSettings.exitAltitude = exitAgl;
            setInput('exitAltitude', exitAgl);
        }
        if (openingAgl !== null && openingAgl > 0 && (exitAgl === null || openingAgl < exitAgl)) {
            userSettings.openingAltitude = openingAgl;
            setInput('openingAltitude', openingAgl);
        }
    }

    Settings.save();
    console.log('[trackManager] Planned jump applied:', AppState.importedJumpRun);
}

/**
 * Startet für einen geplanten Sprung das Live-Tracking und richtet die Jump Master Line auf den HARP aus.
 * Die JML lässt sich erst nach 'tracking:started' einschalten, da das Tracking asynchron startet.
 * Muss nach dem Setzen des HARP-Markers aufgerufen werden.
 */
export function startJumpPlanLiveTracking() {
    Settings.state.userSettings.jumpMasterLineTarget = 'HARP';
    Settings.save();
    const harpRadio = document.querySelector('input[name="jumpMasterLineTarget"][value="HARP"]');
    if (harpRadio) {
        harpRadio.disabled = false;
        harpRadio.checked = true;
    }
    document.dispatchEvent(new CustomEvent('ui:jumpMasterLineTargetChanged'));

    const showJumpMasterLine = () => {
        document.removeEventListener('tracking:stopped', cancel);
        const jmlCheckbox = document.getElementById('showJumpMasterLine');
        if (jmlCheckbox && !jmlCheckbox.checked) {
            jmlCheckbox.checked = true;
            jmlCheckbox.dispatchEvent(new Event('change'));
        }
    };
    // Scheitert der Start (z. B. keine Standortfreigabe), die JML nicht später unerwartet einschalten.
    const cancel = () => document.removeEventListener('tracking:started', showJumpMasterLine);

    if (AppState.watchId !== null && AppState.watchId !== undefined) {
        showJumpMasterLine();
        return;
    }
    document.addEventListener('tracking:started', showJumpMasterLine, { once: true });
    document.addEventListener('tracking:stopped', cancel, { once: true });

    // Auch bei bereits angehakter Checkbox ohne laufenden Watcher den Start auslösen.
    const trackCheckbox = document.getElementById('trackPositionCheckbox');
    if (trackCheckbox) {
        trackCheckbox.checked = true;
        trackCheckbox.dispatchEvent(new Event('change'));
    }
}

// ===================================================================
// 3. Zentrale Rendering-Funktion
// ===================================================================

/**
 * Bestimmt die Bodenreferenz (DIP) für einen geladenen Track.
 * Weicht ein DIP-Wegpunkt zu stark vom tatsächlichen Landepunkt ab (Distanz oder Höhe),
 * entscheidet der Nutzer, welcher der beiden als Referenz dient.
 * @param {object[]} points - Die Trackpunkte.
 * @param {object|null} dipWaypoint - DIP-Wegpunkt aus der Datei ({lat, lng, ele}).
 * @param {object|null} landingWaypoint - LANDING-Wegpunkt aus der Datei ({lat, lng, ele}).
 * @returns {Promise<{lat: number, lng: number, altitude: number|string}>}
 * @private
 */
async function resolveTrackReference(points, dipWaypoint, landingWaypoint) {
    const finalPoint = points[points.length - 1];
    const landing = { lat: finalPoint.lat, lng: finalPoint.lng, altitude: 'N/A' };
    if (landingWaypoint) {
        landing.lat = landingWaypoint.lat;
        landing.lng = landingWaypoint.lng;
        landing.altitude = landingWaypoint.ele ?? 'N/A';
    }
    if (landing.altitude === 'N/A') {
        landing.altitude = await Utils.getAltitude(landing.lat, landing.lng);
    }

    if (!dipWaypoint) {
        console.log("[trackManager] No DIP waypoint in file. Using the landing point as reference.");
        return landing;
    }

    const dip = { lat: dipWaypoint.lat, lng: dipWaypoint.lng, altitude: await Utils.getAltitude(dipWaypoint.lat, dipWaypoint.lng) };
    if (dip.altitude === 'N/A' && dipWaypoint.ele !== null) {
        dip.altitude = dipWaypoint.ele;
    }

    const distanceM = AppState.map.distance([dip.lat, dip.lng], [landing.lat, landing.lng]);
    const heightDiffM = (typeof dip.altitude === 'number' && typeof landing.altitude === 'number')
        ? dip.altitude - landing.altitude
        : null;
    const isPlausible = distanceM <= TRACK_REFERENCE_DEFAULTS.MAX_DIP_LANDING_DISTANCE_M
        && (heightDiffM === null || Math.abs(heightDiffM) <= TRACK_REFERENCE_DEFAULTS.MAX_DIP_LANDING_HEIGHT_DIFF_M);

    if (isPlausible) {
        console.log("[trackManager] DIP waypoint is consistent with the landing point. Using DIP as reference.");
        return dip;
    }

    console.warn(`[trackManager] DIP deviates from landing point (${distanceM.toFixed(0)} m, height diff ${heightDiffM?.toFixed(0) ?? 'N/A'} m). Asking user.`);
    const choice = await showTrackReferenceDialog(dip, landing, distanceM, heightDiffM);
    return choice === 'dip' ? dip : landing;
}

/**
 * Zeigt einen Dialog, in dem der Nutzer zwischen DIP und Landepunkt als Bodenreferenz wählt.
 * @param {object} dip - DIP mit {altitude}.
 * @param {object} landing - Landepunkt mit {altitude}.
 * @param {number} distanceM - Distanz zwischen DIP und Landepunkt in Metern.
 * @param {number|null} heightDiffM - Höhendifferenz DIP − Landepunkt in Metern.
 * @returns {Promise<'dip'|'landing'>}
 * @private
 */
function showTrackReferenceDialog(dip, landing, distanceM, heightDiffM) {
    const heightUnit = Settings.getValue('heightUnit', 'm');
    const formatHeight = (m) => typeof m === 'number' ? `${Math.round(Utils.convertHeight(m, heightUnit))} ${heightUnit}` : 'N/A';

    let message = I18n.t('tracks.reference_mismatch_distance', { distance: Utils.formatDistance(distanceM) });
    if (heightDiffM !== null) {
        message += ' ' + I18n.t('tracks.reference_mismatch_height', { height: formatHeight(Math.abs(heightDiffM)) });
    }

    return showChoiceDialog(I18n.t('tracks.reference_mismatch_title'), [message, I18n.t('tracks.reference_mismatch_question')], [
        { label: I18n.t('tracks.reference_use_landing', { height: formatHeight(landing.altitude) }), value: 'landing' },
        { label: I18n.t('tracks.reference_use_dip', { height: formatHeight(dip.altitude) }), value: 'dip' }
    ]);
}

/**
 * Fragt beim Laden eines geplanten Sprungs, ob passende Wetterdaten geladen werden sollen.
 * Ohne Internet (z. B. im Flieger) behält DZMaster stattdessen die vorhandenen Wetterdaten.
 * @returns {Promise<boolean>} True, wenn Wetterdaten geladen werden sollen.
 * @private
 */
async function askLoadWeatherForJumpPlan() {
    const choice = await showChoiceDialog(I18n.t('tracks.jump_plan_weather_title'), [I18n.t('tracks.jump_plan_weather_question')], [
        { label: I18n.t('tracks.jump_plan_weather_load'), value: 'load' },
        { label: I18n.t('tracks.jump_plan_weather_keep'), value: 'keep' }
    ]);
    return choice === 'load';
}

/**
 * Zeigt einen modalen Auswahldialog mit Titel, Textabsätzen und Buttons.
 * @param {string} titleText - Der Titel des Dialogs.
 * @param {string[]} paragraphs - Die Textabsätze.
 * @param {{label: string, value: string}[]} choices - Die Buttons und ihre Rückgabewerte.
 * @returns {Promise<string>} Der Wert des gewählten Buttons.
 * @private
 */
function showChoiceDialog(titleText, paragraphs, choices) {
    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.className = 'modal';
        const content = document.createElement('div');
        content.className = 'modal-content';
        const title = document.createElement('h3');
        title.textContent = titleText;
        const texts = paragraphs.map((paragraph, i) => {
            const text = document.createElement('p');
            text.style.textAlign = 'left';
            if (i === 0) text.style.lineHeight = '1.6';
            text.textContent = paragraph;
            return text;
        });
        const buttons = document.createElement('div');
        buttons.className = 'modal-buttons';

        // Der Lade-Spinner liegt über Modals und würde den Dialog verdecken.
        const loadingElement = document.getElementById('loading');
        const loadingDisplay = loadingElement?.style.display;
        if (loadingElement) loadingElement.style.display = 'none';

        choices.forEach(({ label, value }) => {
            const button = document.createElement('button');
            button.className = 'modal-btn';
            button.textContent = label;
            button.onclick = () => {
                modal.remove();
                if (loadingElement) loadingElement.style.display = loadingDisplay;
                resolve(value);
            };
            buttons.appendChild(button);
        });

        content.append(title, ...texts, buttons);
        modal.appendChild(content);
        document.body.appendChild(modal);
    });
}

/**
 * Rendert einen gegebenen Satz von Trackpunkten auf der Karte als farbkodierte Linie.
 * Löst nach dem Rendern ein 'track:loaded'-Event aus.
 * @param {object[]} points - Ein Array von Punkt-Objekten, die den Track definieren.
 * @param {string} fileName - Der Name der geladenen Datei.
 * @param {object|null} [dipWaypoint=null] - Ein optionaler DIP-Wegpunkt aus einer GPX-Datei.
 * @param {object|null} [landingWaypoint=null] - Ein optionaler LANDING-Wegpunkt aus einer GPX-Datei.
 * @param {object|null} [jumpPlan=null] - Ein optionaler geplanter Sprung (siehe parseJumpPlanWaypoints), wird im Event mitgegeben.
 * @returns {Promise<object|null>} Ein Promise, das zu den Metadaten des Tracks auflöst.
 * @private
 */
async function renderTrack(points, fileName, dipWaypoint = null, landingWaypoint = null, jumpPlan = null) {
    try {
        console.log(`[trackManager] renderTrack called for ${fileName} with ${points.length} points.`);
        if (!AppState.map) {
            console.warn('[trackManager] Map object in AppState is not available in renderTrack.');
            Utils.handleError(I18n.t('tracks.error_render_map'));
            return null;
        }

        if (AppState.gpxLayer && AppState.map.hasLayer(AppState.gpxLayer)) {
            AppState.map.removeLayer(AppState.gpxLayer);
        }
        AppState.gpxLayer = null;
        AppState.gpxPoints = points;
        AppState.isTrackLoaded = false;

        const trackMetaData = {
            finalPointData: null,
            timestampToUseForWeather: null,
            historicalDateString: null,
            summaryForInfoElement: '',
            success: false
        };

        if (points.length > 0) {

            const reference = await resolveTrackReference(points, dipWaypoint, landingWaypoint);
            AppState.lastLat = reference.lat;
            AppState.lastLng = reference.lng;
            AppState.lastAltitude = reference.altitude;

            trackMetaData.finalPointData = { lat: AppState.lastLat, lng: AppState.lastLng, altitude: AppState.lastAltitude };

            if (points[0].time && points[0].time.isValid) {
                const initialTimestamp = points[0].time;
                const today = DateTime.utc().startOf('day');
                const trackDateLuxon = initialTimestamp.startOf('day');

                // Auch Tracks vom selben Tag (<= heute) werden historisch geladen – nur zukünftige
                // (z. B. geplante Routen) bleiben im Forecast-Modus. Die historical-forecast-API
                // liefert für heute bereits den vollen Tag.
                if (trackDateLuxon <= today) {
                    trackMetaData.historicalDateString = trackDateLuxon.toFormat('yyyy-MM-dd');
                }

                let roundedTimestamp = initialTimestamp.startOf('hour');
                if (initialTimestamp.minute >= 30) roundedTimestamp = roundedTimestamp.plus({ hours: 1 });
                trackMetaData.timestampToUseForWeather = roundedTimestamp.toISO();
            }

            const distance = (points.reduce((dist, p, i) => {
                if (i === 0 || !AppState.map) return 0; const prev = points[i - 1];
                return dist + AppState.map.distance([prev.lat, prev.lng], [p.lat, p.lng]);
            }, 0) / 1000).toFixed(2);
            const elevations = points.map(p => p.ele).filter(e => e !== null);
            const elevationMin = elevations.length ? Math.min(...elevations).toFixed(0) : 'N/A';
            const elevationMax = elevations.length ? Math.max(...elevations).toFixed(0) : 'N/A';

            const trackLoadedEvent = new CustomEvent('track:loaded', {
                detail: {
                    lat: AppState.lastLat,
                    lng: AppState.lastLng,
                    altitude: AppState.lastAltitude,
                    timestamp: trackMetaData.timestampToUseForWeather,
                    historicalDate: trackMetaData.historicalDateString,
                    jumpPlan,
                    summary: `<br><strong>Track:</strong> ` + I18n.t('tracks.summary')
                        .replace('{distance}', distance)
                        .replace('{min}', elevationMin)
                        .replace('{max}', elevationMax)
                        .replace('{file}', fileName)
                },
                bubbles: true,
                cancelable: true
            });

            AppState.map.getContainer().dispatchEvent(trackLoadedEvent);
        }

        AppState.gpxLayer = L.layerGroup([], { pane: 'gpxTrackPane' });
        const groundAltitude = AppState.lastAltitude !== 'N/A' && !isNaN(AppState.lastAltitude) ? parseFloat(AppState.lastAltitude) : null;

        for (let i = 0; i < points.length - 1; i++) {
            const p1 = points[i]; const p2 = points[i + 1];
            const ele1 = p1.ele; const ele2 = p2.ele;
            let color = '#808080';
            if (groundAltitude !== null && ele1 !== null && ele2 !== null) {
                const agl1 = ele1 - groundAltitude; const agl2 = ele2 - groundAltitude;
                const avgAgl = (agl1 + agl2) / 2;
                color = Utils.interpolateColor(avgAgl);
            }
            const segment = L.polyline([[p1.lat, p1.lng], [p2.lat, p2.lng]], {
                color: color, weight: 4, opacity: 0.75, pane: 'gpxTrackPane'
            }).bindTooltip('', { sticky: true });

            segment.on('mousemove', function (e) {
                const latlng = e.latlng;
                let closestPoint = points[0]; let minDist = Infinity; let closestIndex = 0;
                points.forEach((p, index) => {
                    const dist = Math.sqrt(Math.pow(p.lat - latlng.lat, 2) + Math.pow(p.lng - latlng.lng, 2));
                    if (dist < minDist) { minDist = dist; closestPoint = p; closestIndex = index; }
                });
                segment.setTooltipContent(Utils.getTooltipContent(closestPoint, closestIndex, points, groundAltitude)).openTooltip(latlng);
            });
            AppState.gpxLayer.addLayer(segment);
        }
        if (AppState.map) AppState.gpxLayer.addTo(AppState.map);
        AppState.isTrackLoaded = true;

        if (points.length > 0 && AppState.map) {
            const bounds = L.latLngBounds(points.map(p => [p.lat, p.lng]));
            if (bounds.isValid()) {
                AppState.map.fitBounds(bounds, { padding: [50, 50], maxZoom: AppState.map.getMaxZoom() || 18 });
            } else {
                Utils.handleError(I18n.t('tracks.error_render_invalid_coords'));
            }
        }

        trackMetaData.success = true;
        console.log('[trackManager] renderTrack finished successfully.');
        return trackMetaData;

    } catch (error) {
        console.error('[trackManager] Error in renderTrack:', error);
        Utils.handleError(I18n.t('tracks.error_render_generic').replace('{message}', error.message));
        AppState.gpxPoints = [];
        if (AppState.gpxLayer && AppState.map && AppState.map.hasLayer(AppState.gpxLayer)) {
            AppState.map.removeLayer(AppState.gpxLayer);
        }
        AppState.gpxLayer = null;
        AppState.isTrackLoaded = false;
        return { success: false, error: error.message };
    }
}

// ===================================================================
// 4. Interne Hilfsfunktionen
// ===================================================================

/**
 * Liest den Textinhalt einer Datei. Nutzt die Capacitor Filesystem API für native
 * Apps und den Web FileReader als Fallback.
 * @param {File} file - Das Datei-Objekt.
 * @returns {Promise<string>} Der Inhalt der Datei als Text.
 * @private
 */
async function readFileContent(file) {
    const { Filesystem, isNative, Directory } = await getCapacitor();

    if (isNative && file.path && Filesystem) {
        console.log(`[trackManager] Reading file via Capacitor Filesystem API: ${file.path}`);
        try {
            const result = await Filesystem.readFile({
                path: file.path,
                encoding: 'utf8'
            });
            return result.data;
        } catch (error) {
            console.error('[trackManager] Error reading file with Capacitor:', error);
            // Fallback für Content-URIs auf Android, die nicht direkt per Pfad lesbar sind
            if (file.webPath) {
                const response = await fetch(file.webPath);
                return await response.text();
            }
            throw new Error('Could not read file using native API.');
        }
    } else {
        console.log(`[trackManager] Reading file via Web FileReader: ${file.name}`);
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve(e.target.result);
            reader.onerror = (e) => reject(new Error('Error reading file.'));
            reader.readAsText(file);
        });
    }
}

// ===================================================================
// 5. Composite GPX Export
// ===================================================================

/**
 * Generiert NUR die Trackpoints für einen Kreis (ohne <trk>-Wrapper).
 * elevation = null → kein <ele> (z. B. für gezeichnete Elemente ohne Höhe).
 */
function getCircleTrackPoints(centerLat, centerLng, radiusMeters, elevation = 0) {
    if (radiusMeters <= 0) return '';
    const steps = 72;
    let points = '';
    const eleTag = elevation == null ? '' : `<ele>${elevation.toFixed(1)}</ele>`;

    for (let i = 0; i <= steps; i++) {
        const bearing = i * (360 / steps);
        const [lat, lng] = Utils.calculateNewCenter(centerLat, centerLng, radiusMeters, bearing);
        points += `      <trkpt lat="${lat}" lon="${lng}">${eleTag}</trkpt>\n`;
    }
    return points;
}

// Kurze Distanzangabe für GPX-Namen (Geräte zeigen Namen oft gekürzt an)
function formatShortDistance(meters) {
    return meters < 1000 ? `${meters.toFixed(0)} m` : `${(meters / 1000).toFixed(2)} km`;
}

function escapeXml(text) {
    return String(text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * Liefert die mit Leaflet-Geoman gezeichneten Elemente (Linien, Kreise, Marker,
 * ggf. Texte) als exportfertige Beschreibungen. Die Mess-Beschriftungen der App
 * (pmIgnore-Labels) sind nicht enthalten, weil Geoman sie nicht als Zeichnung führt.
 * Die Beschriftung (Kurs/Strecke/Radius) wird wie in den Karten-Labels aus der
 * Geometrie berechnet.
 */
function collectGeomanDrawings(map) {
    if (!map?.pm) return [];
    const layers = typeof map.pm.getGeomanDrawLayers === 'function'
        ? map.pm.getGeomanDrawLayers()
        : [];

    const counters = { line: 0, circle: 0, marker: 0 };
    const items = [];

    layers.forEach(layer => {
        // Reihenfolge wichtig: L.Circle erbt nicht von L.Marker, L.Polygon aber von L.Polyline
        if (layer instanceof L.Circle) {
            const c = layer.getLatLng();
            const radius = layer.getRadius();
            items.push({
                kind: 'track',
                name: `Circle ${++counters.circle} (r ${formatShortDistance(radius)})`,
                desc: `${I18n.t('map.geoman.radius')}: ${Utils.formatDistance(radius)}`,
                points: getCircleTrackPoints(c.lat, c.lng, radius, null)
            });
        } else if (layer instanceof L.Polyline) {
            const latlngs = layer.getLatLngs().flat(Infinity);
            if (layer instanceof L.Polygon && latlngs.length > 2) latlngs.push(latlngs[0]);
            if (latlngs.length < 2) return;

            let total = 0;
            const legs = [];
            for (let i = 1; i < latlngs.length; i++) {
                const a = latlngs[i - 1], b = latlngs[i];
                const dist = a.distanceTo(b);
                total += dist;
                const bearing = Utils.calculateBearing(a.lat, a.lng, b.lat, b.lng);
                legs.push(`${i}: ${bearing.toFixed(0)}° / ${Utils.formatDistance(dist)}`);
            }
            const points = latlngs
                .map(p => `      <trkpt lat="${p.lat}" lon="${p.lng}"></trkpt>\n`)
                .join('');
            items.push({
                kind: 'track',
                name: `Line ${++counters.line} (∑ ${formatShortDistance(total)})`,
                desc: legs.join(' | '),
                points
            });
        } else if (layer instanceof L.Marker) {
            const p = layer.getLatLng();
            // Geoman-Textelemente (drawText) tragen ihren Text als Namen
            const text = layer.options?.textMarker && typeof layer.pm?.getText === 'function'
                ? layer.pm.getText()?.trim()
                : '';
            items.push({
                kind: 'waypoint',
                name: text || `Marker ${++counters.marker}`,
                lat: p.lat,
                lng: p.lng
            });
        }
    });
    return items;
}

export async function exportCompositeJumpGpx(options) {
    const { includeJumpRun, includePattern, includeExitCircles, includeCanopyCircles, includeDrawings, mergeTracks } = options;
    console.log("--- Starting Composite GPX Export ---", options);

    // Nur die Sprung-Elemente brauchen Wetter und Position; gezeichnete Elemente nicht.
    const needsWeather = includeJumpRun || includePattern || includeExitCircles || includeCanopyCircles;

    if (needsWeather && (!AppState.weatherData || AppState.lastLat == null)) {
        Utils.handleError(I18n.t('tracks.error_no_location_weather'));
        return;
    }

    const drawings = includeDrawings ? collectGeomanDrawings(AppState.map) : [];
    if (includeDrawings && drawings.length === 0 && !needsWeather) {
        Utils.handleError(I18n.t('tracks.error_no_drawings'));
        return;
    }

    const originalSettings = {
        calculateJump: Settings.state.userSettings.calculateJump,
        showCanopyArea: Settings.state.userSettings.showCanopyArea,
        showExitArea: Settings.state.userSettings.showExitArea,
    };

    Settings.state.userSettings.calculateJump = true;
    if (includeCanopyCircles) Settings.state.userSettings.showCanopyArea = true;
    if (includeExitCircles) Settings.state.userSettings.showExitArea = true;

    try {
        const sliderIndex = parseInt(document.getElementById('timeSlider')?.value) || 0;
        const interpStep = Settings.getValue('interpStep', 'select', 200);
        const heightUnit = Settings.getValue('heightUnit', 'm');

        const baseHeight = Math.round(AppState.lastAltitude);
        const safeBaseHeight = (!isNaN(baseHeight) && baseHeight !== null) ? baseHeight : 0;
        const exitAltitudeAGL = Math.round(getHeightSettingMeters('exitAltitude', 3000));
        const openingAltitudeAGL = Math.round(getHeightSettingMeters('openingAltitude', 1200));
        const buffer = 200;

        const interpolatedData = needsWeather
            ? interpolateWeatherData(AppState.weatherData, sliderIndex, interpStep, safeBaseHeight, heightUnit)
            : null;

        if (needsWeather && (!interpolatedData || interpolatedData.length === 0)) {
            Utils.handleError(I18n.t('tracks.error_calc_no_data'));
            return;
        }

        let gpxContent = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<gpx version="1.1" creator="DZMaster" 
    xmlns="http://www.topografix.com/GPX/1/1" 
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" 
    xmlns:gpxx="http://www.garmin.com/xmlschemas/GpxExtensions/v3"
    xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>${needsWeather ? 'Skydive Plan' : 'Map Drawings'} - ${new Date().toLocaleString()}</name>
  </metadata>
`;

        let mergedSegments = "";

        const addTrack = (name, color, pointsString, desc = '') => {
            if (mergeTracks) {
                // Im Merge-Modus werden Name und Farbe verworfen — GPX unterstützt keine Segment-Farben
                mergedSegments += `    <trkseg>\n${pointsString}    </trkseg>\n`;
            } else {
                gpxContent += `
  <trk>
    <name>${escapeXml(name)}</name>${desc ? `\n    <desc>${escapeXml(desc)}</desc>` : ''}
    <extensions><gpxx:TrackExtension><gpxx:DisplayColor>${color}</gpxx:DisplayColor></gpxx:TrackExtension></extensions>
    <trkseg>
${pointsString}    </trkseg>
  </trk>`;
            }
        };

        if (includePattern) {
            const pattern = JumpPlanner.calculateLandingPatternCoords(AppState.lastLat, AppState.lastLng, interpolatedData);
            if (pattern) {
                const legHeightDownwind = Math.round(getHeightSettingMeters('legHeightDownwind', 300));
                const legHeightBase = Math.round(getHeightSettingMeters('legHeightBase', 200));
                const legHeightFinal = Math.round(getHeightSettingMeters('legHeightFinal', 100));

                const eleDown = safeBaseHeight + legHeightDownwind;
                const eleBase = safeBaseHeight + legHeightBase;
                const eleFinal = safeBaseHeight + legHeightFinal;

                gpxContent += `  <wpt lat="${pattern.landingPoint[0]}" lon="${pattern.landingPoint[1]}"><name>DIP</name><ele>${safeBaseHeight}</ele><sym>Flag, Blue</sym></wpt>\n`;

                let pts = `      <trkpt lat="${pattern.downwindStart[0]}" lon="${pattern.downwindStart[1]}"><ele>${eleDown}</ele></trkpt>\n`;
                pts += `      <trkpt lat="${pattern.baseStart[0]}" lon="${pattern.baseStart[1]}"><ele>${eleBase}</ele></trkpt>\n`;
                pts += `      <trkpt lat="${pattern.finalStart[0]}" lon="${pattern.finalStart[1]}"><ele>${eleFinal}</ele></trkpt>\n`;
                pts += `      <trkpt lat="${pattern.landingPoint[0]}" lon="${pattern.landingPoint[1]}"><ele>${safeBaseHeight}</ele></trkpt>\n`;

                addTrack("Landing Pattern", "Cyan", pts);
            }
        }

        if (includeJumpRun) {
            const harpAnchor = AppState.harpMarker ? AppState.harpMarker.getLatLng() : null;
            const jrt = JumpPlanner.jumpRunTrack(interpolatedData, harpAnchor);

            if (jrt) {
                const exitAltitudeMSL = safeBaseHeight + exitAltitudeAGL;
                const approachStart = jrt.approachLatLngs[1];
                const exit = jrt.latlngs[0];
                const lastOut = jrt.latlngs[1];

                gpxContent += `  <wpt lat="${approachStart[0]}" lon="${approachStart[1]}"><name>X-2</name><ele>${exitAltitudeMSL}</ele><sym>Waypoint</sym></wpt>\n`;
                gpxContent += `  <wpt lat="${exit[0]}" lon="${exit[1]}"><name>HARP</name><ele>${exitAltitudeMSL}</ele><sym>Airplane</sym></wpt>\n`;
                gpxContent += `  <wpt lat="${lastOut[0]}" lon="${lastOut[1]}"><name>LAST OUT</name><ele>${exitAltitudeMSL}</ele><sym>Waypoint</sym></wpt>\n`;

                let pts = `      <trkpt lat="${approachStart[0]}" lon="${approachStart[1]}"><ele>${exitAltitudeMSL}</ele></trkpt>\n`;
                pts += `      <trkpt lat="${exit[0]}" lon="${exit[1]}"><ele>${exitAltitudeMSL}</ele></trkpt>\n`;
                pts += `      <trkpt lat="${lastOut[0]}" lon="${lastOut[1]}"><ele>${exitAltitudeMSL}</ele></trkpt>\n`;

                addTrack(`Jump Run (${jrt.direction}°)`, "Magenta", pts);
            }
        }

        if (includeExitCircles) {
            const exitData = JumpPlanner.calculateExitCircle(interpolatedData);
            if (exitData && !exitData.error) {
                const exitEle = safeBaseHeight + exitAltitudeAGL;

                const greenPts = getCircleTrackPoints(exitData.greenLatFull, exitData.greenLngFull, exitData.greenRadius, exitEle);
                addTrack(`Exit Area Max @ ${exitAltitudeAGL}m`, "Green", greenPts);

                const darkGreenPts = getCircleTrackPoints(exitData.greenLat, exitData.greenLng, exitData.darkGreenRadius, exitEle);
                addTrack(`Exit Area Safe @ ${exitAltitudeAGL}m`, "DarkGreen", darkGreenPts);
            }
        }

        if (includeCanopyCircles) {
            const canopyData = JumpPlanner.calculateCanopyCircles(interpolatedData);
            if (canopyData) {
                const redEle = safeBaseHeight + openingAltitudeAGL - buffer;
                const [redCenterLat, redCenterLng] = Utils.calculateNewCenter(canopyData.redLat, canopyData.redLng, canopyData.displacementFull, canopyData.directionFull);

                const redPts = getCircleTrackPoints(redCenterLat, redCenterLng, canopyData.radiusFull, redEle);
                addTrack(`Max Range @ ${Math.round(openingAltitudeAGL - buffer)}m`, "Red", redPts);

                if (canopyData.additionalBlueRadii && canopyData.additionalBlueRadii.length > 0) {
                    canopyData.additionalBlueRadii.forEach((radius, idx) => {
                        const disp = canopyData.additionalBlueDisplacements[idx];
                        const dir = canopyData.additionalBlueDirections[idx];
                        const ringHeightAGL = canopyData.additionalBlueUpperLimits[idx];
                        const ringEle = safeBaseHeight + ringHeightAGL;
                        const [cLat, cLng] = Utils.calculateNewCenter(canopyData.blueLat, canopyData.blueLng, disp, dir);

                        const bluePts = getCircleTrackPoints(cLat, cLng, radius, ringEle);
                        addTrack(`Ideal Pos @ ${Math.round(ringHeightAGL)}m`, "Blue", bluePts);
                    });
                }
            }
        }

        // Mit Geoman gezeichnete Elemente – ohne <ele>, da sie keine Höhe haben
        drawings.forEach(item => {
            if (item.kind === 'waypoint') {
                gpxContent += `  <wpt lat="${item.lat}" lon="${item.lng}"><name>${escapeXml(item.name)}</name><sym>Pin, Yellow</sym></wpt>\n`;
            } else {
                addTrack(item.name, 'Yellow', item.points, item.desc);
            }
        });

        if (mergeTracks && mergedSegments.length > 0) {
            gpxContent += `
  <trk>
    <name>Skydive Plan Combined</name>
    <extensions><gpxx:TrackExtension><gpxx:DisplayColor>Red</gpxx:DisplayColor></gpxx:TrackExtension></extensions>
    ${mergedSegments}
  </trk>`;
        }

        gpxContent += `</gpx>`;

        const forecastTime = AppState.weatherData?.time?.[sliderIndex];
        const time = forecastTime
            ? Utils.formatTime(forecastTime).replace(/ /g, '_').replace(/:/g, '')
            : DateTime.now().toFormat('yyyy-MM-dd_HHmm');
        const filename = needsWeather ? `Jump_Plan_${time}.gpx` : `Map_Drawings_${time}.gpx`;

        const { Filesystem, Directory, isNative } = await getCapacitor();
        if (isNative && Filesystem) {
            await Filesystem.writeFile({ path: `DZMaster/${filename}`, data: gpxContent, directory: Directory.Documents, encoding: 'utf8', recursive: true });
            Utils.handleMessage(I18n.t('tracks.status_generic_saved').replace('{filename}', filename));
        } else {
            const blob = new Blob([gpxContent], { type: "application/gpx+xml;charset=utf-8" });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
        }

    } catch (error) {
        console.error("Export failed:", error);
        Utils.handleError(I18n.t('tracks.error_gpx_save_failed'));
    } finally {
        Settings.state.userSettings.calculateJump = originalSettings.calculateJump;
        Settings.state.userSettings.showCanopyArea = originalSettings.showCanopyArea;
        Settings.state.userSettings.showExitArea = originalSettings.showExitArea;
        console.log("--- Composite GPX Export Finished ---");
    }
}