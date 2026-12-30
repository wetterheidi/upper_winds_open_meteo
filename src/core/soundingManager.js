/**
 * @file soundingManager.js
 * @description Progtemps (tlogpviewer.wetterheidi.de) als automatischer Ersatz für die
 * ICON-Modelllevel-Daten, wenn deren Server ausfällt: Modelllevel -> Progtemp -> Pressure-Level
 * (s. weatherManager.fetchWeather). Kein eigener Eintrag in der Modellauswahl.
 *
 * Die Dateien werden je Ort für ICON-D2, ICON-EU und/oder ICON Global bestellt (Repo sounding_data,
 * locations.json) und liegen auf einem anderen Rechner als die Modelllevel-Daten. Bei deren Ausfall
 * bleibt also der letzte Lauf abrufbar, neue kommen nicht nach - deshalb das Höchstalter.
 */

import { AppState } from './state.js';
import { CONVERSIONS, QFE_ACCURACY } from './constants.js';
import { OM_PUBLIC, hostOf, fetchJsonFromServers, fetchDemElevation, setDemSubstitute } from './openMeteoServers.js';

// ===================================================================
// Konstanten
// ===================================================================

const SERVER_BASE_URL = 'https://tlogpviewer.wetterheidi.de/data';
const CACHE_TTL_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const MAX_DISTANCE_KM = 20;
/** Bis zu dieser Entfernung zählt der Höhenunterschied zwischen DIP und Progtemp-Ort nicht. */
const SAME_SITE_KM = 3;
/** So weit muss die Vorhersage mindestens noch reichen. */
const MIN_REMAINING_MS = 6 * HOUR_MS;
/** Oberste genutzte Fläche: darüber liegen die Level enger als 1 hPa (ICON Global). */
const TOP_PRESSURE_HPA = 100;

/**
 * Modellname in den Dateinamen und Höchstalter des Laufs. Im Normalbetrieb ist der jüngste Lauf bis
 * zu 5-8 h (D2/EU, Abruf alle 3 h) bzw. rund 10 h (Global, alle 6 h) alt; deutlich ältere Läufe sind
 * schlechter als frische Pressure-Level-Daten.
 */
const MODELS = {
    icon_d2:     { fileModel: 'ICON-D2', maxAgeMs: 9 * HOUR_MS },
    icon_eu:     { fileModel: 'ICON-EU', maxAgeMs: 12 * HOUR_MS },
    icon_global: { fileModel: 'ICON',    maxAgeMs: 15 * HOUR_MS },
};

/** z. B. sounding_ICON-D2_20261230_03Z_47.98N_11.23E_OM.json (ohne _OM: direkt aus DWD-Opendata) */
const FILE_PATTERN = /^sounding_(ICON(?:-D2|-EU)?)_(\d{4})(\d{2})(\d{2})_(\d{2})Z_(\d+\.\d+)([NS])_(\d+\.\d+)([EW])(?:_OM)?\.json$/;

let _fileListCache = null;
let _fileListCacheTime = 0;

// ===================================================================
// Öffentliche API
// ===================================================================

/**
 * Lädt das Progtemp desselben ICON-Modells für den DIP als Open-Meteo-kompatibles weatherData.
 * Setzt AppState.customPressureLevels, lastModelRun, lastDataSource, lastDataServer und lastOrography.
 * @param {number} lat
 * @param {number} lng
 * @param {string} model - 'icon_d2' | 'icon_eu' | 'icon_global'
 * @param {string|null} targetTime - gewählter Zeitpunkt (ISO, UTC) oder null für jetzt
 * @returns {Promise<object>}
 * @throws {Error} wenn es kein nahes, aktuelles Progtemp gibt, das den Zeitpunkt abdeckt.
 */
export async function fetchSoundingFallback(lat, lng, model, targetTime = null) {
    const file = _findFile(await _fetchFileList(), lat, lng, model);
    if (!file) throw new Error(`Kein aktuelles Progtemp (${model}) im Umkreis von ${MAX_DISTANCE_KM} km`);

    const sounding = await _fetchJson(`${SERVER_BASE_URL}/${file.name}`, 15000);
    if (!Array.isArray(sounding) || !(sounding[0]?.levels?.length > 1)) throw new Error(`Ungültiges Progtemp-Format: ${file.name}`);

    const times = sounding.map(step => Date.parse(_isoHour(step.valid_time) + 'Z'));
    const target = targetTime ? Date.parse(_isoHour(targetTime) + 'Z') : Date.now();
    if (!(target >= times[0] && target <= times[times.length - 1]) || times[times.length - 1] < Date.now() + MIN_REMAINING_MS) {
        throw new Error(`Progtemp ${file.name} deckt den Zeitpunkt nicht ab`);
    }

    // Die Sounding-Höhen gelten über Grund. Bezug ist die Geländehöhe am DIP. Sie wird hier selbst
    // abgefragt: AppState.lastAltitude kann beim Laden noch zum vorigen DIP gehören.
    const { dem90_m: siteDem, hsurf_m: modelGround } = sounding[0];
    const siteElevation = siteDem ?? modelGround;
    let dipElevation = await fetchDemElevation(lat, lng);
    if (!Number.isFinite(dipElevation)) {
        // Auch die Höhenserver sind weg: Am Progtemp-Ort selbst gilt dessen Höhe
        if (file.distanceKm > SAME_SITE_KM || !Number.isFinite(siteElevation)) throw new Error('Geländehöhe am DIP unbekannt');
        dipElevation = siteElevation;
        setDemSubstitute(lat, lng, dipElevation);
    }
    dipElevation = Math.round(dipElevation);
    // Im Gebirge gilt ein Profil aus dem Nachbartal nicht für den DIP
    if (file.distanceKm > SAME_SITE_KM && Number.isFinite(siteElevation)
        && Math.abs(siteElevation - dipElevation) >= QFE_ACCURACY.TERRAIN_RUGGED_THRESHOLD_M) {
        throw new Error(`Progtemp-Ort liegt ${Math.round(Math.abs(siteElevation - dipElevation))} m höher oder tiefer als der DIP`);
    }

    const surface = await _fetchOpenMeteoSurface(lat, lng, sounding, model);
    const weatherData = _convertToWeatherData(sounding, dipElevation);
    if (surface) _applySurfaceData(weatherData, surface);

    AppState.lastModelRun = `${new Date(file.runTime).toISOString().replace('T', ' ').slice(0, 16)}Z`;
    AppState.lastDataSource = 'sounding';
    AppState.lastDataServer = { host: hostOf(SERVER_BASE_URL), fallback: true };
    AppState.lastOrography = { modelM: modelGround ?? null, demM: dipElevation };
    console.log(`[soundingManager] Progtemp ${file.name} (${file.distanceKm.toFixed(1)} km entfernt) als Ersatz geladen.`);
    return weatherData;
}

// ===================================================================
// Private Hilfsfunktionen – Dateiliste & Auswahl
// ===================================================================

/** "2026-12-30T03:00Z" -> "2026-12-30T03:00" (Open-Meteo-Schreibweise, immer UTC) */
const _isoHour = (time) => time.slice(0, 16);

async function _fetchJson(url, timeoutMs) {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status} beim Abrufen von ${url}`);
    return response.json();
}

async function _fetchFileList() {
    if (_fileListCache && Date.now() - _fileListCacheTime < CACHE_TTL_MS) return _fileListCache;
    const names = await _fetchJson(`${SERVER_BASE_URL}/index.json`, 8000);
    _fileListCache = names.map(name => {
        const m = name.match(FILE_PATTERN);
        return m && {
            name,
            fileModel: m[1],
            runTime: Date.UTC(m[2], m[3] - 1, m[4], m[5]),
            lat: parseFloat(m[6]) * (m[7] === 'S' ? -1 : 1),
            lng: parseFloat(m[8]) * (m[9] === 'W' ? -1 : 1),
        };
    }).filter(Boolean);
    _fileListCacheTime = Date.now();
    return _fileListCache;
}

function _haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2
            + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Jüngster Lauf des Modells im Umkreis, bei gleichem Lauf der nächste Ort. */
function _findFile(files, lat, lng, model) {
    const cfg = MODELS[model];
    if (!cfg) return null;
    return files
        .filter(f => f.fileModel === cfg.fileModel && Date.now() - f.runTime <= cfg.maxAgeMs)
        .map(f => ({ ...f, distanceKm: _haversineKm(lat, lng, f.lat, f.lng) }))
        .filter(f => f.distanceKm <= MAX_DISTANCE_KM)
        .sort((a, b) => b.runTime - a.runTime || a.distanceKm - b.distanceKm)[0] ?? null;
}

// ===================================================================
// Private Hilfsfunktionen – Open-Meteo-Oberflächendaten
// ===================================================================

const SURFACE_FIELDS = ['surface_pressure', 'temperature_2m', 'relative_humidity_2m', 'wind_speed_10m',
    'wind_direction_10m', 'wind_gusts_10m', 'weather_code'];

/**
 * Bodenwerte des Modells am DIP von der öffentlichen Instanz (der ICON-Server ist ja ausgefallen).
 * null, wenn auch sie nicht antwortet: Dann bleiben die Werte aus dem untersten Sounding-Level.
 */
async function _fetchOpenMeteoSurface(lat, lng, sounding, model) {
    try {
        const start = sounding[0].valid_time.slice(0, 10);
        const end = sounding[sounding.length - 1].valid_time.slice(0, 10);
        const { data } = await fetchJsonFromServers([OM_PUBLIC],
            `/v1/forecast?latitude=${lat}&longitude=${lng}&hourly=${SURFACE_FIELDS.join(',')}&models=${model}&start_date=${start}&end_date=${end}`,
            { timeoutMs: 10000, validate: d => Array.isArray(d.hourly?.time) });
        return data.hourly;
    } catch (e) {
        console.warn('[soundingManager] Open-Meteo-Bodenwerte nicht verfügbar, nutze das unterste Sounding-Level:', e.message);
        return null;
    }
}

/** Übernimmt vorhandene Open-Meteo-Bodenwerte; fehlende Zeitpunkte/Werte behalten den Sounding-Wert. */
function _applySurfaceData(weatherData, surface) {
    const indexByTime = new Map(surface.time.map((t, i) => [t, i]));
    weatherData.time.forEach((time, ti) => {
        const oi = indexByTime.get(time);
        if (oi === undefined) return;
        SURFACE_FIELDS.forEach(field => {
            const value = surface[field]?.[oi];
            if (value != null) weatherData[field][ti] = value;
        });
    });
}

// ===================================================================
// Private Hilfsfunktionen – Datenkonvertierung
// ===================================================================

/**
 * Berechnet die relative Feuchte aus Temperatur und Taupunkt (Magnus-Formel).
 */
function _rhFromTd(T_C, Td_C) {
    const es = (t) => 6.112 * Math.exp(17.67 * t / (t + 243.5));
    return Math.min(100, Math.max(0, Math.round(100 * es(Td_C) / es(T_C))));
}

/**
 * Findet das Level mit der nächstgelegenen Druckfläche zu targetP_hPa.
 */
function _closestLevel(levels, targetP_hPa) {
    let best = levels[0], bestDiff = Math.abs(levels[0].p_hPa - targetP_hPa);
    for (const l of levels) {
        const diff = Math.abs(l.p_hPa - targetP_hPa);
        if (diff < bestDiff) { bestDiff = diff; best = l; }
    }
    return best;
}

/**
 * Konvertiert ein Sounding-JSON-Array (Zeitschritte × Level, unterstes Level zuerst) in ein
 * Open-Meteo-kompatibles weatherData-Objekt.
 *
 * Druckstufenkeys werden aus dem ersten Zeitschritt abgeleitet (Integer-Rundung).
 * AppState.customPressureLevels wird gesetzt, damit interpolateWeatherData alle Sounding-Level
 * statt der 13 Standard-Druckstufen nutzt.
 *
 * @param {Array} soundingFile - Die geparste Sounding-JSON-Datei
 * @param {number} terrainElevM - Geländehöhe am DIP in Metern MSL
 */
function _convertToWeatherData(soundingFile, terrainElevM) {
    const n = soundingFile.length;

    // levels sind absteigend nach level_idx sortiert (höchster Druck / niedrigste Höhe zuerst)
    const refLevels = soundingFile[0].levels.filter(l => l.p_hPa >= TOP_PRESSURE_HPA);
    const refPressures = refLevels.map(l => l.p_hPa);

    // Integer-Rundung + Deduplikation (falls zwei Level auf denselben Wert runden)
    const pressureKeys = [];
    const seen = new Set();
    for (const p of refPressures) {
        let key = Math.round(p);
        // Bei Kollision: nächsten freien Integer suchen
        while (seen.has(key)) key++;
        seen.add(key);
        pressureKeys.push(key);
    }

    AppState.customPressureLevels = pressureKeys; // absteigend nach Druck = aufsteigend nach Höhe entspricht dem Sounding-Sort

    const time                = new Array(n);
    const surface_pressure    = new Array(n); // am DIP (QFE)
    const surface_pressure_model = new Array(n); // am Modellgrund, passend zu den Leveln
    const temperature_2m      = new Array(n);
    const relative_humidity_2m = new Array(n);
    const wind_speed_10m      = new Array(n);
    const wind_direction_10m  = new Array(n);
    const wind_gusts_10m      = new Array(n);
    const visibility          = new Array(n).fill(null); // nicht im Progtemp enthalten
    const weather_code        = new Array(n).fill(null); // ggf. von Open-Meteo
    const cloud_cover_low     = new Array(n).fill(0);
    const cloud_cover_mid     = new Array(n).fill(0);
    const cloud_cover_high    = new Array(n).fill(0);

    const levelArrays = {};
    for (const key of pressureKeys) {
        levelArrays[`temperature_${key}hPa`]         = new Array(n);
        levelArrays[`relative_humidity_${key}hPa`]   = new Array(n);
        levelArrays[`wind_speed_${key}hPa`]          = new Array(n);
        levelArrays[`wind_direction_${key}hPa`]      = new Array(n);
        levelArrays[`geopotential_height_${key}hPa`] = new Array(n);
        levelArrays[`cloud_cover_${key}hPa`]         = new Array(n);
    }


    for (let ti = 0; ti < n; ti++) {
        const step   = soundingFile[ti];
        const levels = step.levels;

        time[ti] = _isoHour(step.valid_time);
        // surface_pressure_model wird auf pressureKeys[0] (≈ Bodenlevel-Druck) gedeckelt.
        // Wenn step.surface_p_hPa durch Float-Ungenauigkeit minimal > pressureKeys[0] wäre,
        // würde interpolateWeatherData einen Surface-Extrapolationsblock auslösen, der das
        // Höhenarray nicht-monoton macht und alle Windwerte auf Bodenniveau zieht.
        surface_pressure_model[ti] = Math.min(step.surface_p_hPa, pressureKeys[0]);
        // Barometrisch vom Modellgrund auf die Geländehöhe am DIP umgerechnet
        const heightDiff = Number.isFinite(step.hsurf_m) ? terrainElevM - step.hsurf_m : 0;
        surface_pressure[ti] = step.surface_p_hPa * Math.exp(-heightDiff / (29.27 * (levels[0].T_C + 273.15)));

        // Bodenwerte: niedrigstes Level (~10 m AGL)
        const sfc = levels[0];
        temperature_2m[ti]       = sfc.T_C;
        relative_humidity_2m[ti] = _rhFromTd(sfc.T_C, sfc.Td_C);
        wind_speed_10m[ti]       = sfc.wspd_kn * CONVERSIONS.KNOTS_TO_KMH; // kn → km/h; möglichst von Open-Meteo ersetzt
        wind_direction_10m[ti]   = sfc.wdir_deg;                            // möglichst von Open-Meteo ersetzt
        wind_gusts_10m[ti]       = sfc.wspd_kn * CONVERSIONS.KNOTS_TO_KMH * 1.3; // Fallback-Näherung; möglichst von Open-Meteo ersetzt

        let ccLow = 0, ccMid = 0, ccHigh = 0;

        for (let ki = 0; ki < pressureKeys.length; ki++) {
            const key  = pressureKeys[ki];
            const refP = refPressures[ki];
            const lev  = _closestLevel(levels, refP);

            const wspd_kmh = lev.wspd_kn * CONVERSIONS.KNOTS_TO_KMH;
            const rh       = _rhFromTd(lev.T_C, lev.Td_C);
            // clc_pct ist die native ICON-D2-Bedeckungsdiagnostik des Levels (0–100 %) —
            // dieselbe Größe, die auch in den Pressure-Level-Daten und im TlogpViewer verwendet wird.
            const cc       = Math.round(lev.clc_pct ?? 0);

            levelArrays[`temperature_${key}hPa`][ti]         = lev.T_C;
            levelArrays[`relative_humidity_${key}hPa`][ti]   = rh;
            levelArrays[`wind_speed_${key}hPa`][ti]          = wspd_kmh;
            levelArrays[`wind_direction_${key}hPa`][ti]      = lev.wdir_deg;
            // z_m ist AGL (über Grund) → + terrainElevM ergibt MSL-Höhe wie Open-Meteo erwartet
            levelArrays[`geopotential_height_${key}hPa`][ti] = lev.z_m + terrainElevM;
            levelArrays[`cloud_cover_${key}hPa`][ti]         = cc;

            if (lev.z_m < 2000)       { ccLow  = Math.max(ccLow,  cc); }
            else if (lev.z_m < 6000)  { ccMid  = Math.max(ccMid,  cc); }
            else                       { ccHigh = Math.max(ccHigh, cc); }
        }

        cloud_cover_low[ti]  = ccLow;
        cloud_cover_mid[ti]  = ccMid;
        cloud_cover_high[ti] = ccHigh;

    }

    return {
        time,
        surface_pressure,
        surface_pressure_model,
        temperature_2m,
        relative_humidity_2m,
        wind_speed_10m,
        wind_direction_10m,
        wind_gusts_10m,
        visibility,
        weather_code,
        cloud_cover_low,
        cloud_cover_mid,
        cloud_cover_high,
        ...levelArrays
    };
}
