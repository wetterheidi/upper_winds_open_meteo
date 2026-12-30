/**
 * @file weatherManager.js
 * @description Dieses Modul ist verantwortlich für die gesamte Kommunikation mit der
 * Open-Meteo Wetter-API. Es ruft Wetterdaten ab, prüft die Verfügbarkeit von
 * Modellen und bereitet die Rohdaten durch Interpolation für die Anwendung auf.
 */

import { AppState } from './state.js';
import { Utils } from './utils.js';
import { Settings } from './settings.js';
import { WEATHER_MODELS, API_URLS, STANDARD_PRESSURE_LEVELS, THUNDERSTORM_CODES, CONVERSIONS } from './constants.js';
import { DateTime } from 'luxon';
import { I18n } from './i18n.js';
import { fetchSoundingFallback } from './soundingManager.js';
import { MODEL_LEVEL_ELIGIBLE, fetchModelLevelData, fetchIconRunMeta } from './modelLevelManager.js';
import {
    fetchDemElevation, OM_PUBLIC, ICON_SERVERS, hostOf, fetchJsonFromServers, hasValuesFromNow,
    isPublicUnreachable, markPublicUnreachable, markPublicReachable, isNetworkError,
} from './openMeteoServers.js';
import { CUSTOM_PROFILE_MODEL_ID, hasCustomProfile, getCustomProfileWeatherData } from './customProfileManager.js';
import { getModelMaxForecastDays, trimTrailingEmptyHours } from './forecastLength.js';

// ===================================================================
// 1. Öffentliche Hauptfunktionen (API des Moduls)
// ===================================================================

/**
 * Analysiert die Roh-Wetterdaten, um für jeden Zeitpunkt dynamische
 * Feuchtigkeitsschwellenwerte für die Wolkenerkennung zu bestimmen.
 * @param {object} weatherData - Das 'hourly' Objekt aus der API-Antwort.
 * @returns {object[]} Ein Array von Schwellenwert-Objekten für jeden Zeitpunkt.
 */
export function analyzeCloudLayers(weatherData) {
    if (!weatherData || !weatherData.time || weatherData.time.length === 0) {
        return [];
    }

    const thresholds = [];
    const pressureLevels = AppState.customPressureLevels || STANDARD_PRESSURE_LEVELS;

    for (let i = 0; i < weatherData.time.length; i++) {
        const groundTemp = weatherData.temperature_2m[i];
        let stockwerke = { low: [], mid: [], high: [] };

        // 1. Druckstufen den Stockwerken zuordnen
        for (const p of pressureLevels) {
            const temp = weatherData[`temperature_${p}hPa`]?.[i];
            const height = weatherData[`geopotential_height_${p}hPa`]?.[i];

            if (temp === null || height === null || temp === undefined || height === undefined) continue;

            if (groundTemp <= 0) { // Sonderfall Kaltluft
                if (height <= 2000) stockwerke.low.push(p);
                else if (temp > -30) stockwerke.mid.push(p);
                else stockwerke.high.push(p);
            } else { // Normalfall
                if (temp > 0) stockwerke.low.push(p);
                else if (temp > -30) stockwerke.mid.push(p);
                else stockwerke.high.push(p);
            }
        }

        // 2. maxCC und RH-Schwelle pro Stockwerk berechnen
        const getThreshold = (pLevels, defaultHigh, defaultLow) => {
            if (pLevels.length === 0) return 95; // Konservativer Fallback
            const maxCC = Math.max(...pLevels.map(p => weatherData[`cloud_cover_${p}hPa`]?.[i] || 0));
            return maxCC > 50 ? defaultHigh : defaultLow;
        };

        thresholds.push({
            low: getThreshold(stockwerke.low, 90, 75),
            mid: getThreshold(stockwerke.mid, 85, 70),
            high: 65 // Fester Wert für hohe Wolken
        });
    }

    console.log('[WeatherManager] Cloud layer thresholds analyzed for all timesteps.');
    return thresholds;
}

const _fmtRun = (initSec) => new Date(initSec * 1000).toISOString().replace('T', ' ').substring(0, 16) + 'Z';

/**
 * Setzt state.lastModelRun auf den Lauf von `dataServer`, falls die Laufinfo bisher
 * von einem anderen Server stammt. Fehler sind unkritisch (Anzeige bleibt dann stehen).
 */
async function _syncRunInfo(dataServer, metaServer, dataset, state) {
    if (!metaServer || hostOf(dataServer) === hostOf(metaServer)) return;
    try {
        const { data } = await fetchJsonFromServers([dataServer], `/data/${dataset}/static/meta.json`, { timeoutMs: 10000 });
        if (Number.isFinite(data.last_run_initialisation_time)) state.lastModelRun = _fmtRun(data.last_run_initialisation_time);
    } catch { /* Laufinfo bleibt beim bisherigen Wert */ }
}

/**
 * Abfragefenster (start/end_date) für einen Forecast ab dem gegebenen Modelllauf:
 * Start = Lauf + 6 h, höchstens jetzt; Länge = Modellmaximum bzw. Nutzer-Limit.
 * @param {string} model
 * @param {number|null} runInitSec - last_run_initialisation_time, null = unbekannt (jetzt)
 * @param {boolean} [notifyLimit=false] - Hinweis zeigen, wenn das Nutzer-Limit über dem Modellmaximum liegt
 */
function _forecastWindow(model, runInitSec, notifyLimit = false) {
    const runDate = Number.isFinite(runInitSec) ? new Date(runInitSec * 1000) : DateTime.utc().toJSDate();
    let forecastStart = DateTime.fromJSDate(runDate).setZone('utc').plus({ hours: 6 });
    if (forecastStart > DateTime.utc()) forecastStart = DateTime.utc();

    const modelMaxDays = getModelMaxForecastDays(model);
    const userMaxForecast = Settings.getValue('maxForecastTime', 'Maximum');
    let forecastDays = modelMaxDays;
    if (userMaxForecast !== 'Maximum') {
        const userMaxDays = parseInt(userMaxForecast, 10);
        if (notifyLimit && userMaxDays > modelMaxDays) {
            Utils.handleMessage(I18n.t('messages.model_days_limit', { model, days: modelMaxDays }));
        }
        forecastDays = Math.min(modelMaxDays, userMaxDays);
    }
    return {
        startDateStr: forecastStart.toFormat('yyyy-MM-dd'),
        endDateStr: forecastStart.plus({ days: forecastDays - 1 }).toFormat('yyyy-MM-dd'),
    };
}

// ===================================================================
// Ausweichen auf ICON vom eigenen Server, wenn api.open-meteo.com ausfällt
// ===================================================================

/** ICON-Modelle in Ausweich-Reihenfolge: das feinste, das den Ort abdeckt, zuerst. */
const ICON_FALLBACK_ORDER = ['icon_d2', 'icon_eu', 'icon_global'];
/** Letzte Abdeckungsprüfung { key, at, promise } -- spart doppelte Prüfungen im selben Ladevorgang. */
let iconCoverageCache = null;
const ICON_COVERAGE_CACHE_MS = 10 * 60 * 1000;

/**
 * Welche ICON-Modelle liefern am Ort Daten von den ICON-Servern (eigener Server zuerst)?
 * D2/EU antworten außerhalb ihres Gebiets sofort mit HTTP 400.
 * @returns {Promise<string[]>} Teilmenge von ICON_FALLBACK_ORDER in dieser Reihenfolge.
 */
function probeIconCoverage(lat, lon) {
    const key = `${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
    if (iconCoverageCache?.key === key && Date.now() - iconCoverageCache.at < ICON_COVERAGE_CACHE_MS) {
        return iconCoverageCache.promise;
    }
    const promise = Promise.all(ICON_FALLBACK_ORDER.map(async (model) => {
        try {
            await fetchJsonFromServers(
                ICON_SERVERS[model],
                `/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m&models=${model}&forecast_days=2`,
                { timeoutMs: MODEL_CHECK_TIMEOUT_MS, validate: (d) => hasValuesFromNow(d.hourly, 'temperature_2m') }
            );
            return model;
        } catch {
            return null;
        }
    })).then((r) => r.filter(Boolean));
    iconCoverageCache = { key, at: Date.now(), promise };
    promise.then((models) => { if (!models.length && iconCoverageCache?.promise === promise) iconCoverageCache = null; });
    return promise;
}

const _modelLabel = (model) => model.replace(/_/g, ' ').toUpperCase();

/**
 * Zeigt das Ausweichmodell in der Modellauswahl an (ohne 'change'-Event: die
 * gespeicherte Einstellung bleibt, sodass nach der Erholung von api.open-meteo.com
 * wieder das gewünschte Modell geladen wird) und meldet den Wechsel.
 */
function _announceIconFallback(fromModel, toModel, load) {
    if (!load.isCurrent()) return;
    const select = document.getElementById('modelSelect');
    if (select) {
        if (![...select.options].some((o) => o.value === toModel)) {
            const option = document.createElement('option');
            option.value = toModel;
            option.textContent = _modelLabel(toModel);
            select.appendChild(option);
        }
        select.value = toModel;
    }
    load.state.modelFallbackFrom = fromModel;
    Utils.handleMessage(I18n.t('messages.public_api_icon_fallback', { from: _modelLabel(fromModel), to: _modelLabel(toModel) }));
}

/**
 * Lädt statt `failedModel` das feinste ICON-Modell, das den Ort abdeckt, als
 * Modelllevel-Daten von den ICON-Servern. Nur für Forecasts (kein historisches Pendant).
 * @returns {Promise<object>} weatherData
 * @throws {Error} name 'TimeoutError', wenn auch kein ICON-Modell lieferbar ist.
 */
async function _loadIconFallback(lat, lon, failedModel, load) {
    const candidates = (await probeIconCoverage(lat, lon)).filter((m) => m !== failedModel);
    for (const model of candidates) {
        try {
            const dataset = WEATHER_MODELS.API_MAP[model] || model;
            let runInit = null;
            let metaServer = null;
            try {
                const { meta, server } = await fetchIconRunMeta(model, dataset);
                runInit = meta.last_run_initialisation_time;
                metaServer = server;
            } catch { /* Fenster ab jetzt */ }
            const { startDateStr, endDateStr } = _forecastWindow(model, runInit);
            const data = await fetchModelLevelData(lat, lon, model, startDateStr, endDateStr, load.state);
            load.state.lastModelRun = Number.isFinite(runInit) ? _fmtRun(runInit) : 'N/A';
            load.state.lastDataSource = 'model-level';
            await _syncRunInfo(`https://${load.state.lastDataServer.host}`, metaServer, dataset, load.state);
            console.warn(`[weatherManager] ${failedModel} nicht ladbar (api.open-meteo.com), stattdessen ${model} vom ICON-Server.`);
            _announceIconFallback(failedModel, model, load);
            return data;
        } catch (e) {
            console.warn(`[weatherManager] ICON-Ausweichmodell ${model} nicht ladbar:`, e.message);
        }
    }
    throw Object.assign(new Error('api.open-meteo.com nicht erreichbar, kein ICON-Ausweichmodell verfügbar'), { name: 'TimeoutError' });
}

/**
 * Zentraler Einstiegspunkt zum Abrufen von Wetterdaten für einen Standort.
 * Orchestriert die Prüfung verfügbarer Modelle und den eigentlichen Datenabruf.
 * @param {number} lat - Die geographische Breite des Standorts.
 * @param {number} lng - Die geographische Länge des Standorts.
 * @param {string|null} [currentTime=null] - Ein optionaler ISO-Zeitstempel für historische Daten.
 * @param {string|null} [historicalDateOverride=null] - Erzwingt den Abruf historischer Daten für dieses
 *        Datum ('yyyy-MM-dd'), unabhängig davon, ob es heute oder in der Vergangenheit liegt. Wird von der
 *        Track-Ladefunktion genutzt, damit auch Tracks vom selben Tag historische Daten laden.
 * @returns {Promise<object|null>} Ein Promise, das zum 'hourly' Wetterdatenobjekt auflöst, oder null bei einem Fehler.
 */
export function fetchWeatherForLocation(lat, lng, currentTime = null, historicalDateOverride = null) {
    const id = ++latestLoadId;
    const load = { isCurrent: () => id === latestLoadId, state: {} };
    latestLoad = _loadWeather(lat, lng, currentTime, historicalDateOverride, load).then((weatherData) => {
        // Von einem neueren Abruf überholt: dessen Ergebnis liefern, das eigene verwerfen
        if (!load.isCurrent()) return latestLoad;
        if (weatherData) {
            Object.assign(AppState, load.state, { weatherData, weatherLoadedAt: Date.now() });
            AppState.cloudThresholds = analyzeCloudLayers(weatherData);
        }
        return weatherData;
    });
    return latestLoad;
}

/** Laufende Nummer und Ergebnis des jüngsten Abrufs (s. fetchWeatherForLocation). */
let latestLoadId = 0;
let latestLoad = null;

/**
 * @param {{isCurrent: function(): boolean, state: object}} load - Der Abruf. `state` sammelt die
 *        AppState-Felder, die zu den Daten gehören (Level, Modelllauf, Quelle ...). Sie werden erst
 *        zusammen mit dem Ergebnis übernommen, damit alte Daten nie mit neuen Leveln gezeichnet werden.
 * @private
 */
async function _loadWeather(lat, lng, currentTime, historicalDateOverride, load) {
    console.log('[weatherManager] Starting full weather fetch for location:', { lat, lng });

    // Ein neuer Wetterdaten-Abruf entwertet einen zuvor gesetzten manuellen QFE-Kalibrierungs-Offset
    // (der bezog sich auf den zuvor geladenen Modelllauf/Standort).
    Utils.clearQfeCalibration();
    load.state.modelFallbackFrom = null;

    // Gewünschtes Modell vor dem Neuaufbau der Auswahl merken (für den ICON-Ausweichfall)
    const wantedModel = document.getElementById('modelSelect')?.value || Settings.state.userSettings.model;

    // 1. Prüfen, welche Modelle verfügbar sind
    const { models: availableModels, degraded } = await checkAvailableModels(lat, lng);
    if (!load.isCurrent()) return null;
    // Ein importiertes Eigenes Profil bleibt wählbar, solange es geladen ist
    if (hasCustomProfile()) {
        availableModels.push(CUSTOM_PROFILE_MODEL_ID);
    }

    // 2. Ein Event auslösen, damit die UI sich aktualisieren kann
    // degraded: Liste ist ein Notbehelf (api.open-meteo.com ausgefallen) -- die UI darf
    // daraus keine gespeicherten Einstellungen (Ensemble-Auswahl) bereinigen.
    document.dispatchEvent(new CustomEvent('models:available', {
        detail: { availableModels, degraded }
    }));

    // api.open-meteo.com ausgefallen und das gewünschte Modell gibt es nur dort:
    // sichtbar auf das feinste ICON-Modell vom eigenen Server wechseln.
    if (degraded && WEATHER_MODELS.LIST.includes(wantedModel) && !availableModels.includes(wantedModel)) {
        const iconModel = ICON_FALLBACK_ORDER.find((m) => availableModels.includes(m));
        if (iconModel) _announceIconFallback(wantedModel, iconModel, load);
    }

    // 3. Die eigentlichen Wetterdaten für das aktuell ausgewählte Modell abrufen
    return fetchWeather(lat, lng, currentTime, historicalDateOverride, load);
}

/**
 * Sucht den Index in weatherData.time, der einem gegebenen ISO-Zeitstempel am nächsten liegt.
 * Normiert beide Strings auf "YYYY-MM-DDTHH" für modell-unabhängigen Vergleich.
 * @param {object} weatherData
 * @param {string} isoTime - ISO-Zeitstempel (mit oder ohne Z-Suffix)
 * @returns {number}
 */
export function findTimeIndex(weatherData, isoTime) {
    if (!weatherData?.time?.length || !isoTime) return 0;
    const toHour = (iso) => Date.parse(`${iso.substring(0, 13)}:00Z`); // "YYYY-MM-DDTHH", immer UTC
    const target = toHour(isoTime);
    let bestIndex = 0;
    let bestDiff = Infinity;
    weatherData.time.forEach((time, i) => {
        const diff = Math.abs(toHour(time) - target);
        if (diff < bestDiff) { bestDiff = diff; bestIndex = i; }
    });
    return bestIndex;
}

/**
 * Ermittelt den Slider-Index für den aktuellen UTC-Zeitpunkt in den geladenen Wetterdaten.
 * Funktioniert korrekt für beliebige Startzeiten (00Z Open-Meteo, 06Z/12Z/... Progtemp).
 * @param {object} weatherData - Das aktuelle weatherData-Objekt mit einem 'time'-Array.
 * @returns {number} Der Index des nächstgelegenen vergangenen oder gleichen Zeitschritts,
 *                   oder der letzte verfügbare Index falls alle Zeiten in der Vergangenheit liegen.
 */
export function findCurrentTimeIndex(weatherData) {
    if (!weatherData?.time?.length) return 0;
    // UTC-Stunde als String "YYYY-MM-DDTHH" aufbauen — kein Date-Parsing nötig.
    // Funktioniert für Open-Meteo ("2026-04-08T12:00", kein Z) und Sounding ("2026-04-08T12:00Z")
    // gleichermaßen, da ISO-Timestamps lexikografisch sortierbar sind.
    const now = new Date();
    const nowPrefix =
        now.getUTCFullYear() + '-' +
        String(now.getUTCMonth() + 1).padStart(2, '0') + '-' +
        String(now.getUTCDate()).padStart(2, '0') + 'T' +
        String(now.getUTCHours()).padStart(2, '0');
    let bestIndex = 0;
    for (let i = 0; i < weatherData.time.length; i++) {
        if (weatherData.time[i].substring(0, 13) <= nowPrefix) bestIndex = i;
        else break;
    }
    return bestIndex;
}

/**
 * Interpoliert die Roh-Wetterdaten für einen bestimmten Zeitpunkt, um eine detaillierte,
 * höhenabhängige Wettertabelle zu erstellen.
 * HINWEIS (ToDo): Diese Funktion ist stark vom globalen `AppState` abhängig. Zukünftig
 * könnte sie so umgestaltet werden, dass sie alle benötigten Daten als Parameter erhält.
 * @param {number} sliderIndex - Der Index des Zeitschiebereglers.
 * @returns {object[]} Ein Array von Objekten mit den Wetterdaten für jede Höhenstufe.
 */
export function interpolateWeatherData(weatherData, sliderIndex, interpStep, baseHeight, heightUnit) {
    if (!weatherData || !weatherData.time || sliderIndex >= weatherData.time.length) {
        console.warn('No weather data provided or index out of bounds for interpolation');
        return [];
    }

    const currentThresholds = AppState.cloudThresholds[sliderIndex];
    if (!currentThresholds) {
        console.warn(`[DIAG2] No cloudThresholds at index ${sliderIndex}, total=${AppState.cloudThresholds.length}, weatherData.time.length=${weatherData.time.length}, time=${weatherData.time[sliderIndex]}`);
        AppState.cloudThresholds = analyzeCloudLayers(weatherData);
        if (!AppState.cloudThresholds[sliderIndex]) {
            console.error('Cloud threshold analysis failed. Cannot interpolate weather data.');
            return [];
        }
    }

    const allPressureLevels = AppState.customPressureLevels || STANDARD_PRESSURE_LEVELS;

    // Filtere Drucklevel nur, wenn ALLE benötigten Daten für diesen Level vorhanden sind.
    let validPressureLevels = allPressureLevels.filter(hPa => {
        const height = weatherData[`geopotential_height_${hPa}hPa`]?.[sliderIndex];
        // temp und rh werden für die Validierung nicht mehr benötigt
        const speed = weatherData[`wind_speed_${hPa}hPa`]?.[sliderIndex];
        const dir = weatherData[`wind_direction_${hPa}hPa`]?.[sliderIndex];

        // Es werden nur noch die für die Sprungberechnung kritischen Werte geprüft.
        return [height, speed, dir].every(val => val != null);
    });

    // DIAGNOSE: Zeige für Sounding-Daten bei < 2 valid levels was fehlt
    if (validPressureLevels.length < 2 && AppState.customPressureLevels) {
        const sample = allPressureLevels.slice(0, 5);
        console.error(`[interpolate] DIAG sliderIndex=${sliderIndex} validLevels=${validPressureLevels.length}/${allPressureLevels.length} baseHeight=${baseHeight} time=${weatherData.time[sliderIndex]}`);
        sample.forEach(hPa => {
            const h = weatherData[`geopotential_height_${hPa}hPa`]?.[sliderIndex];
            const s = weatherData[`wind_speed_${hPa}hPa`]?.[sliderIndex];
            const d = weatherData[`wind_direction_${hPa}hPa`]?.[sliderIndex];
            console.error(`  key${hPa}: height=${h} speed=${s} dir=${d}`);
        });
    }

    const ccPressureLevels = allPressureLevels.filter(hPa => {
        const height = weatherData[`geopotential_height_${hPa}hPa`]?.[sliderIndex];
        const cc = weatherData[`cloud_cover_${hPa}hPa`]?.[sliderIndex];
        return height != null && cc != null;
    });

    const ccHeightData = ccPressureLevels.map(hPa => weatherData[`geopotential_height_${hPa}hPa`][sliderIndex]);
    const ccValueData = ccPressureLevels.map(hPa => weatherData[`cloud_cover_${hPa}hPa`][sliderIndex]);

    if (validPressureLevels.length < 2) {
        console.warn('Insufficient valid pressure level data for interpolation:', validPressureLevels);
        return [];
    }

    // Sammle die Daten der validen Drucklevel
    let heightData = validPressureLevels.map(hPa => weatherData[`geopotential_height_${hPa}hPa`][sliderIndex]);
    let tempData = validPressureLevels.map(hPa => weatherData[`temperature_${hPa}hPa`][sliderIndex]);
    let rhData = validPressureLevels.map(hPa => weatherData[`relative_humidity_${hPa}hPa`][sliderIndex]);
    let ccData = validPressureLevels.map(hPa => weatherData[`cloud_cover_${hPa}hPa`]?.[sliderIndex]);
    let spdData = validPressureLevels.map(hPa => weatherData[`wind_speed_${hPa}hPa`][sliderIndex]);
    let dirData = validPressureLevels.map(hPa => weatherData[`wind_direction_${hPa}hPa`][sliderIndex]);

    // Deduplizierung: Einträge entfernen, wo die Höhe nicht streng monoton steigt.
    // Zwei gleiche Höhen führten in linearInterpolate zu einer Division durch 0.
    {
        const toKeep = heightData.map((h, i) => i === 0 || h > heightData[i - 1]);
        if (toKeep.includes(false)) {
            const filt = (arr) => arr.filter((_, i) => toKeep[i]);
            heightData        = filt(heightData);
            validPressureLevels = filt(validPressureLevels);
            tempData          = filt(tempData);
            rhData            = filt(rhData);
            ccData            = filt(ccData);
            spdData           = filt(spdData);
            dirData           = filt(dirData);
        }
    }

    // Füge Bodendaten hinzu, um die Interpolation nach unten hin zu verbessern.
    // Modelllevel-Daten sind geländefolgend (s. modelLevelManager.js): das untere Ende der
    // Säule ist der Modellgrund, dazu passt der Modell-Bodendruck. surface_pressure gilt
    // dagegen für die DEM-Höhe (QFE am DIP) und bleibt der Fallback.
    const surfacePressure = weatherData.surface_pressure_model?.[sliderIndex] ?? weatherData.surface_pressure[sliderIndex];
    if (surfacePressure === null || surfacePressure === undefined) {
        console.warn('Surface pressure missing');
        return [];
    }

    // Tatsächlicher Druck eines Levels zu dieser Stunde. Bei nativen Leveln (Modelllevel, Progtemp) ist
    // der Schlüssel nur der gerundete Wert des ersten Zeitschritts, bei Druckflächen der Druck selbst.
    const pressureOf = (key) => weatherData[`pressure_${key}hPa`]?.[sliderIndex] ?? key;

    // Der Bodenpunkt (s. u.) wird unten angefügt. Level, die trotzdem auf oder unter der Geländehöhe
    // liegen (Modellgrund tiefer als das Gelände am DIP), machten die Höhen nicht-monoton und
    // führten zu extrapolierten Fantasiewinden.
    if (surfacePressure > Math.max(...validPressureLevels.map(pressureOf)) && heightData.some(h => h <= baseHeight)) {
        const aboveGround = heightData.map(h => h > baseHeight);
        const filt = (arr) => arr.filter((_, i) => aboveGround[i]);
        validPressureLevels = filt(validPressureLevels);
        if (validPressureLevels.length === 0) {
            console.warn('No pressure levels above ground at the DIP');
            return [];
        }
        tempData   = filt(tempData);
        rhData     = filt(rhData);
        ccData     = filt(ccData);
        spdData    = filt(spdData);
        dirData    = filt(dirData);
        heightData = filt(heightData);
    }

    const pressures = validPressureLevels.map(pressureOf);

    let uComponents = spdData.map((spd, i) => -spd * Math.sin(dirData[i] * Math.PI / 180));
    let vComponents = spdData.map((spd, i) => -spd * Math.cos(dirData[i] * Math.PI / 180));

    // Unterstes Level (Höhen und Drücke sind von unten nach oben sortiert)
    const pLowest = pressures[0];
    const hLowest = heightData[0];
    const tempLowest = tempData[0];
    const rhLowest = rhData[0];
    if (surfacePressure > pLowest && Number.isFinite(hLowest)) {
        const interpStepInMeters = heightUnit === 'ft' ? interpStep * CONVERSIONS.FEET_TO_METERS : interpStep;
        const stepsBetween = Math.floor((hLowest - baseHeight) / interpStepInMeters);

        const uSurface = -weatherData.wind_speed_10m[sliderIndex] * Math.sin(weatherData.wind_direction_10m[sliderIndex] * Math.PI / 180);
        const vSurface = -weatherData.wind_speed_10m[sliderIndex] * Math.cos(weatherData.wind_direction_10m[sliderIndex] * Math.PI / 180);
        const uLowest = uComponents[0];
        const vLowest = vComponents[0];

        for (let i = stepsBetween - 1; i >= 1; i--) {
            const h = baseHeight + i * interpStepInMeters;
            if (h >= hLowest) continue;
            const fraction = (h - baseHeight) / (hLowest - baseHeight);
            const logPSurface = Math.log(surfacePressure);
            const logPLowest = Math.log(pLowest);
            const logP = logPSurface + fraction * (logPLowest - logPSurface);
            const p = Math.exp(logP);

            const logHeight = Math.log(h - baseHeight + 1);
            const logH0 = Math.log(1);
            const logH1 = Math.log(hLowest - baseHeight);
            const u = Utils.linearInterpolate([logH0, logH1], [uSurface, uLowest], logHeight);
            const v = Utils.linearInterpolate([logH0, logH1], [vSurface, vLowest], logHeight);
            const spd = Utils.windSpeed(u, v);
            const dir = Utils.windDirection(u, v);

            heightData.unshift(h);
            pressures.unshift(p);
            tempData.unshift(Utils.linearInterpolate([baseHeight, hLowest], [weatherData.temperature_2m[sliderIndex], tempLowest], h));
            rhData.unshift(Utils.linearInterpolate([baseHeight, hLowest], [weatherData.relative_humidity_2m[sliderIndex], rhLowest], h));
            spdData.unshift(spd);
            dirData.unshift(dir);
            uComponents.unshift(u);
            vComponents.unshift(v);
        }

        heightData.unshift(baseHeight);
        pressures.unshift(surfacePressure);
        tempData.unshift(weatherData.temperature_2m[sliderIndex]);
        rhData.unshift(weatherData.relative_humidity_2m[sliderIndex]);
        spdData.unshift(weatherData.wind_speed_10m[sliderIndex]);
        dirData.unshift(weatherData.wind_direction_10m[sliderIndex]);
        uComponents.unshift(uSurface);
        vComponents.unshift(vSurface);
    }

    const minPressureIndex = pressures.indexOf(Math.min(...pressures));
    const maxHeightASL = heightData[minPressureIndex];
    const maxHeightAGL = maxHeightASL - baseHeight;
    if (maxHeightAGL <= 0 || isNaN(maxHeightAGL)) {
        console.warn(`[DIAG3] Invalid maxHeight at sliderIndex=${sliderIndex} time=${weatherData.time[sliderIndex]}: maxHeightASL=${maxHeightASL} baseHeight=${baseHeight} minPressure=${pressures[minPressureIndex]} validLevels=${pressures.length} heightData[0]=${heightData[0]} heightData.last=${heightData[heightData.length-1]}`);
        return [];
    }

    const maxHeightInUnit = heightUnit === 'ft' ? maxHeightAGL * CONVERSIONS.METERS_TO_FEET : maxHeightAGL;
    const steps = Math.floor(maxHeightInUnit / interpStep);
    const heightsInUnit = Array.from({ length: steps + 1 }, (_, i) => i * interpStep);

    const interpolatedData = [];
    heightsInUnit.forEach(height => {
        const heightAGLInMeters = heightUnit === 'ft' ? height * CONVERSIONS.FEET_TO_METERS : height;
        const heightASLInMeters = baseHeight + heightAGLInMeters;

        let dataPoint;

        let cc = 0; // Standardwert ist 0
        if (ccHeightData.length > 0) {
            // Finde den Index des nächstgelegenen realen Datenpunktes
            let closestPressureLevelIndex = 0;
            let minDistance = Infinity;

            ccHeightData.forEach((h, index) => {
                const distance = Math.abs(heightASLInMeters - h);
                if (distance < minDistance) {
                    minDistance = distance;
                    closestPressureLevelIndex = index;
                }
            });
            cc = ccValueData[closestPressureLevelIndex]; // Weise den Wert zu
        }

        if (heightAGLInMeters === 0) {
            let surfaceCloudCover = 'N/A';
            // Am Boden gibt es keine Bewölkungsangabe: Wert des untersten
            // Levels mit Bewölkung übernehmen (bei Modellleveln nur ~10–20 m über Grund).
            if (ccHeightData.length > 0) {
                const lowestCcIndex = ccHeightData.indexOf(Math.min(...ccHeightData));
                const lowestCc = ccValueData[lowestCcIndex];
                if (Number.isFinite(lowestCc)) surfaceCloudCover = Number(lowestCc.toFixed(0));
            }

            dataPoint = {
                height: heightASLInMeters,
                pressure: surfacePressure,
                temp: weatherData.temperature_2m[sliderIndex],
                rh: weatherData.relative_humidity_2m[sliderIndex],
                cc: surfaceCloudCover,
                spd: weatherData.wind_speed_10m[sliderIndex],
                dir: weatherData.wind_direction_10m[sliderIndex],
                dew: Utils.calculateDewpoint(weatherData.temperature_2m[sliderIndex], weatherData.relative_humidity_2m[sliderIndex])
            };
        } else {
            const pressure = Utils.interpolatePressure(heightASLInMeters, pressures, heightData);
            const windComponents = Utils.interpolateWindAtAltitude(heightASLInMeters, pressures, heightData, uComponents, vComponents);
            const spd = Utils.windSpeed(windComponents.u, windComponents.v);
            const dir = Utils.windDirection(windComponents.u, windComponents.v);
            const temp = Utils.linearInterpolate(heightData, tempData, heightASLInMeters);
            const rh = Utils.linearInterpolate(heightData, rhData, heightASLInMeters);
            const dew = Utils.calculateDewpoint(temp, rh);

            dataPoint = {
                height: heightASLInMeters,
                pressure: Number.isFinite(pressure) ? Number(pressure.toFixed(1)) : 'N/A',
                temp: Number.isFinite(temp) ? Number(temp.toFixed(1)) : 'N/A',
                rh: Number.isFinite(rh) ? Number(rh.toFixed(0)) : 'N/A',
                cc: Number.isFinite(cc) ? Number(cc.toFixed(0)) : 'N/A',
                spd: Number.isFinite(spd) ? Number(spd.toFixed(1)) : 'N/A',
                dir: Number.isFinite(dir) ? Number(dir.toFixed(0)) : 'N/A',
                dew: Number.isFinite(dew) ? Number(dew.toFixed(1)) : 'N/A'
            };
        }

        if (Number.isFinite(dataPoint.temp) && Number.isFinite(dataPoint.rh)) {
            const temp = dataPoint.temp;
            const rh = dataPoint.rh;
            let rhThreshold;

            const groundTemp = weatherData.temperature_2m[sliderIndex];

            // Bestimme das Stockwerk und den passenden Schwellenwert
            if (groundTemp <= 0) { // Sonderfall Kaltluft
                if (heightAGLInMeters <= 2000) {
                    rhThreshold = currentThresholds.low;
                } else if (temp > -30) {
                    rhThreshold = currentThresholds.mid;
                } else {
                    rhThreshold = currentThresholds.high;
                }
            } else { // Normalfall
                if (temp > 0) {
                    rhThreshold = currentThresholds.low;
                } else if (temp > -30) {
                    rhThreshold = currentThresholds.mid;
                } else {
                    rhThreshold = currentThresholds.high;
                }
            }

            // Finale Entscheidung: Wolke ja oder nein?
            if (rh < rhThreshold) {
                dataPoint.cc = 0; // Setze Bedeckung auf 0, wenn die Luft zu trocken ist.
            }
        }

        dataPoint.displayHeight = height;
        interpolatedData.push(dataPoint);
    });

    return interpolatedData;
}

// ===================================================================
// 2. Interne API-Kommunikation
// ===================================================================

/**
 * Stellt die eigentliche API-Anfrage an Open-Meteo, um die Roh-Wetterdaten abzurufen.
 * Erstellt die korrekte URL für entweder eine Vorhersage oder eine historische Anfrage,
 * basierend auf dem übergebenen Zeitstempel und dem ausgewählten Wettermodell.
 * @param {number} lat - Die geographische Breite.
 * @param {number} lon - Die geographische Länge.
 * @param {string|null} [currentTime=null] - Ein optionaler ISO-Zeitstempel.
 * @returns {Promise<object|null>} Das 'hourly' Objekt aus der API-Antwort oder null bei einem Fehler.
 * @private
 */
async function fetchWeather(lat, lon, currentTime, historicalDateOverride, load) {
    const { state } = load;
    // Sende ein Event, damit die UI den Lade-Spinner anzeigen kann
    // Nachricht ist nun übersetzt
    document.dispatchEvent(new CustomEvent('loading:start', { detail: { message: I18n.t('common.fetching_weather') } }));

    try {
        const selectedModelValue = document.getElementById('modelSelect')?.value || Settings.defaultSettings.model;

        if (!selectedModelValue) {
            throw new Error(I18n.t('messages.no_model_selected'));
        }

        // Eigenes Profil abfangen: importierte Daten statt Modelldaten (nichts wird gemischt)
        if (selectedModelValue === CUSTOM_PROFILE_MODEL_ID) {
            // Geländehöhe des neuen DIP: AppState.lastAltitude kann noch zum vorigen gehören
            return getCustomProfileWeatherData(await fetchDemElevation(lat, lon) ?? AppState.lastAltitude, state);
        }

        // Level der zuvor geladenen Daten (Modelllevel, Progtemp, eigenes Profil) verwerfen
        state.customPressureLevels = null;

        const modelMap = WEATHER_MODELS.API_MAP;
        const modelApiIdentifierForMeta = modelMap[selectedModelValue] || selectedModelValue;

        let isHistorical = false;
        let startDateStr, endDateStr;
        let metaServer = null; // Server, von dem AppState.lastModelRun stammt
        const today = DateTime.utc().startOf('day');
        let targetDateForAPI = null;

        if (historicalDateOverride) {
            // Track-Fall: Für das Track-Datum werden immer historische Daten geladen – auch wenn der
            // Track vom selben Tag stammt. Die historical-forecast-API liefert für heute bereits den
            // vollen Tag (Analyse + Kurzfrist), daher ist das auch für taggleiche Sprünge korrekt.
            const overrideDate = DateTime.fromISO(historicalDateOverride, { zone: 'utc' }).startOf('day');
            if (overrideDate.isValid && overrideDate <= today) {
                isHistorical = true;
                targetDateForAPI = overrideDate;
            }
        } else if (currentTime) {
            let parsedTime = DateTime.fromISO(currentTime, { zone: 'utc' });
            if (parsedTime.isValid) {
                targetDateForAPI = parsedTime.startOf('day');
                if (targetDateForAPI < today) isHistorical = true;
            }
        } else {
            const pickerDate = document.getElementById('historicalDatePicker')?.value;
            if (pickerDate) {
                let parsedPickerDate = DateTime.fromISO(pickerDate, { zone: 'utc' }).startOf('day');
                if (parsedPickerDate < today) {
                    isHistorical = true;
                    targetDateForAPI = parsedPickerDate;
                }
            }
        }

        let baseUrl = API_URLS.FORECAST;
        if (isHistorical && targetDateForAPI) {
            baseUrl = API_URLS.HISTORICAL;
            startDateStr = endDateStr = targetDateForAPI.toFormat('yyyy-MM-dd');
            state.lastModelRun = I18n.t('messages.historical_data_label');
        } else {
            // Normale Forecast-Logik zur Bestimmung des Zeitfensters
            let runInit = null;
            try {
                // ICON-Modelle: meta.json bevorzugt von den ICON-Servern (open-meteo.wetterheidi.de
                // zuerst), sonst und für alle anderen Modelle von der öffentlichen Instanz.
                // Kurzer Timeout: hängt die öffentliche Instanz, merkt fetchJsonFromServers sie als
                // ausgefallen vor, und unten wird ohne weiteres Warten auf ICON ausgewichen.
                let metaData = null;
                if (MODEL_LEVEL_ELIGIBLE.includes(selectedModelValue)) {
                    try {
                        ({ meta: metaData, server: metaServer } = await fetchIconRunMeta(selectedModelValue, modelApiIdentifierForMeta));
                    } catch { /* öffentliche Instanz unten */ }
                }
                if (!metaData) {
                    ({ data: metaData, server: metaServer } = await fetchJsonFromServers([OM_PUBLIC], `/data/${modelApiIdentifierForMeta}/static/meta.json`, { timeoutMs: 10000 }));
                }
                runInit = metaData.last_run_initialisation_time;
                state.lastModelRun = _fmtRun(runInit);
            } catch (e) {
                state.lastModelRun = "N/A";
            }
            ({ startDateStr, endDateStr } = _forecastWindow(selectedModelValue, runInit, true));
        }

        // Für ICON-D2/EU/GLOBAL zuerst hochaufgelöste native Modelllevel-Daten von den
        // Modelllevel-Servern versuchen (primär open-meteo.wetterheidi.de, s. modelLevelManager) (mehr vertikale Auflösung als die 13 Standard-Drucklevel unten).
        // Nur für Forecast-Anfragen (die Modelllevel-Server bieten kein historisches Pendant).
        // Bei jedem Fehler (Netzwerk, Standort außerhalb der Server-Bbox, ...) automatischer
        // Fallback: zuerst ein aktuelles Progtemp in der Nähe (gleiche vertikale Auflösung,
        // anderer Rechner), sonst die Pressure-Level-Logik weiter unten.
        if (!isHistorical && MODEL_LEVEL_ELIGIBLE.includes(selectedModelValue)) {
            try {
                // Volles Modellfenster anfragen; liefert ein Server kürzer (z. B. der alte
                // ICON-Global-Sonderserver nur ~36 h), schneidet fetchModelLevelData das leere Ende ab.
                const levelData = await fetchModelLevelData(lat, lon, selectedModelValue, startDateStr, endDateStr, state);
                state.lastDataSource = 'model-level';
                // Modelllauf vom tatsächlich liefernden Server anzeigen (ein Fallback-Server
                // kann einen anderen Lauf geladen haben).
                await _syncRunInfo(`https://${state.lastDataServer.host}`, metaServer, modelApiIdentifierForMeta, state);
                return levelData;
            } catch (e) {
                console.warn(`[weatherManager] Modelllevel-Daten für ${selectedModelValue} nicht verfügbar, Fallback auf Progtemp bzw. Pressure-Level:`, e.message);
                state.customPressureLevels = null;
                try {
                    const soundingData = await fetchSoundingFallback(lat, lon, selectedModelValue, currentTime, state);
                    if (load.isCurrent()) Utils.handleMessage(I18n.t('messages.sounding_fallback', {
                        run: state.lastModelRun,
                        until: `${soundingData.time.at(-1).replace('T', ' ')}Z`,
                    }));
                    return soundingData;
                } catch (soundingError) {
                    console.warn('[weatherManager] Kein Progtemp als Ersatz:', soundingError.message);
                    state.customPressureLevels = null;
                }
            }
        }

        // Druckflächen gibt es nur von der öffentlichen Instanz. Ist sie als ausgefallen
        // vorgemerkt, gar nicht erst anfragen, sondern auf ICON vom eigenen Server ausweichen.
        if (!isHistorical && isPublicUnreachable()) {
            return await _loadIconFallback(lat, lon, selectedModelValue, load);
        }

        state.lastDataSource = 'pressure-level';
        state.lastDataServer = { host: new URL(baseUrl).host, fallback: false };
        state.lastOrography = null;
        // Druckflächen kommen von der öffentlichen Instanz -- Modelllauf ggf. von dort nachziehen.
        if (!isHistorical) await _syncRunInfo(OM_PUBLIC, metaServer, modelApiIdentifierForMeta, state);

        const hourlyParams = "surface_pressure,temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility,weather_code,cloud_cover_low,cloud_cover_mid,cloud_cover_high,temperature_1000hPa,relative_humidity_1000hPa,wind_speed_1000hPa,wind_direction_1000hPa,geopotential_height_1000hPa,cloud_cover_1000hPa,temperature_950hPa,relative_humidity_950hPa,wind_speed_950hPa,wind_direction_950hPa,geopotential_height_950hPa,cloud_cover_950hPa,temperature_925hPa,relative_humidity_925hPa,wind_speed_925hPa,wind_direction_925hPa,geopotential_height_925hPa,cloud_cover_925hPa,temperature_900hPa,relative_humidity_900hPa,wind_speed_900hPa,wind_direction_900hPa,geopotential_height_900hPa,cloud_cover_900hPa,temperature_850hPa,relative_humidity_850hPa,wind_speed_850hPa,wind_direction_850hPa,geopotential_height_850hPa,cloud_cover_850hPa,temperature_800hPa,relative_humidity_800hPa,wind_speed_800hPa,wind_direction_800hPa,geopotential_height_800hPa,cloud_cover_800hPa,temperature_700hPa,relative_humidity_700hPa,wind_speed_700hPa,wind_direction_700hPa,geopotential_height_700hPa,cloud_cover_700hPa,temperature_600hPa,relative_humidity_600hPa,wind_speed_600hPa,wind_direction_600hPa,geopotential_height_600hPa,cloud_cover_600hPa,temperature_500hPa,relative_humidity_500hPa,wind_speed_500hPa,wind_direction_500hPa,geopotential_height_500hPa,cloud_cover_500hPa,temperature_400hPa,relative_humidity_400hPa,wind_speed_400hPa,wind_direction_400hPa,geopotential_height_400hPa,cloud_cover_400hPa,temperature_300hPa,relative_humidity_300hPa,wind_speed_300hPa,wind_direction_300hPa,geopotential_height_300hPa,cloud_cover_300hPa,temperature_250hPa,relative_humidity_250hPa,wind_speed_250hPa,wind_direction_250hPa,geopotential_height_250hPa,cloud_cover_250hPa,temperature_200hPa,relative_humidity_200hPa,wind_speed_200hPa,wind_direction_200hPa,geopotential_height_200hPa,cloud_cover_200hPa";
        const url = `${baseUrl}?latitude=${lat}&longitude=${lon}&hourly=${hourlyParams}&models=${selectedModelValue}&start_date=${startDateStr}&end_date=${endDateStr}`;
        let response;
        try {
            response = await fetch(url, { signal: AbortSignal.timeout(30000) });
        } catch (e) {
            // Hängt/fehlt die öffentliche Instanz: vormerken und auf ICON ausweichen
            if (!isHistorical && isNetworkError(e)) {
                markPublicUnreachable();
                return await _loadIconFallback(lat, lon, selectedModelValue, load);
            }
            throw e;
        }
        if (!isHistorical) markPublicReachable();
        if (!response.ok) {
            // Überlastet (5xx) oder Rate-Limit (429): ICON vom eigenen Server ist davon unberührt
            if (!isHistorical && (response.status === 429 || response.status >= 500)) {
                try {
                    return await _loadIconFallback(lat, lon, selectedModelValue, load);
                } catch { /* ursprünglichen Fehler unten melden */ }
            }
            if (response.status === 429) {
                throw new Error(I18n.t('messages.api_limit_reached'));
            }
            let errorDetail = '';
            try {
                const errData = await response.json();
                if (errData.reason) errorDetail = `: ${errData.reason}`;
            } catch {}
            throw new Error(I18n.t('messages.api_http_error', { status: response.status }) + errorDetail);
        }
        const data = await response.json();
        // Leere Stunden am Ende (Modell liefert kürzer als end_date) abschneiden
        const hourly = trimTrailingEmptyHours(data.hourly);
        if (!hourly || !hourly.time || !hourly.time.length) throw new Error(I18n.t('messages.hourly_data_missing'));
        return hourly;

    } catch (error) {
        console.error("[fetchWeather] Error:", error);
        if (!load.isCurrent()) return null;
        let userMessage;
        if (error.name === 'TimeoutError' || error.name === 'AbortError') {
            userMessage = I18n.t('messages.api_timeout');
        } else {
            userMessage = `${I18n.t('messages.weather_fetch_error')} (${error.message})`;
        }
        Utils.handleError(userMessage);
        return null;
    } finally {
        // Sende ein Event, damit die UI den Lade-Spinner ausblenden kann
        if (load.isCurrent()) document.dispatchEvent(new CustomEvent('loading:stop'));
    }
}

/** Timeout je Testanfrage in checkAvailableModels. Hängt api.open-meteo.com, soll der Start nicht minutenlang blockieren. */
const MODEL_CHECK_TIMEOUT_MS = 8000;

/**
 * Überprüft dynamisch, welche der vordefinierten Wettermodelle für die gegebenen
 * Koordinaten verfügbar sind, indem es für jedes Modell eine Testanfrage sendet.
 * Die Anfragen laufen parallel und mit Timeout. Ist api.open-meteo.com nicht
 * erreichbar (keine einzige Anfrage beantwortet, oder als ausgefallen vorgemerkt),
 * werden stattdessen die ICON-Modelle angeboten, die der eigene ICON-Server für den
 * Ort liefert (degraded = true); liefert auch der nichts, zumindest das aktuell
 * gewählte Modell.
 * @param {number} lat - Die geographische Breite.
 * @param {number} lon - Die geographische Länge.
 * @returns {Promise<{models: string[], degraded: boolean}>} Verfügbare Modelle (Reihenfolge wie WEATHER_MODELS.LIST).
 */
async function checkAvailableModels(lat, lon) {
    // Als ausgefallen vorgemerkt: nicht erneut 15 hängende Anfragen abwarten
    if (isPublicUnreachable()) return _degradedModelList(lat, lon);

    const results = await Promise.all(WEATHER_MODELS.LIST.map(async (model) => {
        try {
            const response = await fetch(
                `${API_URLS.FORECAST}?latitude=${lat}&longitude=${lon}&hourly=temperature_2m&models=${model}`,
                { signal: AbortSignal.timeout(MODEL_CHECK_TIMEOUT_MS) }
            );
            if (response.ok) {
                const data = await response.json();
                const available = !!(data.hourly && data.hourly.temperature_2m && data.hourly.temperature_2m.some(t => t !== null));
                return { model, answered: true, available };
            }
            if (response.status === 429) {
                // Spezifische Warnung für diesen Fall in der Konsole (bleibt meist englisch für Devs)
                console.warn(`API-Limit beim Prüfen von Modell '${model}' erreicht.`);
                // Rate-Limit zählt nicht als Antwort zur Verfügbarkeit
                return { model, answered: false, available: false };
            }
            console.warn(`Modell '${model}' ist nicht verfügbar (Server-Antwort: ${response.status})`);
            return { model, answered: true, available: false };
        } catch (e) {
            // Netzwerkfehler oder Timeout
            console.error(`Netzwerkfehler beim Abruf von Modell '${model}':`, e);
            return { model, answered: false, available: false, networkError: true };
        }
    }));

    if (results.some(r => r.answered)) {
        markPublicReachable();
        return { models: results.filter(r => r.available).map(r => r.model), degraded: false };
    }
    if (results.some(r => r.networkError)) markPublicUnreachable();
    return _degradedModelList(lat, lon);
}

/** Modellliste bei ausgefallener öffentlicher Instanz: ICON-Modelle vom eigenen Server. */
async function _degradedModelList(lat, lon) {
    const iconModels = await probeIconCoverage(lat, lon);
    console.warn(`[checkAvailableModels] api.open-meteo.com nicht erreichbar, biete ICON vom eigenen Server an: ${iconModels.join(', ') || '–'}`);
    if (iconModels.length) {
        return { models: WEATHER_MODELS.LIST.filter(m => iconModels.includes(m)), degraded: true };
    }
    // Auch der ICON-Server liefert nichts (z. B. offline): Auswahl nicht leeren.
    const currentModel = Settings.state.userSettings.model;
    return { models: WEATHER_MODELS.LIST.includes(currentModel) ? [currentModel] : [], degraded: true };
}

/**
 * Überprüft die stündlichen Wetterdaten auf Überschreitungen der Alarm-Grenzwerte.
 * @param {object} weatherData - Das 'hourly' Objekt aus der API-Antwort.
 * @returns {{highWinds: number[], highGusts: number[], thunderstorms: number[], cloudAlerts: number[]}} Ein Objekt mit Arrays von Indizes, an denen die Grenzwerte überschritten wurden.
 */
export function checkWeatherAlerts(weatherData) {
    const windConfig = Settings.state.userSettings.alerts.wind;
    const gustConfig = Settings.state.userSettings.alerts.gust;
    const thunderstormConfig = Settings.state.userSettings.alerts.thunderstorm;
    const cloudsConfig = Settings.state.userSettings.alerts.clouds;

    // Detailliertes Logging der aktuellen Alert-Einstellungen
    console.log('[checkWeatherAlerts] Current Alert Settings:', { windConfig, gustConfig, thunderstormConfig, cloudsConfig });

    if (!weatherData || !weatherData.time) {
        console.log('[checkWeatherAlerts] No weather data or time array found.');
        return { highWinds: [], highGusts: [], thunderstorms: [], cloudAlerts: [] };
    }

    const highWinds = [], highGusts = [], thunderstorms = [], cloudAlerts = [];
    const categoryOrder = { 'FEW': 1, 'SCT': 2, 'BKN': 3, 'OVC': 4 };
    const alertCoverThreshold = categoryOrder[cloudsConfig.cover] || 3; // Fallback auf BKN

    // Hilfsfunktion
    const getMetarCategory = (cc) => {
        if (cc === null || cc === undefined || isNaN(cc)) return null;
        if (cc <= 5) return null;
        if (cc <= 25) return 'FEW';
        if (cc <= 50) return 'SCT';
        if (cc <= 87) return 'BKN';
        return 'OVC';
    };

    console.log(`[checkWeatherAlerts] Checking ${weatherData.time.length} time steps...`);

    for (let i = 0; i < weatherData.time.length; i++) {
        const timeStr = weatherData.time[i];
        const windSpeed_kmh = weatherData.wind_speed_10m[i];
        const gustSpeed_kmh = weatherData.wind_gusts_10m[i];
        const weatherCode = weatherData.weather_code[i];

        // --- Wind Alert Logging ---
        if (windConfig.enabled && windSpeed_kmh !== null && !isNaN(windSpeed_kmh)) {
            const windSpeed_kt = Utils.convertWind(windSpeed_kmh, 'kt', 'km/h');
            if (windSpeed_kt > windConfig.threshold) {
                highWinds.push(i);
                console.log(`[checkWeatherAlerts] Wind Alert triggered at index ${i} (${timeStr}): Speed ${windSpeed_kt.toFixed(1)} kt > Threshold ${windConfig.threshold} kt`);
            }
        }

        // --- Gust Alert Logging ---
        if (gustConfig.enabled && gustSpeed_kmh !== null && !isNaN(gustSpeed_kmh)) {
            const gustSpeed_kt = Utils.convertWind(gustSpeed_kmh, 'kt', 'km/h');
            if (gustSpeed_kt > gustConfig.threshold) {
                highGusts.push(i);
                console.log(`[checkWeatherAlerts] Gust Alert triggered at index ${i} (${timeStr}): Gust ${gustSpeed_kt.toFixed(1)} kt > Threshold ${gustConfig.threshold} kt`);
            }
        }

        // --- Thunderstorm Alert Logging ---
        if (thunderstormConfig.enabled && weatherCode !== null && !isNaN(weatherCode)) {
            if (THUNDERSTORM_CODES.includes(weatherCode)) {
                thunderstorms.push(i);
                console.log(`[checkWeatherAlerts] Thunderstorm Alert triggered at index ${i} (${timeStr}): Code ${weatherCode}`);
            }
        }

        // --- Cloud Alert Logging ---
        if (cloudsConfig.enabled) {
            // Hole interpolierte Daten NUR für diese Stunde, um Performance zu sparen
            const interpolatedHourData = interpolateWeatherData(weatherData, i, 500, Math.round(AppState.lastAltitude), 'm');
            let cloudAlertTriggeredForHour = false; // Flag für diese Stunde

            for (const point of interpolatedHourData) {
                const pointCategory = getMetarCategory(point.cc);
                if (!pointCategory) continue; // Überspringen, wenn keine signifikante Bewölkung

                const pointCoverLevel = categoryOrder[pointCategory];
                const pointBaseAGL = point.displayHeight; // Ist bereits AGL in Metern

                if (pointCoverLevel >= alertCoverThreshold && pointBaseAGL < cloudsConfig.base) {
                    if (!cloudAlertTriggeredForHour) { // Nur einmal pro Stunde loggen und pushen
                        cloudAlerts.push(i);
                        console.log(`[checkWeatherAlerts] Cloud Alert triggered at index ${i} (${timeStr}): Layer ${pointCategory} at ${pointBaseAGL}m < Threshold ${cloudsConfig.base}m (Min Cover: ${cloudsConfig.cover})`);
                        cloudAlertTriggeredForHour = true;
                    }
                    // Optional: break; // Wenn du nur den *ersten* auslösenden Layer pro Stunde sehen willst
                }
            }
        }
    }
    console.log('[checkWeatherAlerts] Finished check. Results:', { highWinds, highGusts, thunderstorms, cloudAlerts });
    return { highWinds, highGusts, thunderstorms, cloudAlerts };
}