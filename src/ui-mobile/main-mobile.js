// =================================================================
//  1. IMPORTE & GLOBALE VARIABLEN
// =================================================================
// Beschreibung: Alle Abhängigkeiten von anderen Modulen werden hier zentral geladen.

import '../core/polyfills.js'; // muss zuerst geladen werden (iOS 15)
import { AppState } from '../core/state.js';
import { Utils } from '../core/utils.js';
import { Settings, getInterpolationStep, setAppContext } from '../core/settings.js';
import { UI_DEFAULTS } from '../core/constants.js';
import { SensorManager } from './sensorManager.js';
import * as EventManager from './eventManager.js';
import * as JumpPlanner from '../core/jumpPlanner.js';
import * as mapManager from './mapManager.js';
import * as trackManager from '../core/trackManager.js';
import * as weatherManager from '../core/weatherManager.js';
import { cacheVisibleTiles, cacheTilesForDIP } from '../core/tileCache.js';
import { getSliderValue, displayError, displayMessage, displayWarning, displayProgress, hideProgress, applyDeviceSpecificStyles, updatePlannerUnits, updateOffsetNmHints } from './ui.js';
import { setupLanguageDropdown } from './ui.js';
import * as AutoupdateManager from '../core/autoupdateManager.js';
import { DateTime } from 'luxon';
import * as displayManager from './displayManager.js';
import * as liveTrackingManager from '../core/liveTrackingManager.js';
import * as EnsembleManager from '../core/ensembleManager.js';
import * as LocationManager from '../core/locationManager.js';
import { getCapacitor } from '../core/capacitor-adapter.js';
import { generateMeteogram } from '../core/meteogramChart.js';
import { Directory } from '@capacitor/filesystem';
import { I18n } from '../core/i18n.js';
import { metersToStoredHeight } from '../core/heightUnits.js';
import * as PinManager from '../core/pinManager.js';
import * as RainRadar from '../core/rainRadarManager.js';


// Eine debounced-Version von generateMeteogram
const debouncedGenerateMeteogram = Utils.debounce(generateMeteogram, 250); // 250ms delay

// Gespeichertes Theme beim Laden anwenden
const currentTheme = localStorage.getItem('theme');
if (currentTheme) {
    document.body.setAttribute('data-theme', currentTheme);
    // Der Button-Text wird in initializeUIElements/setupThemeToggle gesetzt
}

// Eine debounced-Version der Sprungberechnung, um bei schnellen UI-Änderungen
// die Performance zu schonen.
export const debouncedCalculateJump = Utils.debounce(calculateJump, 300);

L.Control.Coordinates = L.Control.extend({
    options: { position: 'bottomleft' },
    onAdd: function (map) {
        var container = L.DomUtil.create('div', 'leaflet-control-coordinates');
        container.style.background = 'rgba(255, 255, 255, 0.8)';
        container.style.padding = '5px';
        container.style.borderRadius = '4px';
        container.style.boxShadow = '0 2px 5px rgba(0, 0, 0, 0.2)';
        container.textContent = I18n.t('map.move_mouse_over');
        this._container = container;
        return container;
    },
    update: function (content) {
        this._container.innerHTML = content;
    }
});

// =================================================================
//  2. EINSTELLUNGS-HELFER (GETTER)
// =================================================================
// Beschreibung: Kurze und klare Funktionen, um auf häufig genutzte
// Benutzereinstellungen zuzugreifen. Das vermeidet wiederholten Code.

Utils.setErrorHandler(displayError);
Utils.setMessageHandler(displayMessage);
Utils.handleMessage = displayMessage;

export const getTemperatureUnit = () => Settings.getValue('temperatureUnit', 'C');
export const getHeightUnit = () => Settings.getValue('heightUnit', 'm');
export const getWindSpeedUnit = () => Settings.getValue('windUnit', 'kt');
export const getCoordinateFormat = () => Settings.getValue('coordFormat', 'Decimal');
export const getDownloadFormat = () => Settings.getValue('downloadFormat', 'csv');

// =================================================================
//  3. INITIALISIERUNG
// =================================================================
// Beschreibung: Diese Funktionen werden beim Start der Anwendung aufgerufen,
// um den Grundzustand herzustellen, die UI zu initialisieren und
// die Event-Listener zu registrieren.

/**
 * Initialisiert den Hauptzustand der Anwendung. Setzt den App-Kontext (Web vs. Mobile),
 * lädt die Einstellungen und stellt sicher, dass Features (wie der Planner)
 * basierend auf dem Speicher freigeschaltet sind.
 */
async function initializeApp() {
    setAppContext(true);
    Settings.initialize();
    // JML ist nur im aktiven Tracking relevant — beim App-Start immer zurücksetzen
    Settings.state.userSettings.showJumpMasterLine = false;
    Settings.save();
    await I18n.initialize();

    if (AppState.isInitialized) {
        return;
    }
    AppState.isInitialized = true;
    console.log('Initializing app');
}

/**
 * Füllt alle UI-Elemente (Dropdowns, Checkboxen, Input-Felder) mit den Werten,
 * die aus dem Speicher geladen wurden. Stellt den letzten Zustand der UI wieder her.
 */
function initializeUIElements() {
    applySettingToInput('canopySpeed', Settings.state.userSettings.canopySpeed);
    applySettingToInput('descentRate', Settings.state.userSettings.descentRate);
    applySettingToInput('legHeightDownwind', Settings.state.userSettings.legHeightDownwind);
    applySettingToInput('legHeightBase', Settings.state.userSettings.legHeightBase);
    applySettingToInput('legHeightFinal', Settings.state.userSettings.legHeightFinal);
    applySettingToInput('customLandingDirectionLL', Settings.state.userSettings.customLandingDirectionLL);
    applySettingToInput('customLandingDirectionRR', Settings.state.userSettings.customLandingDirectionRR);
    applySettingToInput('lowerLimit', Settings.state.userSettings.lowerLimit);
    applySettingToInput('upperLimit', Settings.state.userSettings.upperLimit);
    applySettingToInput('openingAltitude', Settings.state.userSettings.openingAltitude);
    applySettingToInput('exitAltitude', Settings.state.userSettings.exitAltitude);
    applySettingToInput('safetyHeight', Settings.state.userSettings.safetyHeight);
    applySettingToSelect('interpStep', Settings.state.userSettings.interpStep);
    applySettingToSelect('maxForecastTime', Settings.state.userSettings.maxForecastTime); // Hinzugefügt
    applySettingToSelect('northReference', Settings.state.userSettings.northReference);
    Utils.updateNorthReferenceSuffixes();
    applySettingToInput('aircraftSpeedKt', Settings.state.userSettings.aircraftSpeedKt);
    applySettingToInput('jumpRunTrackOffset', Settings.state.userSettings.jumpRunTrackOffset);
    applySettingToInput('numberOfJumpers', Settings.state.userSettings.numberOfJumpers);
    applySettingToCheckbox('showTableCheckbox', Settings.state.userSettings.showTable);
    applySettingToCheckbox('showFtAmslCheckbox', Settings.state.userSettings.showFtAmsl);
    applySettingToCheckbox('showJumpRunTrack', Settings.state.userSettings.showJumpRunTrack);
    applySettingToCheckbox('showCanopyAreaCheckbox', Settings.state.userSettings.showCanopyArea);
    applySettingToCheckbox('showExitAreaCheckbox', Settings.state.userSettings.showExitArea);
    applySettingToCheckbox('showCutAwayFinder', Settings.state.userSettings.showCutAwayFinder);
    applySettingToInput('terrainClearance', Settings.state.userSettings.terrainClearance);
    applySettingToInput('cutAwayAltitude', Settings.state.userSettings.cutAwayAltitude);

    if (Settings.state.userSettings.alerts) {
        applySettingToCheckbox('alertWindEnabled', Settings.state.userSettings.alerts.wind.enabled);
        applySettingToInput('alertWindThreshold', Settings.state.userSettings.alerts.wind.threshold);
        applySettingToCheckbox('alertGustEnabled', Settings.state.userSettings.alerts.gust.enabled);
        applySettingToInput('alertGustThreshold', Settings.state.userSettings.alerts.gust.threshold);
        applySettingToCheckbox('alertThunderstormEnabled', Settings.state.userSettings.alerts.thunderstorm.enabled);
        applySettingToCheckbox('alertCloudsEnabled', Settings.state.userSettings.alerts.clouds.enabled);
        applySettingToSelect('alertCloudCover', Settings.state.userSettings.alerts.clouds.cover);
        applySettingToInput('alertCloudBase', Settings.state.userSettings.alerts.clouds.base);
    }

    applySettingToRadio('landingDirection', Settings.state.userSettings.landingDirection || 'LL');
    applySettingToRadio('patternShape', Settings.state.userSettings.patternShape || 'U');
    updatePlannerUnits(Settings.state.userSettings.heightUnit, false);

    Settings.state.userSettings.isCustomJumpRunDirection = Settings.state.userSettings.isCustomJumpRunDirection || false;

    const defaultLandingDirection = Settings.state.userSettings.landingDirection; // z.B. "LL"
    if (defaultLandingDirection === 'LL') {
        document.getElementById('lock-container-LL')?.classList.remove('hidden');
    } else if (defaultLandingDirection === 'RR') {
        document.getElementById('lock-container-RR')?.classList.remove('hidden');
    }

    const customLL = document.getElementById('customLandingDirectionLL');
    const customRR = document.getElementById('customLandingDirectionRR');
    if (customLL && Settings.state.userSettings.customLandingDirectionLL !== '' && !isNaN(Settings.state.userSettings.customLandingDirectionLL)) {
        customLL.value = Math.round(Utils.applyNorthReference(Settings.state.userSettings.customLandingDirectionLL, AppState.lastLat, AppState.lastLng));
    }
    if (customRR && Settings.state.userSettings.customLandingDirectionRR !== '' && !isNaN(Settings.state.userSettings.customLandingDirectionRR)) {
        customRR.value = Math.round(Utils.applyNorthReference(Settings.state.userSettings.customLandingDirectionRR, AppState.lastLat, AppState.lastLng));
    }
    const separation = JumpPlanner.getSeparationFromTAS(Settings.state.userSettings.aircraftSpeedKt);
    applySettingToInput('jumperSeparation', separation);
    Settings.state.userSettings.jumperSeparation = separation;
    Settings.save();

    const jumpMasterCheckbox = document.getElementById('showJumpMasterLine');
    if (jumpMasterCheckbox) {
        jumpMasterCheckbox.disabled = !Settings.state.userSettings.trackPosition;
        jumpMasterCheckbox.style.opacity = jumpMasterCheckbox.disabled ? '0.5' : '1';
        jumpMasterCheckbox.title = jumpMasterCheckbox.disabled ? I18n.t('jumpmaster.enable_tracking_hint') : '';
    }

    const directionSpan = document.getElementById('jumpRunTrackDirection');
    if (directionSpan) directionSpan.textContent = '-';

    const searchInput = document.getElementById('locationSearchInput');
    if (searchInput) {
        searchInput.placeholder = I18n.t('search.placeholder');
    }

    const jumpRunDirectionInput = document.getElementById('jumpRunTrackDirection');
    if (jumpRunDirectionInput) {
        jumpRunDirectionInput.placeholder = I18n.t('planner.calculated');
    }

    const harpCoordInput = document.getElementById('harpCoordInput');
    if (harpCoordInput) {
        harpCoordInput.placeholder = I18n.t('planner.harp_coordinates_placeholder');
    }

    const favInput = document.getElementById('favoriteNameInput');
    if (favInput) {
        favInput.placeholder = I18n.t('modals.favorite_name');
    }

    // Explizit den Slider auf den aktuellen Zeitpunkt setzen (anhand weatherData.time)
    const slider = document.getElementById('timeSlider');
    if (slider && AppState.weatherData) {
        const currentIndex = weatherManager.findCurrentTimeIndex(AppState.weatherData);
        slider.value = currentIndex;
        console.log(`[App] Initialized timeSlider to current time index: ${currentIndex}`);
    }

    updateUIState();
}

/** Setzt den Text eines Buttons samt Schlüssel, damit ein Sprachwechsel den Zustand nicht überschreibt. */
function setButtonText(button, key) {
    button.setAttribute('data-i18n', key);
    button.textContent = I18n.t(key);
}

/** Stellt die beiden Aufzeichnungs-Buttons passend zum Zustand (bereit, scharf, Aufzeichnung läuft) dar. */
function updateRecordingButtons() {
    const { isArmed, isAutoRecording, isManualRecording } = AppState;
    const armButton = document.getElementById('arm-recording-button');
    if (armButton) {
        setButtonText(armButton, isAutoRecording ? 'dashboard.recording' : isArmed ? 'dashboard.armed' : 'dashboard.arm_recording');
        armButton.classList.toggle('recording', isAutoRecording);
        armButton.classList.toggle('armed', isArmed && !isAutoRecording);
        armButton.disabled = isAutoRecording;
    }
    const manualButton = document.getElementById('manual-recording-button');
    if (manualButton) {
        const isRecording = isAutoRecording || isManualRecording;
        setButtonText(manualButton, isRecording ? 'tracking.btn_stop_recording' : 'dashboard.start_recording');
        manualButton.classList.toggle('recording', isRecording);
        manualButton.disabled = isArmed && !isRecording; // gesperrt, solange nur "scharf"
    }
}

function updateLockStatesUI() {
    // Update Planner Tab Button
    const plannerTab = document.querySelector('.tab-button[data-panel="planner"]');
    if (plannerTab) {
        if (Settings.isFeatureUnlocked('planner')) {
            plannerTab.style.opacity = '1';
            plannerTab.title = I18n.t('panels.planner');
        } else {
            plannerTab.style.opacity = '0.5';
            plannerTab.title = I18n.t('messages.feature_locked_hint');
        }
    }

    // Update Data Tab Button
    const dataTab = document.querySelector('.tab-button[data-panel="data"]');
    if (dataTab) {
        if (Settings.isFeatureUnlocked('data')) {
            dataTab.style.opacity = '1';
            dataTab.title = I18n.t('panels.data');
        } else {
            dataTab.style.opacity = '0.5';
            dataTab.title = I18n.t('messages.feature_locked_hint');
        }
    }
}

// =================================================================
//  4. KERNLOGIK & "CONTROLLER"-FUNKTIONEN
// =================================================================
// Beschreibung: Dies sind die zentralen Funktionen, die Berechnungen anstoßen
// und den Zustand der Anwendung verändern. Sie werden typischerweise durch
// Benutzerinteraktionen (Events) aufgerufen.

/**
 * Orchestriert die gesamte Berechnung und Visualisierung des Sprungablaufs.
 * Diese Funktion ist ein zentraler Controller: Sie sammelt Daten aus der UI und dem AppState,
 * ruft die Berechnungslogik im `jumpPlanner` auf und weist den `mapManager` an,
 * die Ergebnisse (Exit-Kreise, Schirmfahrt-Bereiche etc.) auf der Karte zu zeichnen.
 */
export function calculateJump() {
    // Terrain-Warnung erhalten, wenn Gefahrenpunkte vorhanden sind
    if (AppState.terrainDangerousPoints && AppState.terrainAllPoints) {
        mapManager.drawTerrainHeatmap(AppState.terrainAllPoints, AppState.terrainRequiredClearance);
    } else {
        mapManager.clearTerrainWarning();
        const terrainBtn = document.getElementById('analyzeTerrainButton');
        if (terrainBtn && !terrainBtn.classList.contains('btn-secondary')) {
            terrainBtn.classList.remove('btn-primary', 'btn-success', 'btn-danger');
            terrainBtn.classList.add('btn-secondary');
            terrainBtn.textContent = I18n.t('planner.analyze_terrain');
        }
    }
    const index = getSliderValue();
    const interpStep = getInterpolationStep();
    const heightUnit = getHeightUnit();
    let openingAltitude = Settings.state.userSettings.openingAltitude;
    let exitAltitude = Settings.state.userSettings.exitAltitude;

    if (heightUnit === 'ft') {
        openingAltitude = Utils.convertFeetToMeters(openingAltitude);
        exitAltitude = Utils.convertFeetToMeters(exitAltitude);
    }

    if (!Settings.state.userSettings.calculateJump) {
        mapManager.drawJumpVisualization(null);
        mapManager.drawCutAwayVisualization(null);
        return;
    }

    if (!AppState.weatherData || AppState.lastLat == null || AppState.lastLng == null) {
        mapManager.drawJumpVisualization(null);
        return;
    }

    // Daten einmal zentral vorbereiten
    const interpolatedData = weatherManager.interpolateWeatherData(
        AppState.weatherData, // Das Haupt-Wetterdatenobjekt
        index,
        interpStep,
        Math.round(AppState.lastAltitude),
        heightUnit
    );

    displayManager.checkSafetyHeightWindWarning();

    const visualizationData = {
        exitCircles: [],
        canopyCircles: [],
        canopyLabels: []
    };

    // --- EXIT AREA ---
    if (Settings.state.userSettings.showExitArea) {
        const exitResult = JumpPlanner.calculateExitCircle(interpolatedData); // Korrekt
        if (exitResult && !exitResult.error) {
            // Der hellgrüne Kreis (gesamter möglicher Bereich)
            visualizationData.exitCircles.push({
                center: [exitResult.greenLatFull, exitResult.greenLngFull],
                radius: exitResult.greenRadius,
                color: 'green',
                fillColor: 'green',
                fillOpacity: 0.2,
                weight: 2
            });

            // Erstellen des Tooltip-Inhalts mit Übersetzung
            const dirVal = Number.isFinite(exitResult.freeFallDirection) ? Math.round(exitResult.freeFallDirection) : 'N/A';
            const distVal = Number.isFinite(exitResult.freeFallDistance) ? Math.round(exitResult.freeFallDistance) : 'N/A';
            const timeVal = (exitResult.freeFallTime != null && !isNaN(exitResult.freeFallTime)) ? Math.round(exitResult.freeFallTime) : 'N/A';

            const tooltipContent = I18n.t('planner.exit_tooltip', {
                dir: dirVal,
                dist: distVal,
                time: timeVal
            });

            // Der dunkelgrüne Kreis (Bereich bis zum Downwind) bekommt den Tooltip
            visualizationData.exitCircles.push({
                center: [exitResult.greenLat, exitResult.greenLng],
                radius: exitResult.darkGreenRadius,
                color: 'darkgreen',
                fillColor: 'darkgreen',
                fillOpacity: 0.2,
                weight: 2,
                tooltip: tooltipContent
            });
        }
    }

    // --- CANOPY AREA ---
    if (Settings.state.userSettings.showCanopyArea) {
        const canopyResult = JumpPlanner.calculateCanopyCircles(interpolatedData); // Korrekt
        if (canopyResult) {
            const redCenter = Utils.calculateNewCenter(canopyResult.redLat, canopyResult.redLng, canopyResult.displacementFull, canopyResult.directionFull);
            visualizationData.canopyCircles.push({
                center: redCenter,
                radius: canopyResult.radiusFull,
                color: 'red',
                weight: 2,
                opacity: 0.8,
                fillOpacity: 0
            });

            canopyResult.additionalBlueRadii.forEach((radius, i) => {
                const center = Utils.calculateNewCenter(canopyResult.blueLat, canopyResult.blueLng, canopyResult.additionalBlueDisplacements[i], canopyResult.additionalBlueDirections[i]);
                visualizationData.canopyCircles.push({
                    center: center,
                    radius: radius,
                    color: 'blue',
                    weight: 1,
                    fillColor: 'blue',
                    fillOpacity: 0.1,
                    opacity: 1 // Rand ist voll sichtbar
                });
                visualizationData.canopyLabels.push({
                    center: center,
                    radius: radius,
                    text: `${Math.round(canopyResult.additionalBlueUpperLimits[i])}m`
                });
            });
        }
    }

    // Visualisierungsdaten für Pinning zwischenspeichern
    AppState.lastVisualizationData = visualizationData;

    // Wenn ein Pin aktiv ist, nicht die Live-Visualisierung zeichnen
    if (AppState.activePinId !== null) {
        return;
    }

    mapManager.drawJumpVisualization(visualizationData);

    // --- CUT-AWAY-FINDER ---
    let cutawayDrawData = null;
    if (Settings.state.userSettings.showCutAwayFinder && AppState.cutAwayLat !== null) {
        const result = JumpPlanner.calculateCutAway(interpolatedData); // Daten übergeben
        if (result) {
            cutawayDrawData = {
                center: result.center,
                radius: result.radius,
                tooltipContent: result.tooltipContent
            };
        }
    }
    mapManager.drawCutAwayVisualization(cutawayDrawData);
}
export function calculateJumpRunTrack() {
    if (!Settings.state.userSettings.showJumpRunTrack || !Settings.state.userSettings.calculateJump || !AppState.weatherData || AppState.lastLat == null || AppState.lastLng == null) {
        console.log('Skipping calculateJumpRunTrack: conditions not met');
        return null;
    }
    console.log('Calculating jump run track...');
    displayManager.updateJumpRunTrackDisplay();
    const trackData = JumpPlanner.jumpRunTrack();
    return trackData;
}
export function validateLegHeights(final, base, downwind) {
    const finalVal = parseInt(final.value) || 100;
    const baseVal = parseInt(base.value) || 200;
    const downwindVal = parseInt(downwind.value) || 300;

    if (baseVal <= finalVal) {
        Utils.handleError(I18n.t('utils.base_leg_error'));
        return false;
    }
    if (downwindVal <= baseVal) {
        Utils.handleError(I18n.t('utils.downwind_leg_error'));
        return false;
    }
    return true;
}

/**
 * Berechnet den Mittelwind für die in der UI definierten Höhenschichten.
 * Liest die Werte aus den Input-Feldern, holt die interpolierten Wetterdaten
 * und ruft die Berechnungslogik in `Utils.js` auf. Das Ergebnis wird
 * direkt in das entsprechende UI-Element geschrieben.
 */
export function calculateMeanWind() {
    console.log('Calculating mean wind with model:', document.getElementById('modelSelect').value, 'weatherData:', AppState.weatherData);

    const refLevel = Settings.getValue('refLevel', 'AGL');
    const heightUnit = getHeightUnit();
    const windSpeedUnit = getWindSpeedUnit();

    const index = document.getElementById('timeSlider').value || 0;
    const interpolatedData = weatherManager.interpolateWeatherData(
        AppState.weatherData,
        index,
        getInterpolationStep(),
        Math.round(AppState.lastAltitude),
        heightUnit
    );
    let lowerLimitInput = parseFloat(document.getElementById('lowerLimit').value) || 0;
    let upperLimitInput = parseFloat(document.getElementById('upperLimit').value);
    const baseHeight = Math.round(AppState.lastAltitude);

    if (!AppState.weatherData || AppState.lastAltitude === 'N/A') {
        Utils.handleError(I18n.t('weather.mean_wind_error'));
        return;
    }

    // Convert inputs to meters
    lowerLimitInput = heightUnit === 'ft' ? lowerLimitInput / 3.28084 : lowerLimitInput;
    upperLimitInput = heightUnit === 'ft' ? upperLimitInput / 3.28084 : upperLimitInput;

    let lowerLimit = refLevel === 'AGL' ? lowerLimitInput + baseHeight : lowerLimitInput;
    let upperLimit = refLevel === 'AGL' ? upperLimitInput + baseHeight : upperLimitInput;

    if (isNaN(lowerLimitInput) || isNaN(upperLimitInput) || lowerLimitInput >= upperLimitInput) {
        Utils.handleError(I18n.t('weather.mean_wind_layer_error'));
        return;
    }

    if (refLevel === 'AMSL' && upperLimit < baseHeight) {
        Utils.handleError(I18n.t('weather.error_layer_below_terrain', {
            lower: Math.round(Utils.convertHeight(lowerLimit, heightUnit)),
            upper: Math.round(Utils.convertHeight(upperLimit, heightUnit)),
            base: Math.round(Utils.convertHeight(baseHeight, heightUnit)),
            unit: heightUnit
        }));
        document.getElementById('meanWindResult').textContent = I18n.t('weather.mean_wind_below_ground');
        return;
    }

    if (refLevel === 'AMSL' && lowerLimit < baseHeight) {
        // Die Benachrichtigung bleibt erhalten

        Utils.handleError(I18n.t('weather.lower_limit_adjusted', {
            base: Math.round(Utils.convertHeight(baseHeight, heightUnit)),
            unit: heightUnit
        }));

        //Berechne den korrigierten Wert in der aktuell angezeigten Einheit
        const correctedLowerLimit = Math.round(Utils.convertHeight(baseHeight, heightUnit));

        //Aktualisiere das Input-Feld in der UI
        applySettingToInput('lowerLimit', correctedLowerLimit);

        //Speichere die Korrektur in den Settings
        Settings.state.userSettings.lowerLimit = correctedLowerLimit;
        Settings.save();

        //Setze die lokale Variable für die laufende Berechnung auf den korrekten Wert (in Metern)
        lowerLimit = baseHeight;
    }

    // Check if interpolatedData is valid
    if (!interpolatedData || interpolatedData.length === 0) {
        Utils.handleError(I18n.t('weather.mean_wind_error'));
        return;
    }

    // Use raw heights and speeds in knots
    const heights = interpolatedData.map(d => d.height);
    const dirs = interpolatedData.map(d => parseFloat(d.dir) || 0);
    const spds = interpolatedData.map(d => Utils.convertWind(parseFloat(d.spd) || 0, windSpeedUnit, 'km/h')); // Fixed order

    const xKomponente = spds.map((spd, i) => -spd * Math.sin(dirs[i] * Math.PI / 180));
    const yKomponente = spds.map((spd, i) => -spd * Math.cos(dirs[i] * Math.PI / 180));

    const meanWind = Utils.calculateMeanWind(heights, xKomponente, yKomponente, lowerLimit, upperLimit);
    const [dir, spd] = meanWind;

    const roundedDir = Utils.roundToTens(dir) === 0 && dir >= 0 && dir < 5 ? 360 : Utils.roundToTens(dir);
    const displayLower = Math.round(Utils.convertHeight(lowerLimitInput, heightUnit));
    const displayUpper = Math.round(Utils.convertHeight(upperLimitInput, heightUnit));
    const displaySpd = Utils.convertWind(spd, windSpeedUnit, 'kt');
    const formattedSpd = Number.isFinite(spd) ? (windSpeedUnit === 'bft' ? Math.round(spd) : spd.toFixed(1)) : 'N/A';
    // 1. Nur das Wort übersetzen
    const translatedLabel = I18n.t('weather.mean_wind_result');

    // 2. HTML zusammensetzen (mit explizit erzwungenem Styling für das span)
    const resultHTML = `<span data-i18n="weather.mean_wind_result" style="font-weight: bold; font-size: 16px;">${translatedLabel}</span> (${displayLower}-${displayUpper} ${heightUnit} ${refLevel}): ${roundedDir}° ${formattedSpd} ${windSpeedUnit}`;

    // 3. Ins HTML einfügen
    document.getElementById('meanWindResult').innerHTML = resultHTML;

    // 4. In der Konsole ausgeben (ohne den HTML-Code, damit es übersichtlich bleibt)
    console.log('Calculated Mean Wind:', roundedDir + '°', formattedSpd + ' ' + windSpeedUnit);
}

/**
 * Holt die Wetterdaten für die aktuell eingestellte Stunde, wenn die Autoupdate-Funktion
 * aktiv ist. Stößt danach alle notwendigen UI-Updates und Neuberechnungen an.
 */
export async function updateToCurrentHour() {
    if (AppState.lastLat == null || AppState.lastLng == null) {
        console.warn('No location selected, cannot update weather data');
        Utils.handleError(I18n.t('autoupdate.no_location_error'));
        AutoupdateManager.stopAutoupdate();
        document.getElementById('autoupdateCheckbox').checked = false;
        Settings.state.userSettings.autoupdate = false;
        Settings.save();
        return;
    }

    if (!navigator.onLine) {
        console.warn('Cannot update weather data: offline');
        Utils.handleError(I18n.t('autoupdate.offline_error'));
        AutoupdateManager.stopAutoupdate();
        document.getElementById('autoupdateCheckbox').checked = false;
        Settings.state.userSettings.autoupdate = false;
        Settings.save();
        return;
    }

    const slider = document.getElementById('timeSlider');
    if (!slider) {
        console.warn('Time slider not found, cannot update to current hour');
        return;
    }

    try {
        const newWeatherData = await weatherManager.fetchWeatherForLocation(AppState.lastLat, AppState.lastLng, null);
        if (!newWeatherData) return; // Fehler ist bereits gemeldet
        await updateUIWithNewWeatherData(newWeatherData); // stellt den Slider auf die aktuelle Stunde
        console.log('Updated all displays for current hour');
    } catch (error) {
        console.error('Error updating to current hour:', error);
        Utils.handleError(I18n.t('weather.error_updating_data', { error: error.message }));
    }
}

/**
 * Erstellt eine Textdatei mit den Wetterdaten im ausgewählten Format und stößt den Download an.
 */
export async function downloadTableAsAscii(format) {
    if (!AppState.weatherData || !AppState.weatherData.time) {
        Utils.handleError(I18n.t('download.no_data_error'));
        return;
    }

    const index = document.getElementById('timeSlider').value || 0;
    const model = document.getElementById('modelSelect').value.toUpperCase();
    const time = Utils.formatTime(AppState.weatherData.time[index]).replace(' ', '_');
    const filename = `${time}_${model}_${format}.txt`;

    const formatRequirements = {
        'ATAK': { interpStep: 1000, heightUnit: 'ft', refLevel: 'AGL', windUnit: 'kt' },
        'Windwatch': { interpStep: 100, heightUnit: 'ft', refLevel: 'AGL', windUnit: 'km/h' },
        'HEIDIS': { interpStep: 100, heightUnit: 'm', refLevel: 'AGL', temperatureUnit: 'C', windUnit: 'm/s' },
        'Customized': {}
    };
    const requirements = formatRequirements[format] || {};
    const exportSettings = {
        interpStep: requirements.interpStep || getInterpolationStep(),
        heightUnit: requirements.heightUnit || Settings.getValue('heightUnit', 'm'),
        refLevel: requirements.refLevel || Settings.getValue('refLevel', 'AGL'),
        windUnit: requirements.windUnit || Settings.getValue('windUnit', 'kt'),
        temperatureUnit: requirements.temperatureUnit || Settings.getValue('temperatureUnit', 'C')
    };
    const interpolatedData = weatherManager.interpolateWeatherData(
        AppState.weatherData, index, exportSettings.interpStep, Math.round(AppState.lastAltitude), exportSettings.heightUnit
    );

    if (!interpolatedData || interpolatedData.length === 0) {
        Utils.handleError(I18n.t('download.no_interpolated_data_error'));
        return;
    }

    let content = '';
    let header = '';
    switch (format) {
        case 'ATAK':
            header = `Alt\tDir\tSpd\n${exportSettings.heightUnit}${exportSettings.refLevel}\tdeg\tkts\n`;
            break;
        case 'Windwatch':
            const elevationFt = Math.round(Utils.convertHeight(AppState.lastAltitude, 'ft'));
            header = `Version 1.0, ID = 9999999999\n${time}, Ground Level: ${elevationFt} ft\nWindsond ${model}\nAGL[ft] Wind[°] Speed[km/h]\n`;
            break;
        default:
            header = `h(${exportSettings.heightUnit}${exportSettings.refLevel}) p(hPa) T(${exportSettings.temperatureUnit}) Dew(${exportSettings.temperatureUnit}) Dir(°) Spd(${exportSettings.windUnit}) RH(%)\n`;
            break;
    }
    content += header;
    interpolatedData.forEach(data => {
        const displayHeight = Math.round(data.displayHeight);
        const displayDir = Math.round(data.dir);
        const displaySpd = Utils.convertWind(data.spd, exportSettings.windUnit, 'km/h');
        const formattedSpd = Number.isFinite(displaySpd) ? (exportSettings.windUnit === 'bft' ? Math.round(displaySpd) : displaySpd.toFixed(1)) : 'N/A';
        if (format === 'ATAK' || format === 'Windwatch') {
            content += `${displayHeight}\t${displayDir}\t${Math.round(displaySpd)}\n`;
        } else {
            const displayPressure = data.pressure === 'N/A' ? 'N/A' : data.pressure.toFixed(1);
            const displayTemp = Utils.convertTemperature(data.temp, exportSettings.temperatureUnit);
            const formattedTemp = displayTemp === 'N/A' ? 'N/A' : displayTemp.toFixed(1);
            const displayDew = Utils.convertTemperature(data.dew, exportSettings.temperatureUnit);
            const formattedDew = displayDew === 'N/A' ? 'N/A' : displayDew.toFixed(1);
            const formattedRH = data.rh === 'N/A' ? 'N/A' : Math.round(data.rh);
            content += `${displayHeight} ${displayPressure} ${formattedTemp} ${formattedDew} ${displayDir} ${formattedSpd} ${formattedRH}\n`;
        }
    });

    // --- NEUE SPEICHERLOGIK ---
    try {
        const { Filesystem, isNative } = await getCapacitor();
        if (isNative && Filesystem) {
            // Native mobile App: Verwende die Filesystem API
            await Filesystem.writeFile({
                path: filename,
                data: content,
                directory: Directory.Documents, // Speichert im "Dokumente"-Ordner
                encoding: 'utf8'
            });
            Utils.handleMessage(I18n.t('common.file_saved', { filename }));
        } else {
            // Fallback für Webbrowser
            const blob = new Blob([content], { type: 'text/plain' });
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
        console.error("Error saving file:", error);
        Utils.handleError(I18n.t('download.could_not_save_file'));
    }
}

/**
 * Erstellt eine Textdatei mit dem zeitlichen Verlauf der Bodendaten (TAB-getrennt) 
 * und stößt den Download an.
 */
async function downloadSurfaceDataAsAscii() {
    if (!AppState.weatherData || !AppState.weatherData.time) {
        Utils.handleError(I18n.t('download.no_data_error'));
        return;
    }

    const { time, wind_direction_10m, wind_speed_10m, wind_gusts_10m, visibility, weather_code, temperature_2m, relative_humidity_2m } = AppState.weatherData;
    const windUnit = getWindSpeedUnit();
    const tempUnit = getTemperatureUnit();
    const timeZone = Settings.getValue('timeZone', 'radio', 'Z');
    const model = document.getElementById('modelSelect').value.toUpperCase();
    const timeForFilename = Utils.formatTime(time[0]).replace(' ', '_');
    const filename = `${timeForFilename}_${model}_Surface.txt`;

    const timeHeader = `Time (${timeZone})`;
    let content = `Date\t${timeHeader}\tWind Dir (°)\tWind Spd/Gust (${windUnit})\tVisibility (m)\tWeather\tTemp (${tempUnit})\n`;

    for (let i = 0; i < time.length; i++) {
        const displayTime = await Utils.getDisplayTime(time[i], AppState.lastLat, AppState.lastLng, timeZone);
        const timeParts = displayTime.split(' ');
        const date = timeParts[0];
        const timeStr = timeParts.length > 1 ? timeParts[1] : '';

        const speed = Utils.convertWind(wind_speed_10m[i], windUnit, 'km/h');
        const gust = Utils.convertWind(wind_gusts_10m[i], windUnit, 'km/h');
        const formattedSpeed = (typeof speed === 'number') ? speed.toFixed(0) : 'N/A';
        const formattedGust = (typeof gust === 'number') ? gust.toFixed(0) : 'N/A';
        const windString = `${formattedSpeed} G ${formattedGust}`;

        const temp = Utils.convertTemperature(temperature_2m[i], tempUnit);
        const formattedTemp = (typeof temp === 'number') ? temp.toFixed(1) : 'N/A';

        const visibilityStr = visibility?.[i] ?? 'N/A';
        const weatherStr = Utils.translateWmoCodeToTaf(weather_code?.[i], { t2m: temperature_2m?.[i], rh2m: relative_humidity_2m?.[i] });

        content += `${date}\t${timeStr}\t${wind_direction_10m[i]}\t${windString}\t${visibilityStr}\t${weatherStr}\t${formattedTemp}\n`;
    }

    // --- KORRIGIERTE SPEICHERLOGIK ---
    try {
        const { Filesystem, isNative, Directory } = await getCapacitor();
        if (isNative && Filesystem) {
            // Native mobile App: Verwende die Filesystem API
            await Filesystem.writeFile({
                path: filename,
                data: content,
                directory: Directory.Documents, // Speichert im "Dokumente"-Ordner
                encoding: 'utf8'
            });
            Utils.handleMessage(I18n.t('common.file_saved', { filename }));
        } else {
            // Fallback für Webbrowser
            const blob = new Blob([content], { type: 'text/plain' });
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
        console.error("Error saving surface data file:", error);
        Utils.handleError(I18n.t('download.could_not_save_file'));
    }
}

/**
 * Erstellt einen vollständigen, formatierten Wetter-Tagesbericht als HTML-Seite
 * und öffnet diesen in einem neuen Tab.
 */
async function exportComprehensiveReportAsHtml() {
    if (!AppState.weatherData || AppState.lastLat == null || AppState.lastLng == null) {
        Utils.handleError(I18n.t('download.no_report_data'));
        return;
    }

    const lat = AppState.lastLat;
    const lng = AppState.lastLng;
    const model = document.getElementById('modelSelect').value.toUpperCase();
    const modelRun = AppState.lastModelRun || "N/A";
    const today = DateTime.utc().toFormat('yyyy-MM-dd');

    const windUnit = getWindSpeedUnit();
    const tempUnit = getTemperatureUnit();
    const heightUnit = getHeightUnit();
    const timeZone = Settings.getValue('timeZone', 'radio', 'Z');
    const upperAirLimit = Settings.getValue('upperLimit', 'number', 3000);

    let locationName = `Lat ${lat.toFixed(4)}, Lon ${lng.toFixed(4)}`;
    try {
        const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`);
        const data = await response.json();
        locationName = data.display_name || locationName;
    } catch (e) {
        console.warn("Reverse geocoding failed, using coordinates.");
    }

    let html = `<!DOCTYPE html>
<html lang="${I18n.getCurrentLanguage()}">
<head>
    <meta charset="UTF-8">

    <meta name="viewport" content="width=device-width, initial-scale=1.0, minimum-scale=0.5, maximum-scale=3, user-scalable=yes">    <title>DZMaster ${I18n.t('briefing.title')}</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #333; margin: 0; padding: 10px; }
        .container { width: 100%; margin: 0 auto; padding: 0; }
        h1, h2, h3 { color: #2c3e50; border-bottom: 2px solid #3498db; padding-bottom: 10px; margin-top: 20px; }
        
        .table-wrapper {
            overflow-x: auto; 
            -webkit-overflow-scrolling: touch; /* Flüssiges Scrollen auf iOS */
            border: 1px solid #ddd;
            border-radius: 8px;
            margin-top: 20px;
        }
        table { 
            width: 100%; 
            border-collapse: collapse; 
            font-size: 0.9em; 
        }
        th, td { 
            padding: 8px 12px; 
            border: 1px solid #ddd; 
            text-align: center; /* Zentriert für bessere Lesbarkeit */
            white-space: nowrap; /* Verhindert Zeilenumbrüche in Zellen */
        }

        th { background-color: #f2f2f2; font-weight: bold; }
        tr:nth-child(even) { background-color: #f9f9f9; }
        .header-info { background-color: #ecf0f1; padding: 15px; border-radius: 5px; margin-bottom: 20px; }
        .header-info p { margin: 5px 0; }
        .section { margin-top: 30px; }

        @media (max-width: 768px) {
            body {
                -webkit-text-size-adjust: 100%; /* Verhindert, dass iOS die Schrift automatisch vergrößert */
            }
            table {
                font-size: 8px; /* Kleinere Schrift in der Tabelle auf mobilen Geräten */
            }
            th, td {
                padding: 3px 4px; /* Kompakteres Padding */
            }

            h1, h2, h3 { padding-bottom: 3px; margin-top: 10px; font-size: 13px;}

            .header-info { padding: 8px; margin-bottom: 10px; font-size: 10px;}

        }
    </style>
</head>
<body>
<div class="container">
    <h1>DZMaster - ${I18n.t('briefing.title')}</h1>
    <div class="header-info">
        <p><strong>${I18n.t('briefing.location')}:</strong> ${locationName}</p>
        <p><strong>${I18n.t('briefing.model')}:</strong> ${model}</p>
        <p><strong>${I18n.t('briefing.model_run')}:</strong> ${modelRun}</p>
        <p><strong>${I18n.t('briefing.forecast_day')}:</strong> ${today}</p>
    </div>

    <div class="section">
        <h2>${I18n.t('briefing.surface_title')}</h2>
        <div class="table-wrapper">
        <table>
            <thead>
                <tr>
                    <th>${I18n.t('briefing.date')}</th>
                    <th>${I18n.t('briefing.time')} (${timeZone})</th>
                    <th>${I18n.t('briefing.wind_dir')} (°)</th>
                    <th>${I18n.t('briefing.wind')} (${windUnit})</th>
                    <th>${I18n.t('briefing.visibility')} (m)</th>
                    <th>${I18n.t('briefing.weather')}</th>
                    <th>${I18n.t('briefing.clouds')}</th>
                    <th>${I18n.t('briefing.temp')} (${tempUnit})</th>
                </tr>
            </thead>
            <tbody>`;

    const { time, wind_direction_10m, wind_speed_10m, wind_gusts_10m, visibility, weather_code, temperature_2m, relative_humidity_2m } = AppState.weatherData;
    const todayIndices = time.map((t, i) => DateTime.fromISO(t).toFormat('yyyy-MM-dd') === today ? i : -1).filter(i => i !== -1);

    for (const i of todayIndices) {
        const displayTime = await Utils.getDisplayTime(time[i], lat, lng, timeZone);
        const [date, timeStr] = displayTime.split(' ');
        const speed = Utils.convertWind(wind_speed_10m[i], windUnit, 'km/h');
        const gust = Utils.convertWind(wind_gusts_10m[i], windUnit, 'km/h');
        const windString = `${(typeof speed === 'number' ? speed.toFixed(0) : 'N/A')} G ${(typeof gust === 'number' ? gust.toFixed(0) : 'N/A')}`;
        const temp = Utils.convertTemperature(temperature_2m[i], tempUnit);
        const interpolatedDataForHour = weatherManager.interpolateWeatherData(
            AppState.weatherData, i, 100, Math.round(AppState.lastAltitude), heightUnit
        );
        const cloudLayerString = Utils.getCloudLayersForMetar(interpolatedDataForHour, heightUnit);
        const visibilityStr = Utils.formatVisibility(visibility?.[i]);
        const windDirectionFormatted = Utils.formatWindDirection(wind_direction_10m[i]);

        html += `<tr>
            <td>${date}</td>
            <td>${timeStr}</td>
            <td>${windDirectionFormatted}</td>
            <td>${windString}</td>
            <td>${visibilityStr}</td>
            <td>${Utils.translateWmoCodeToTaf(weather_code?.[i], { t2m: temperature_2m?.[i], rh2m: relative_humidity_2m?.[i] })}</td>
            <td>${cloudLayerString}</td>
            <td>${(typeof temp === 'number' ? temp.toFixed(1) : 'N/A')}</td>
        </tr>`;
    }

    html += `</tbody></table></div></div>`; // Die Tabelle wird im Wrapper geschlossen

    html += `<div class="section">
                <h2>${I18n.t('briefing.upper_air_title', { limit: upperAirLimit, unit: heightUnit })}</h2>`;

    for (const i of todayIndices) {
        const displayTime = await Utils.getDisplayTime(time[i], lat, lng, 'Z');
        html += `<h3>${displayTime}</h3>
                 <div class="table-wrapper">
                 <table>
                    <thead>
                        <tr>
                            <th>h (${heightUnit} AGL)</th>
                            <th>p (hPa)</th>
                            <th>T (${tempUnit})</th>
                            <th>${I18n.t('briefing.dew')} (${tempUnit})</th>
                            <th>${I18n.t('briefing.dir')} (°)</th>
                            <th>${I18n.t('briefing.speed')} (${windUnit})</th>
                            <th>${I18n.t('briefing.humidity')} (%)</th>
                            <th>${I18n.t('briefing.clouds')} (%)</th>
                        </tr>
                    </thead>
                    <tbody>`;

        const interpolatedData = weatherManager.interpolateWeatherData(
            AppState.weatherData, i, 100, Math.round(AppState.lastAltitude), heightUnit
        );

        interpolatedData
            .filter(data => data.displayHeight <= upperAirLimit)
            .forEach(data => {
                const temp = Utils.convertTemperature(data.temp, tempUnit);
                const dew = Utils.convertTemperature(data.dew, tempUnit);
                const spd = Utils.convertWind(data.spd, windUnit, 'km/h');
                const dirFormatted = Utils.formatWindDirection(data.dir);

                html += `<tr>
                    <td>${data.displayHeight}</td>
                    <td>${(typeof data.pressure === 'number' ? data.pressure.toFixed(1) : 'N/A')}</td>
                    <td>${(typeof temp === 'number' ? temp.toFixed(1) : 'N/A')}</td>
                    <td>${(typeof dew === 'number' ? dew.toFixed(1) : 'N/A')}</td>
                    <td>${dirFormatted}</td>
                    <td>${(typeof spd === 'number' ? spd.toFixed(1) : 'N/A')}</td>
                    <td>${(typeof data.rh === 'number' ? Math.round(data.rh) : 'N/A')}</td>
                    <td>${(typeof data.cc === 'number' ? Math.round(data.cc) : 'N/A')}</td>
                </tr>`;
            });
        html += `</tbody></table></div>`;
    }

    html += `</div></div></body></html>`;


    try {
        // Hole die Capacitor-Module über den Adapter
        const { Filesystem, Directory, Browser, Capacitor, isNative } = await getCapacitor();

        if (isNative && Filesystem && Browser && Capacitor) {
            const timeForFilename = DateTime.utc().toFormat('yyyy-MM-dd_HHmm');
            const model = document.getElementById('modelSelect').value.toUpperCase();
            const permanentFilename = `DZMaster/DZMaster_Briefing_${timeForFilename}_${model}.html`;

            // Datei für den Benutzer speichern
            await Filesystem.writeFile({
                path: permanentFilename,
                data: html,
                directory: Directory.Documents,
                encoding: 'utf8',
                recursive: true
            });
            Utils.handleMessage(I18n.t('download.briefing_saved'));

            // Temporäre Datei für die Anzeige speichern
            const tempFilename = 'briefing_temp.html';
            const writeResult = await Filesystem.writeFile({
                path: tempFilename,
                data: html,
                directory: Directory.Cache,
                encoding: 'utf8',
                recursive: true
            });

            const serverUrl = Capacitor.convertFileSrc(writeResult.uri);

            // Finde das Modal und das Iframe und zeige sie an
            const modal = document.getElementById('htmlReportModal');
            const iframe = document.getElementById('reportIframe');

            if (modal && iframe) {
                iframe.src = serverUrl;
                modal.style.display = 'flex';
            } else {
                // Fallback, falls die UI-Elemente nicht gefunden werden
                throw new Error("HTML report modal components not found in the DOM.");
            }

        } else {
            const newTab = window.open();
            newTab.document.open();
            newTab.document.write(html);
            newTab.document.close();
        }
    } catch (error) {
        console.error("Error saving or showing HTML briefing:", error);
        Utils.handleError(I18n.t('download.error_showing_report'));
    }
}

/**
 * Setzt die manuell eingegebene Richtung für den Jump Run Track zurück
 * und löst bei Bedarf eine Neuzeichnung mit der berechneten Richtung aus.
 * @param {boolean} [triggerUpdate=true] - Wenn true, wird der Track sofort neu gezeichnet.
 */
export function resetJumpRunDirection(triggerUpdate = true) {
    // 1. Gespeicherten Wert in den Settings löschen
    Settings.state.userSettings.customJumpRunDirection = null;
    Settings.save();
    console.log('Persisted custom JRT direction has been reset.');

    // 2. Eingabefeld in der UI leeren
    const directionInput = document.getElementById('jumpRunTrackDirection');
    if (directionInput) {
        directionInput.value = '';
    }

    // 3. Optional die Anzeige aktualisieren (nur wenn der Track noch sichtbar ist)
    if (triggerUpdate && Settings.state.userSettings.showJumpRunTrack && AppState.weatherData) {
        displayManager.updateJumpRunTrackDisplay();
    }
}

// =================================================================
//  5. UI-UPDATE & "VIEW"-FUNKTIONEN
// =================================================================
// Beschreibung: Diese Funktionen sind dafür zuständig, die Benutzeroberfläche
// zu aktualisieren, wenn sich Daten oder der Zustand der Anwendung ändern.

/**
 * Aktualisiert die gesamte Wetteranzeige, nachdem neue Wetterdaten geladen wurden.
 * Setzt den Zeit-Slider, die Wettertabelle, das Marker-Popup und die Modell-Infos
 * auf den neuesten Stand und stößt Neuberechnungen für den Sprungablauf an.
 * @param {object} newWeatherData - Das neu von der API abgerufene Wetterdatenobjekt.
 * @param {number|null} [preservedIndex=null] - Der Index des Sliders, der beibehalten werden soll.
 */
export async function updateUIWithNewWeatherData(newWeatherData, preservedTime = null) {
    AppState.weatherData = newWeatherData;
    AppState.cloudThresholds = weatherManager.analyzeCloudLayers(newWeatherData);

    const preservedIndex = preservedTime
        ? weatherManager.findTimeIndex(newWeatherData, preservedTime)
        : null;

    const slider = document.getElementById('timeSlider');

    if (!slider) return;

    const findLastValidDataIndex = (weatherData) => {
        const dataArray = weatherData?.temperature_2m;
        if (!dataArray || dataArray.length === 0) return 0;
        for (let i = dataArray.length - 1; i >= 0; i--) {
            if (dataArray[i] !== null && dataArray[i] !== undefined) {
                return i;
            }
        }
        return 0;
    };

    const lastValidIndex = findLastValidDataIndex(newWeatherData);

    // Geänderte Logik für den Slider
    const maxForecastTime = Settings.getValue('maxForecastTime', 'Maximum');
    let maxSliderIndex = lastValidIndex;

    if (maxForecastTime !== 'Maximum') {
        const maxDays = parseInt(maxForecastTime, 10);
        const maxHours = (maxDays * 24) - 1; // -1, da der Index bei 0 beginnt
        if (lastValidIndex > maxHours) {
            maxSliderIndex = maxHours;
        }
    }
    slider.max = maxSliderIndex;
    slider.disabled = slider.max <= 0;

    // Logik zur Positionierung des Sliders
    let currentIndex;
    if (preservedIndex !== null && preservedIndex <= maxSliderIndex) {
        slider.value = preservedIndex;
        currentIndex = preservedIndex; // Den beizubehaltenden Index verwenden
        console.log(`Slider restored to preserved index: ${currentIndex}`);
    } else {
        currentIndex = Math.min(weatherManager.findCurrentTimeIndex(newWeatherData), maxSliderIndex);
        slider.value = currentIndex;
        console.log(`Slider set to current time index: ${currentIndex}`);
    }

    const { highWinds, highGusts, thunderstorms, cloudAlerts } = weatherManager.checkWeatherAlerts(newWeatherData);
    const alertIndices = [...new Set([...highWinds, ...highGusts, ...thunderstorms, ...cloudAlerts])];

    // Steuert die Sichtbarkeit des Alarm-Icons auf der Karte
    const alertIcon = document.getElementById('map-alert-icon');
    if (alertIcon) {
        alertIcon.classList.toggle('hidden', alertIndices.length === 0);
    }

    // Aktualisiert den eingefärbten Slider-Hintergrund
    displayManager.updateAlertSliderBackground(alertIndices);

    // Aktualisiert die Datums-Labels (diese Funktion muss jetzt ohne Parameter aufgerufen werden)
    await displayManager.updateSliderLabels();


    await displayManager.updateWeatherDisplay(currentIndex, 'weather-table-container', 'selectedTime');
    generateMeteogram(currentIndex); // Den bestimmten Index übergeben

    await displayManager.refreshMarkerPopup();
    if (AppState.lastAltitude !== 'N/A') {
        calculateMeanWind();
    }
    displayManager.updateModelInfoPopup();

    console.log("Model changed. Triggering recalculation of jump parameters.");
    displayManager.updateLandingPatternDisplay();
    if (Settings.state.userSettings.calculateJump) {
        calculateJump();
    }
    if (Settings.state.userSettings.showJumpRunTrack) {
        displayManager.updateJumpRunTrackDisplay();
    }
}

/**
 * Aktualisiert den Zustand von UI-Elementen, die voneinander abhängig sind.
 * (z.B. Deaktivieren von Checkboxen, wenn eine übergeordnete Funktion ausgeschaltet ist).
 */
export function updateUIState() {
    const info = document.getElementById('info');
    if (info) info.style.display = Settings.state.userSettings.showTable ? 'block' : 'none';
    const customLL = document.getElementById('customLandingDirectionLL');
    const customRR = document.getElementById('customLandingDirectionRR');
    const showJumpRunTrackCheckbox = document.getElementById('showJumpRunTrack');
    const showExitAreaCheckbox = document.getElementById('showExitAreaCheckbox');
    if (customLL) customLL.disabled = Settings.state.userSettings.landingDirection !== 'LL';
    if (customRR) customRR.disabled = Settings.state.userSettings.landingDirection !== 'RR';
    if (showJumpRunTrackCheckbox) showJumpRunTrackCheckbox.disabled = false; // Keine Sperre durch calculateJump
    if (showExitAreaCheckbox) showExitAreaCheckbox.disabled = false; // Keine Sperre durch calculateJump
}

/**
 * Aktualisiert die Jump-Master-Linie auf der Karte und die Daten im Jumpmaster-Panel.
 * Wird bei jeder neuen GPS-Position aufgerufen, wenn das Live-Tracking aktiv ist.
 * @param {object|null} [positionData=null] - Die neuesten Positionsdaten vom GPS.
 */
export function updateJumpMasterLineAndPanel(positionData = null) {
    console.log('[main-mobile] Event "tracking:positionUpdated" received. Data:', positionData);
    if (!AppState.liveMarker) {
        mapManager.clearJumpMasterLine();
        mapManager.hideLivePositionControl();
        updateJumpMasterDashboard(null);
        return;
    }

    const livePos = AppState.liveMarker.getLatLng();
    if (!livePos) return;

    const dataForUpdate = positionData || {
        latitude: livePos.lat,
        longitude: livePos.lng,
        speedMs: AppState.lastSmoothedSpeedMs,
        direction: AppState.lastDirection,
        deviceAltitude: AppState.lastDeviceAltitude,
        altitudeAccuracy: AppState.lastAltitudeAccuracy,
        accuracy: AppState.lastAccuracy
    };

    const showJML = Settings.state.userSettings.showJumpMasterLine;
    let jumpMasterLineData = null;

    if (showJML) {
        let targetPos = null;
        let targetName = '';

        if (Settings.state.userSettings.jumpMasterLineTarget === 'HARP' && AppState.harpMarker) {
            // Bei aktivem Pin auf dessen HARP-Position zeigen
            const activePin = PinManager.getActivePin();
            if (activePin) {
                targetPos = L.latLng(activePin.harpLatLng.lat, activePin.harpLatLng.lng);
                targetName = `Pin ${activePin.id}`;
            } else {
                targetPos = AppState.harpMarker.getLatLng();
                targetName = 'HARP';
            }
        } else if (AppState.currentMarker) {
            targetPos = AppState.currentMarker.getLatLng();
            targetName = 'DIP';
        }

        if (targetPos) {
            const distance = AppState.map.distance(livePos, targetPos);
            const bearing = Math.round(Utils.calculateBearing(livePos.lat, livePos.lng, targetPos.lat, targetPos.lng));
            const speedMs = dataForUpdate.speedMs > 1 ? dataForUpdate.speedMs : 1;
            const tot = Math.round(distance / speedMs);
            jumpMasterLineData = { distance, bearing, tot, target: targetName };
            mapManager.drawJumpMasterLine(livePos, targetPos);
        }
    } else {
        // Wenn die Checkbox nicht aktiv ist, sicherstellen, dass die Linie entfernt wird
        mapManager.clearJumpMasterLine();
    }

    // SAMMELT ALLE BENÖTIGTEN EINSTELLUNGEN
    const settingsForPanel = {
        heightUnit: getHeightUnit(),
        effectiveWindUnit: getWindSpeedUnit() === 'bft' ? 'kt' : getWindSpeedUnit(),
        coordFormat: getCoordinateFormat(),
        refLevel: Settings.getValue('refLevel', 'AGL')
    };

    // ERSTELLT DAS FINALE DATENOBJEKT FÜR ALLE UI-KOMPONENTEN
    const fullUpdateData = {
        ...dataForUpdate,
        showJumpMasterLine: showJML,
        jumpMasterLineData,
        ...settingsForPanel // Fügt die Einheiten hinzu
    };

    // Aktualisiert das Jumpmaster-Dashboard (inkl. der Detailansicht)
    updateJumpMasterDashboard(fullUpdateData);

    // Aktualisiert das Live-Position-Overlay auf der Karte
    mapManager.updateLivePositionControl(fullUpdateData);
}

function updateJumpMasterDashboard(data) {
    const dashboard = document.getElementById('jumpmaster-view-mobile');
    if (!dashboard) return;

    // Direkt nach dem Start des Live-Trackings (z. B. beim HEIDIS-Import) gibt es noch keine
    // Position; bis zum ersten GPS-Fix nichts berechnen statt mit null-Koordinaten zu rechnen.
    if (!data || data.latitude == null || data.longitude == null) {
        const jmlDetails = document.getElementById('jumpmaster-line-details-mobile');
        if (jmlDetails) jmlDetails.classList.add('hidden');
        return;
    }

    const mainElements = {
        coordsEl: document.getElementById('dashboard-jm-coords-mobile'),
        altitudeEl: document.getElementById('dashboard-jm-altitude-mobile'),
        directionEl: document.getElementById('dashboard-jm-direction-mobile'),
        speedEl: document.getElementById('dashboard-jm-speed-mobile'),
        varioEl: document.getElementById('dashboard-jm-vario-mobile'),
        accuracyEl: document.getElementById('dashboard-jm-accuracy-mobile')
    };

    // Prüfen, ob alle Hauptelemente vorhanden sind
    if (Object.values(mainElements).some(el => !el)) {
        console.error("Jumpmaster Dashboard: Ein oder mehrere Haupt-UI-Elemente wurden nicht gefunden. Bitte überprüfen Sie die IDs.");
        return;
    }

    const { heightUnit, effectiveWindUnit, coordFormat, refLevel, latitude, longitude, deviceAltitude, accuracy, speedMs, direction, showJumpMasterLine, jumpMasterLineData, rateOfClimbMps } = data;

    // Hauptwerte aktualisieren...
    const coords = Utils.convertCoords(latitude, longitude, coordFormat);
    let coordText;
    const formatDDM = (ddm) => `${ddm.deg}° ${ddm.min.toFixed(3)}' ${ddm.dir}`;
    const formatDMS = (dms) => `${dms.deg}°${dms.min}'${dms.sec.toFixed(0)}" ${dms.dir}`;

    if (coordFormat === 'MGRS') {
        coordText = coords.lat;
    } else if (coordFormat === 'DMS') {
        coordText = `${formatDMS(coords.lat)}, ${formatDMS(coords.lng)}`;
    } else if (coordFormat === 'DDM') {
        coordText = `${formatDDM(coords.lat)}, ${formatDDM(coords.lng)}`;
    } else {
        coordText = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
    }

    mainElements.coordsEl.textContent = coordText; mainElements.altitudeEl.textContent = deviceAltitude !== null ? `${Math.round(Utils.convertHeight(deviceAltitude - (refLevel === 'AGL' ? AppState.lastAltitude || 0 : 0), heightUnit))} ${heightUnit}` : "N/A";
    mainElements.directionEl.textContent = Utils.formatDirectionOutput(direction, latitude, longitude, false);
    const displaySpeed = Utils.convertWind(speedMs, effectiveWindUnit, 'm/s');
    mainElements.speedEl.textContent = `${Number.isFinite(displaySpeed) ? displaySpeed.toFixed(1) : 'N/A'} ${effectiveWindUnit}`;
    mainElements.accuracyEl.textContent = `± ${Math.round(Utils.convertHeight(accuracy, heightUnit))} ${heightUnit}`;
    if (mainElements.varioEl) {
        const varioUnit = heightUnit === 'ft' ? 'ft/min' : 'm/s';
        let displayVario = 'N/A';
        mainElements.varioEl.classList.remove('vario-climb', 'vario-descent');

        if (rateOfClimbMps !== null && Number.isFinite(rateOfClimbMps)) {
            if (varioUnit === 'ft/min') {
                displayVario = (rateOfClimbMps * 196.85).toFixed(0);
            } else {
                displayVario = rateOfClimbMps.toFixed(1);
            }

            // Farbliche Kennzeichnung
            if (rateOfClimbMps > 0.5) {
                mainElements.varioEl.classList.add('vario-climb');
            } else if (rateOfClimbMps < -0.5) {
                mainElements.varioEl.classList.add('vario-descent');
            }
        }
        mainElements.varioEl.textContent = `${displayVario} ${varioUnit}`;
    }

    const dipBtn = document.getElementById('jml-target-dip-btn');
    const harpBtn = document.getElementById('jml-target-harp-btn');
    if (dipBtn && harpBtn) {
        dipBtn.classList.toggle('active', Settings.state.userSettings.jumpMasterLineTarget === 'DIP');
        harpBtn.classList.toggle('active', Settings.state.userSettings.jumpMasterLineTarget === 'HARP');
        harpBtn.style.opacity = AppState.harpMarker ? 1 : 0.5;
    }

    const jmlDetails = document.getElementById('jumpmaster-line-details-mobile');
    if (jmlDetails) {
        jmlDetails.classList.toggle('hidden', !showJumpMasterLine);

        if (showJumpMasterLine && jumpMasterLineData) {
            // DETAILLIERTE PRÜFUNG: Jedes Element einzeln prüfen und loggen, falls es fehlt.
            const detailElements = {
                targetLabel: document.getElementById('dashboard-jm-target-label-mobile'),
                bearingEl: document.getElementById('dashboard-jm-bearing-mobile'),
                distanceEl: document.getElementById('dashboard-jm-distance-mobile'),
                totEl: document.getElementById('dashboard-jm-tot-mobile')
            };

            let allDetailsFound = true;
            for (const key in detailElements) {
                if (!detailElements[key]) {
                    console.error(`Jumpmaster Dashboard Fehler: Das Detail-Element für '${key}' (erwartete ID: ${key.replace('El', '-mobile').replace('targetLabel', 'dashboard-jm-target-label-mobile')}) wurde nicht in der index.html gefunden!`);
                    allDetailsFound = false;
                }
            }

            if (allDetailsFound) {
                detailElements.targetLabel.textContent = I18n.t('jumpmaster.jml_to', { target: jumpMasterLineData.target });
                detailElements.bearingEl.textContent = Utils.formatDirectionOutput(jumpMasterLineData.bearing, latitude, longitude, false);
                detailElements.distanceEl.textContent = `${Math.round(Utils.convertHeight(jumpMasterLineData.distance, heightUnit))} ${heightUnit}`;
                detailElements.totEl.textContent = jumpMasterLineData.tot < 1200 ? `X - ${jumpMasterLineData.tot} s` : 'N/A';
            }
        }
    }
}

/**
 * Classifies the descent-rate quality used by the Range and Glide-Ratio(Ist) tiles.
 * Pure function — no DOM/AppState access — so it is unit-testable in isolation.
 * @param {number} descentRateMps - positive when descending, computed as -rateOfClimbMps.
 * @returns {'ok'|'climbing'|'below_threshold'}
 */
export function getDescentRateStatus(descentRateMps) {
    if (descentRateMps <= 0) return 'climbing';
    if (descentRateMps <= 0.1) return 'below_threshold';
    return 'ok';
}

/**
 * Updates the dashboard panel with the latest live tracking data,
 * including glide ratios.
 * @param {object} data - The position data from the tracking event.
 */
function updateDashboardPanel(data) {
    if (!data) return;

    const { latitude, longitude, deviceAltitude, speedMs, rateOfClimbMps, direction } = data;
    // rateOfClimbMps ist negativ beim Sinken; Reichweite/Gleitzahl brauchen eine positive Sinkrate.
    const descentRateMps = typeof rateOfClimbMps === 'number' ? -rateOfClimbMps : 0;

    // --- Altitude & Range ---
    const altitudeEl = document.getElementById('dashboard-altitude');
    const altitudeUnitEl = document.getElementById('dashboard-altitude-unit');
    const rangeEl = document.getElementById('dashboard-range');
    const rangeUnitEl = document.getElementById('dashboard-range-unit');
    const heightUnit = getHeightUnit();

    if (deviceAltitude !== null && altitudeEl && altitudeUnitEl) {
        const altitudeAGL = deviceAltitude - (AppState.lastAltitude || 0);
        const displayAltitude = Math.round(Utils.convertHeight(altitudeAGL, heightUnit));
        altitudeEl.textContent = displayAltitude;
        altitudeUnitEl.textContent = `${heightUnit} ${I18n.t('dashboard.above_dip')}`;

        if (rangeEl && rangeUnitEl) {
            const rangeStatus = getDescentRateStatus(descentRateMps);
            if (rangeStatus === 'ok') {
                const timeToGround = altitudeAGL / descentRateMps;
                const rangeMeters = speedMs * timeToGround;

                let displayRange;
                let displayUnit;

                if (heightUnit === 'ft') {
                    const rangeFeet = Utils.convertHeight(rangeMeters, 'ft');
                    if (rangeFeet > 5280) { // Wenn über eine Meile
                        displayRange = (rangeFeet / 5280).toFixed(1);
                        displayUnit = 'mi';
                    } else {
                        displayRange = Math.round(rangeFeet);
                        displayUnit = 'ft';
                    }
                } else { // Standard 'm'
                    if (rangeMeters > 1000) {
                        displayRange = (rangeMeters / 1000).toFixed(1);
                        displayUnit = 'km';
                    } else {
                        displayRange = Math.round(rangeMeters);
                        displayUnit = 'm';
                    }
                }
                rangeEl.textContent = displayRange;
                rangeUnitEl.textContent = displayUnit;
                rangeUnitEl.classList.remove('status-hint');
            } else {
                rangeEl.textContent = "---";
                rangeUnitEl.textContent = I18n.t('dashboard.status_' + rangeStatus);
                rangeUnitEl.classList.add('status-hint');
            }
        }
    } else if (rangeEl && rangeUnitEl) {
        rangeEl.textContent = "---";
        rangeUnitEl.textContent = I18n.t('dashboard.status_no_altitude');
        rangeUnitEl.classList.add('status-hint');
    }

    // --- Speed, Direction, Bearing, Distance, Glide Ratios ---
    const speedEl = document.getElementById('dashboard-speed');
    const speedUnitEl = document.getElementById('dashboard-speed-unit');
    const windUnit = getWindSpeedUnit();
    if (speedMs !== null && speedEl && speedUnitEl) {
        const displaySpeed = Utils.convertWind(speedMs, windUnit, 'm/s');
        speedEl.textContent = windUnit === 'bft' ? Math.round(displaySpeed) : displaySpeed.toFixed(0);
        speedUnitEl.textContent = windUnit;
    }

    const directionEl = document.getElementById('dashboard-direction');
    if (direction !== 'N/A' && directionEl) {
        directionEl.textContent = Utils.formatDirectionOutput(direction, latitude, longitude, false);
    }

    const dipMarker = AppState.currentMarker;
    const bearingEl = document.getElementById('dashboard-bearing');
    const distanceEl = document.getElementById('dashboard-distance');
    const distanceUnitEl = document.getElementById('dashboard-distance-unit');
    let distanceMeters = null;

    if (dipMarker && bearingEl && distanceEl && distanceUnitEl) {
        const livePos = L.latLng(latitude, longitude);
        const dipPos = dipMarker.getLatLng();
        distanceMeters = livePos.distanceTo(dipPos);

        let displayDistance;
        let displayDistUnit;

        if (heightUnit === 'ft') {
            const distanceFeet = Utils.convertHeight(distanceMeters, 'ft');
            if (distanceFeet > 5280) { // Wenn über eine Meile
                displayDistance = (distanceFeet / 5280).toFixed(1);
                displayDistUnit = 'mi';
            } else {
                displayDistance = Math.round(distanceFeet);
                displayDistUnit = 'ft';
            }
        } else { // Standard 'm'
            if (distanceMeters > 1000) {
                displayDistance = (distanceMeters / 1000).toFixed(1);
                displayDistUnit = 'km';
            } else {
                displayDistance = Math.round(distanceMeters);
                displayDistUnit = 'm';
            }
        }

        distanceEl.textContent = displayDistance;
        distanceUnitEl.textContent = displayDistUnit;

        const bearing = Utils.calculateBearing(latitude, longitude, dipPos.lat, dipPos.lng);
        bearingEl.textContent = Utils.formatDirectionOutput(bearing, latitude, longitude, false);
    }

    const glideRequiredEl = document.getElementById('dashboard-glide-required');
    const glideCurrentEl = document.getElementById('dashboard-glide-current');
    const glideCurrentStatusEl = document.getElementById('dashboard-glide-current-status');
    let requiredRatio = null;
    let currentRatio = null;

    if (dipMarker && distanceMeters !== null && glideRequiredEl) {
        const dipAltitude = AppState.lastAltitude || 0;
        const altitudeDifference = deviceAltitude - dipAltitude;
        if (altitudeDifference > 1) {
            requiredRatio = distanceMeters / altitudeDifference;
            glideRequiredEl.textContent = requiredRatio.toFixed(1);
        } else {
            glideRequiredEl.textContent = "---";
        }
    }

    if (glideCurrentEl && speedMs <= 0) {
        glideCurrentEl.textContent = "---";
        if (glideCurrentStatusEl) {
            glideCurrentStatusEl.textContent = I18n.t('dashboard.status_no_speed');
            glideCurrentStatusEl.classList.add('status-hint');
        }
    } else if (glideCurrentEl) {
        const glideStatus = getDescentRateStatus(descentRateMps);
        if (glideStatus === 'ok') {
            currentRatio = speedMs / descentRateMps;
            glideCurrentEl.textContent = currentRatio.toFixed(1);
            if (glideCurrentStatusEl) {
                glideCurrentStatusEl.textContent = '';
                glideCurrentStatusEl.classList.remove('status-hint');
            }
        } else {
            glideCurrentEl.textContent = "---";
            if (glideCurrentStatusEl) {
                glideCurrentStatusEl.textContent = I18n.t('dashboard.status_' + glideStatus);
                glideCurrentStatusEl.classList.add('status-hint');
            }
        }
    }

    if (glideCurrentEl && requiredRatio !== null && currentRatio !== null) {
        const tolerance = 0.10 * requiredRatio;
        glideCurrentEl.classList.remove('glide-good', 'glide-ok', 'glide-bad');
        if (currentRatio > requiredRatio + tolerance) {
            glideCurrentEl.classList.add('glide-good');
        } else if (currentRatio < requiredRatio - tolerance) {
            glideCurrentEl.classList.add('glide-bad');
        } else {
            glideCurrentEl.classList.add('glide-ok');
        }
    } else if (glideCurrentEl) {
        glideCurrentEl.classList.remove('glide-good', 'glide-ok', 'glide-bad');
    }
}

// =================================================================
//  6. EVENT LISTENER SETUP
// =================================================================
// Beschreibung: Hier werden alle Event-Listener der Anwendung registriert.
// Diese Funktionen werden nur einmal beim Start in `DOMContentLoaded` aufgerufen.
// Sie lauschen auf Benutzerinteraktionen und System-Events und rufen die
// entsprechenden Controller-Funktionen auf.

/**
 * Registriert alle globalen Event-Listener für die Anwendung.
 * Dies umfasst benutzerdefinierte Events wie 'map:moved' oder 'ui:settingChanged'
 * sowie DOM-Events, die von verschiedenen UI-Komponenten ausgelöst werden.
 */
function setupAppEventListeners() {
    console.log("[App] Setting up application event listeners...");

    document.addEventListener('i18n:loaded', async () => {
        console.log("[main-web] Language changed, updating dynamic UI components.");

        const searchInput = document.getElementById('locationSearchInput');
        if (searchInput) {
            searchInput.placeholder = I18n.t('search.placeholder');
        }

        const jumpRunDirectionInput = document.getElementById('jumpRunTrackDirection');
        if (jumpRunDirectionInput) {
            jumpRunDirectionInput.placeholder = I18n.t('planner.calculated');
        }

        const harpCoordInput = document.getElementById('harpCoordInput');
        if (harpCoordInput) {
            harpCoordInput.placeholder = I18n.t('planner.harp_coordinates_placeholder');
        }

        const favInput = document.getElementById('favoriteNameInput');
        if (favInput) {
            favInput.placeholder = I18n.t('modals.favorite_name');
        }

        // Prüfen, ob wir überhaupt schon Wetterdaten geladen haben
        if (AppState.weatherData && AppState.lastLat && AppState.lastLng) {
            const sliderIndex = getSliderValue();

            // 1. Wettertabelle und Windspinne komplett neu generieren (mit neuer Sprache)
            await displayManager.updateWeatherDisplay(sliderIndex, 'weather-table-container', 'selectedTime');

            // 2. Meteogramme (Upper Air / Surface Charts) neu zeichnen, um deren Titel zu übersetzen
            generateMeteogram(sliderIndex);

            // 3. Popups auf der Karte neu rendern (z.B. "Lat/Lng" vs "Breite/Länge")
            await displayManager.refreshMarkerPopup();

            // 4. Tooltips der Sprung-Elemente (Landemuster, Jump Run) neu berechnen
            displayManager.updateLandingPatternDisplay();
            if (Settings.state.userSettings.showJumpRunTrack) {
                displayManager.updateJumpRunTrackDisplay();
            }
            if (Settings.state.userSettings.calculateJump) {
                calculateJump();
            }
        }
    });

    document.addEventListener('map:moved', () => {
        console.log('[main-mobile] Map has moved or zoomed. Updating visualizations based on new view.');

        const currentZoom = AppState.map.getZoom();

        if (Settings.state.userSettings.calculateJump && AppState.weatherData && AppState.lastLat) {
            if (currentZoom < UI_DEFAULTS.MIN_ZOOM || currentZoom > UI_DEFAULTS.MAX_ZOOM) {
                mapManager.drawJumpVisualization(null); // This hides the circles
            } else {
                // This is the missing part: redraw the circles when zooming back in
                calculateJump();
            }
        }
        if (Settings.state.userSettings.showJumpRunTrack) {
            if (currentZoom < UI_DEFAULTS.MIN_ZOOM || currentZoom > UI_DEFAULTS.MAX_ZOOM) {
                mapManager.drawJumpRunTrack(null); // JRT ausblenden
            } else {
                displayManager.updateJumpRunTrackDisplay();
            }
        }
        if (Settings.state.userSettings.showLandingPattern) {
            displayManager.updateLandingPatternDisplay();
        }
        if (Settings.state.userSettings.selectedEnsembleModels.length > 0) {
            if (currentZoom < UI_DEFAULTS.MIN_ZOOM || currentZoom > UI_DEFAULTS.MAX_ZOOM) {
                // `clearEnsembleVisualizations` aus dem `ensembleManager` aufrufen.
                EnsembleManager.clearEnsembleVisualizations();
            } else {
                // `processAndVisualizeEnsemble` mit dem aktuellen Slider-Wert aufrufen, um die Visualisierungen neu zu zeichnen.
                EnsembleManager.processAndVisualizeEnsemble(getSliderValue(), getInterpolationStep());
            }
        }
        cacheVisibleTiles({
            map: AppState.map,
            baseMaps: AppState.baseMaps,
        });
    });

    document.addEventListener('favorites:updated', (event) => {
        const { favorites } = event.detail;
        console.log('[App] Favorites updated, redrawing markers on map.');
        mapManager.updateFavoriteMarkers(favorites);
    });

    document.addEventListener('tracking:started', () => {
        const jumpMasterCheckbox = document.getElementById('showJumpMasterLine');
        if (jumpMasterCheckbox) {
            jumpMasterCheckbox.disabled = false;
            jumpMasterCheckbox.style.opacity = '1';
            jumpMasterCheckbox.title = '';
        }
    });

    document.addEventListener('tracking:stopped', () => {
        const jumpMasterCheckbox = document.getElementById('showJumpMasterLine');
        if (jumpMasterCheckbox) {
            jumpMasterCheckbox.checked = false;
            jumpMasterCheckbox.disabled = true;
            jumpMasterCheckbox.style.opacity = '0.5';
            jumpMasterCheckbox.title = I18n.t('jumpmaster.enable_tracking_hint');
        }
        if (Settings.state.userSettings.showJumpMasterLine) {
            Settings.state.userSettings.showJumpMasterLine = false;
            Settings.save();
        }
        updateJumpMasterLineAndPanel();
    });

    document.addEventListener('track:loaded', async (event) => {
        const loadingElement = document.getElementById('loading');
        try {
            if (!event || !event.detail) {
                Utils.handleError(I18n.t('tracks.error_invalid_data'));
                return;
            }

            const { lat, lng, altitude, timestamp, historicalDate, jumpPlan, summary } = event.detail;
            console.log('[main-mobile] Event "track:loaded" empfangen, starte Aktionen.');

            // Bei geplanten Sprüngen (HEIDIS) hat der Nutzer entschieden, ob Wetterdaten geladen werden
            // (ohne Internet im Flieger bleiben die vorhandenen Wetterdaten aktiv).
            const loadWeather = !jumpPlan || jumpPlan.loadWeather;

            if (historicalDate && loadWeather) {
                console.log("Historischer Track geladen, deaktiviere Autoupdate.");
                const autoupdateCheckbox = document.getElementById('autoupdateCheckbox');
                if (autoupdateCheckbox) {
                    autoupdateCheckbox.checked = false;
                }
                // Stoppe den laufenden Autoupdate-Prozess
                AutoupdateManager.stopAutoupdate();
                // Speichere die neue Einstellung
                Settings.state.userSettings.autoupdate = false;
                Settings.save();
                Utils.handleMessage(I18n.t('autoupdate.historical_track_loaded_warning'));
            }

            // createOrUpdateMarker also sets lastAltitude (terrain elevation), which we await here
            await mapManager.createOrUpdateMarker(lat, lng);
            // Ohne Internet liefert die Geländeabfrage nichts – dann die Bodenhöhe aus dem Track behalten.
            if (AppState.lastAltitude === 'N/A' && typeof altitude === 'number') {
                AppState.lastAltitude = altitude;
            }

            // Geplanter Sprung (HEIDIS): HARP, Absetzstrecke und Höhen sofort übernehmen – noch vor der
            // Wetterabfrage. Sie hängen nur vom DIP und seiner Bodenhöhe ab, und so steht der Plan auch
            // bei langsamem Wetterserver oder ohne Internet im Flieger gleich bereit. Absetzstrecke und
            // Sprungberechnung werden nach dem Laden der Wetterdaten unten neu gerechnet.
            if (jumpPlan) {
                trackManager.applyImportedJumpPlan(jumpPlan);
                // Beim Import ist meist das Track-Panel offen (Karte ausgeblendet) – Popup daher nicht öffnen.
                mapManager.placeHarpMarker(jumpPlan.harp.lat, jumpPlan.harp.lng, false);
                // Geplante Punkte vor versehentlichem Verschieben schützen ("Punkte sperren").
                const lockCheckbox = document.getElementById('lockInteractionCheckbox');
                if (lockCheckbox && !lockCheckbox.checked) {
                    lockCheckbox.checked = true;
                    lockCheckbox.dispatchEvent(new Event('change'));
                }
                // Live-Tracking starten und JML auf den HARP richten.
                trackManager.startJumpPlanLiveTracking();
                Utils.handleMessage(I18n.t('tracks.jump_plan_applied'));
            }

            let weatherLoaded = false;
            if (loadWeather) {
                // historicalDate erzwingt historische Daten für das Track-Datum – auch bei Tracks vom selben Tag.
                const newWeatherData = await weatherManager.fetchWeatherForLocation(lat, lng, timestamp, historicalDate);

                // Ohne neue Wetterdaten wären die alten (Forecast-)Daten weiterhin aktiv.
                // Das würde einen historischen Track vortäuschen (Slider bliebe auf dem aktuellen
                // Datum, Picker/Warnung wären aber gesetzt). Daher hier abbrechen und Fehler zeigen.
                // Einen geplanten Sprung trotzdem mit den vorhandenen Wetterdaten übernehmen.
                if (!newWeatherData) {
                    Utils.handleError(I18n.t('messages.weather_fetch_error'));
                    if (!jumpPlan) return;
                } else {
                    AppState.weatherData = newWeatherData;
                    weatherLoaded = true;

                    const slider = document.getElementById('timeSlider');
                    if (slider && AppState.weatherData.time && timestamp) {
                        slider.max = AppState.weatherData.time.length - 1;
                        slider.disabled = slider.max <= 0;
                        // findTimeIndex vergleicht auf "YYYY-MM-DDTHH"-Ebene und ist damit unabhängig
                        // davon, ob die API-Zeiten ein "Z"-Suffix tragen (UTC-sicher, kein new Date()-Drift).
                        slider.value = weatherManager.findTimeIndex(AppState.weatherData, timestamp);
                    }
                }
            }
            console.log("Performing specific updates after track load...");
            if (AppState.weatherData) {
                await displayManager.updateWeatherDisplay(getSliderValue(), 'weather-table-container', 'selectedTime');
            }
            await displayManager.refreshMarkerPopup();
            if (AppState.lastAltitude !== 'N/A') {
                calculateMeanWind();
                if (Settings.state.userSettings.calculateJump) {
                    calculateJump();
                }
                displayManager.updateLandingPatternDisplay();
            }
            // Die Absetzstrecke des geplanten Sprungs wurde schon vor der Wetterabfrage gezeichnet;
            // mit den neuen Winddaten neu zeichnen (Anfluglänge hängt von der Grundgeschwindigkeit ab).
            if (jumpPlan && weatherLoaded) {
                displayManager.updateJumpRunTrackDisplay();
            }
            //            updateJumpMasterLineAndPanel();

            const infoEl = document.getElementById('info');
            if (infoEl && summary) {
                const modelDisplayRegex = /(<br><strong>Available Models:<\/strong><ul>.*?<\/ul>|<br><strong>Available Models:<\/strong> None)/s;
                const modelInfoMatch = infoEl.innerHTML.match(modelDisplayRegex);
                infoEl.innerHTML = summary + (modelInfoMatch ? modelInfoMatch[0] : '');
            }

            if (historicalDate && weatherLoaded) {
                const historicalDatePicker = document.getElementById('historicalDatePicker');
                if (historicalDatePicker) historicalDatePicker.value = historicalDate;
            }

        } catch (error) {
            console.error('Error processing track:loaded:', error);
            Utils.handleError(I18n.t('tracks.error_loading_completely'));
        } finally {
            if (loadingElement) {
                loadingElement.style.display = 'none';
            }
        }
    });

    document.addEventListener('tracking:positionUpdated', (event) => {
        console.log('[main-mobile] Event "tracking:positionUpdated" received. Data:', event.detail);
        updateJumpMasterLineAndPanel(event.detail);
        updateDashboardPanel(event.detail);
        mapManager.updateLiveFollow(event.detail.latitude, event.detail.longitude);
        mapManager.updateHeadingUp(event.detail.gpsHeading, event.detail.directionDeg, event.detail.speedMs);
        if (AppState.isAutoRecording) {
            SensorManager.checkLanding(event.detail.rateOfClimbMps, { lat: event.detail.latitude, lng: event.detail.longitude });
        }
    });

    document.addEventListener('jml:targetChanged', () => {
        updateJumpMasterLineAndPanel();
    });

    document.addEventListener('harp:updated', () => {
        console.log('[App] HARP has been updated, resetting offsets and triggering JRT recalculation.');

        setInputValueSilently('jumpRunTrackOffset', 0);
        setInputValueSilently('jumpRunTrackForwardOffset', 0);
        updateOffsetNmHints();

        // Bestehende Logik zum Neuzeichnen des Tracks und der JM-Linie
        displayManager.updateJumpRunTrackDisplay();
        // Die folgende Zeile ist nur in main-mobile.js relevant
        if (typeof updateJumpMasterLineAndPanel === 'function') {
            updateJumpMasterLineAndPanel();
        }
    });

    document.addEventListener('ui:sliderChanged', async (e) => {
        console.log("[main-mobile] Event 'ui:sliderChanged' empfangen, spezifische Updates werden ausgeführt.");
        // Terrain-Analyse invalidieren, da sich die Winddaten geändert haben
        AppState.terrainDangerousPoints = null;
        AppState.terrainAllPoints = null;
        AppState.terrainAnalysisCache = null;
        mapManager.clearTerrainWarning();
        const terrainBtn = document.getElementById('analyzeTerrainButton');
        if (terrainBtn) {
            terrainBtn.classList.remove('btn-success', 'btn-danger');
            terrainBtn.classList.add('btn-secondary');
        }

        if (AppState.isLandingDirectionLocked) {
            displayWarning(I18n.t('messages.landing_direction_locked'));
        }

        try {
            const sliderIndex = getSliderValue();

            // Radar ausblenden wenn Timeslider in der Zukunft
            if (AppState.weatherData?.time?.[sliderIndex]) {
                RainRadar.handleTimeChange(AppState.weatherData.time[sliderIndex]);
            }

            if (AppState.weatherData && AppState.lastLat && AppState.lastLng) {
                // 1. Die Haupt-Wettertabelle anzeigen lassen
                await displayManager.updateWeatherDisplay(sliderIndex, 'weather-table-container', 'selectedTime');
                debouncedGenerateMeteogram(sliderIndex);
                // 2. Das Popup des Markers aktualisieren lassen
                await displayManager.refreshMarkerPopup();
                // 3. Die Mittelwind-Berechnung UND Anzeige durchführen
                if (AppState.lastAltitude !== 'N/A') {
                    calculateMeanWind();
                }
                // 4. Das Landemuster anzeigen lassen
                displayManager.updateLandingPatternDisplay();
                // 5. Die Sprung-Visualisierungen steuern
                if (Settings.state.userSettings.calculateJump) {
                    calculateJump();
                }
                // 6. Den Jump Run Track steuern
                if (Settings.state.userSettings.showJumpRunTrack) {
                    displayManager.updateJumpRunTrackDisplay();
                }

                EnsembleManager.processAndVisualizeEnsemble(sliderIndex, getInterpolationStep());
            }
        } catch (error) {
            console.error('Error during slider update:', error);
            displayError(I18n.t('messages.slider_update_error', { error: error.message }));
        }
    });

    document.addEventListener('ui:sliderChangeFinished', (e) => {
        console.log("[main-mobile] Event 'ui:sliderChangeFinished' empfangen.");

        // HIER kommt die Warn-Logik hin.
        // Sie wird jetzt nur einmal ausgelöst, wenn der Benutzer den Slider loslässt.
        if (AppState.isLandingDirectionLocked) {
            displayWarning(I18n.t('messages.landing_direction_locked'));
        }
    });

    document.addEventListener('ui:radioGroupChanged', async (e) => {
        const { name } = e.detail;
        console.log(`[main-mobile] Radio group '${name}' changed. Performing specific updates.`);

        const sliderIndex = getSliderValue();
        // Zuerst führen wir Aktionen aus, die fast immer nötig sind,
        // oder die die Grundlage für weitere Berechnungen bilden.
        if (['refLevel', 'heightUnit', 'temperatureUnit', 'windUnit'].includes(name)) {
            await displayManager.updateWeatherDisplay(getSliderValue(), 'weather-table-container', 'selectedTime');
        }
        // Jetzt steuern wir spezifische Aktionen basierend auf der geänderten Einstellung
        switch (name) {
            case 'heightUnit':
                // Ihr Wunsch: Koordinaten-Anzeige bei Mausover aktualisieren
                if (AppState.lastMouseLatLng) {
                    const { lat, lng } = AppState.lastMouseLatLng;
                    const coordFormat = getCoordinateFormat();
                    let coordText = coordFormat === 'MGRS' ? `MGRS: ${Utils.decimalToMgrs(lat, lng)}` : `Lat: ${lat.toFixed(5)}, Lng: ${lng.toFixed(5)}`;
                    Utils.debouncedGetElevationAndQFE(lat, lng, { lat, lng }, ({ elevation, qfe }, requestLatLng) => {
                        if (AppState.lastMouseLatLng && Math.abs(AppState.lastMouseLatLng.lat - requestLatLng.lat) < 0.05) {
                            const heightUnit = getHeightUnit(); // Holt die *neue* Einheit
                            let displayElevation = (elevation !== 'N/A') ? Math.round(Utils.convertHeight(elevation, heightUnit)) : 'N/A';
                            AppState.coordsControl.update(`${coordText}<br>Elevation: ${displayElevation} ${displayElevation === 'N/A' ? '' : heightUnit}`);
                        }
                    });
                }
                //GPX-Tooltips aktualisieren (Logik bleibt hier, wird bei Bedarf getriggert)
                if (AppState.gpxLayer && AppState.gpxPoints.length > 0) {
                    const groundAltitude = AppState.lastAltitude !== 'N/A' && !isNaN(AppState.lastAltitude) ? parseFloat(AppState.lastAltitude) : null;
                    const windUnit = getWindSpeedUnit();
                    const heightUnit = getHeightUnit();
                    AppState.gpxLayer.eachLayer(layer => {
                        if (layer instanceof L.Polyline) {
                            layer.on('mousemove', function (e) {
                                const latlng = e.latlng;
                                let closestPoint = AppState.gpxPoints[0];
                                let minDist = Infinity;
                                let closestIndex = 0;
                                AppState.gpxPoints.forEach((p, index) => {
                                    const dist = Math.sqrt(Math.pow(p.lat - latlng.lat, 2) + Math.pow(p.lng - latlng.lng, 2));
                                    if (dist < minDist) {
                                        minDist = dist;
                                        closestPoint = p;
                                        closestIndex = index;
                                    }
                                });
                                layer.setTooltipContent(Utils.getTooltipContent(closestPoint, closestIndex, AppState.gpxPoints, groundAltitude, windUnit, heightUnit)).openTooltip(latlng);
                            });
                        }
                    });
                }

            case 'windUnit':
            case 'refLevel':
                // Diese Einheiten beeinflussen alle Berechnungen
                calculateMeanWind();
                calculateJump();
                displayManager.updateLandingPatternDisplay();
                updateJumpMasterLineAndPanel();
                generateMeteogram(sliderIndex);
                await displayManager.refreshMarkerPopup(); // Das Popup muss auch die neuen Einheiten zeigen
                break;

            case 'temperatureUnit':
                generateMeteogram(sliderIndex);
            case 'coordFormat':
                // Beeinflusst nur das Marker-Popup und das Live-Tracking Panel
                await displayManager.refreshMarkerPopup();
                updateJumpMasterLineAndPanel();
                break;

            case 'landingDirection':
                // Beeinflusst das UI-State und das Landemuster
                updateUIState();
                displayManager.updateLandingPatternDisplay();
                calculateJump(); // Auch die Exit-Kreise und die blauen Kreise müssen neu berechnet werden
                if (AppState.map) { AppState.map.invalidateSize(); }
                break;

            case 'patternShape':
                // Label des ersten Legs (Downwind ↔ Upwind) anpassen, Muster und Exit-Kreise neu berechnen
                updatePlannerUnits(Settings.state.userSettings.heightUnit, false);
                displayManager.updateLandingPatternDisplay();
                calculateJump();
                break;

            // Für 'temperatureUnit', 'timeZone', 'downloadFormat' ist keine zusätzliche Aktion nötig,
            // da das `updateWeatherDisplay` am Anfang bereits alles Notwendige erledigt.
        }
    });

    document.addEventListener('ui:inputChanged', async (e) => {
        const { name, value } = e.detail;
        console.log(`[main-mobile] Input for '${name}' changed to '${value}'.`);

        switch (name) {
            // --- Spezialfall: Flugzeuggeschwindigkeit ---
            case 'aircraftSpeedKt':
                const separation = JumpPlanner.getSeparationFromTAS(value);
                setInputValueSilently('jumperSeparation', separation);
                Settings.state.userSettings.jumperSeparation = separation;
                Settings.save();
                if (AppState.weatherData) {
                    debouncedCalculateJump();
                    EnsembleManager.processAndVisualizeEnsemble(getSliderValue());
                }
                displayManager.updateJumpRunTrackDisplay();
                break;

            // --- Geländeabstand geändert: Heatmap live aktualisieren ---
            case 'terrainClearance':
                if (AppState.terrainDangerousPoints !== null && AppState.terrainAllPoints) {
                    const heightUnit = getHeightUnit();
                    const rawVal = parseInt(value) || 100;
                    const newClearance = heightUnit === 'ft' ? Utils.convertFeetToMeters(rawVal) : rawVal;
                    AppState.terrainRequiredClearance = newClearance;
                    AppState.terrainDangerousPoints = AppState.terrainAllPoints
                        .filter(p => p.clearance < newClearance);
                    mapManager.drawTerrainHeatmap(AppState.terrainAllPoints, newClearance);
                }
                break;

            //Eigener Fall für die Cut-Away-Höhe ---
            case 'cutAwayAltitude':
                if (AppState.weatherData && AppState.cutAwayLat !== null) {
                    calculateJump();
                }
                break;

            // --- Fälle, die den kompletten Sprungablauf und das Landemuster beeinflussen ---
            case 'openingAltitude':
            case 'exitAltitude':
            case 'safetyHeight':
            case 'numberOfJumpers':
            case 'jumperSeparation':
            case 'canopySpeed':
            case 'descentRate':
            case 'legHeightFinal':
            case 'legHeightBase':
            case 'legHeightDownwind':
                AppState.terrainDangerousPoints = null;
        AppState.terrainAllPoints = null;
                AppState.terrainAnalysisCache = null;
                if (AppState.weatherData) {
                    calculateJump();
                    displayManager.updateLandingPatternDisplay();
                    EnsembleManager.processAndVisualizeEnsemble(getSliderValue());
                }
                break;

            // ... (die restlichen cases bleiben wie im vorherigen Schritt) ...
            case 'jumpRunTrackDirection':
                // Offsets bei manueller Richtungsänderung zurücksetzen
                Settings.state.userSettings.jumpRunTrackOffset = 0;
                Settings.state.userSettings.jumpRunTrackForwardOffset = 0;
                setInputValueSilently('jumpRunTrackOffset', 0);
                setInputValueSilently('jumpRunTrackForwardOffset', 0);
                Settings.save(); // Wichtig: Geänderte Offsets speichern

                if (AppState.weatherData) {
                    displayManager.updateJumpRunTrackDisplay();
                    calculateJump(); // Exit Circles SOFORT neu berechnen
                }
                break;

            case 'jumpRunTrackOffset':
            case 'jumpRunTrackForwardOffset':
                if (AppState.weatherData) {
                    displayManager.updateJumpRunTrackDisplay();
                    calculateJump(); // Auch bei Offset-Änderung Kreise neu berechnen
                }
                break;

            case 'lowerLimit':
            case 'upperLimit':
            case 'interpStep':
                if (AppState.weatherData) {
                    await displayManager.updateWeatherDisplay(getSliderValue(), 'weather-table-container', 'selectedTime');
                    calculateMeanWind();
                }
                break;

            case 'customLandingDirectionLL':
            case 'customLandingDirectionRR':
                if (AppState.weatherData) {
                    displayManager.updateLandingPatternDisplay();
                    calculateJump(); // Exit Circles und blaue Kreise müssen neu berechnet werden
                    if (AppState.map) { AppState.map.invalidateSize(); }
                }
                break;

            case 'historicalDatePicker':
                if (AppState.lastLat && AppState.lastLng) {
                    const isoTime = value ? `${value}T00:00:00Z` : null;
                    const newWeatherData = await weatherManager.fetchWeatherForLocation(AppState.lastLat, AppState.lastLng, isoTime);
                    if (newWeatherData) {
                        await updateUIWithNewWeatherData(newWeatherData);
                    }
                }
                break;
        }
    });

    document.addEventListener('ui:showJumpMasterLineChanged', () => {
        updateJumpMasterLineAndPanel();
    });

    document.addEventListener('ui:modelChanged', async (e) => {
        console.log(`[main-mobile] Model changed to ${e.detail.model}. Fetching new data.`);

        if (AppState.lastLat && AppState.lastLng) {
            const timeIndexToPreserve = getSliderValue();
            // Der Zeitpunkt eines Eigenen Profils (oft Jahre alt) darf beim Wechsel zurück zu
            // Modelldaten nicht übernommen werden – sonst würden historische Daten geladen.
            const currentTime = AppState.lastDataSource === 'custom-profile'
                ? null
                : AppState.weatherData?.time?.[timeIndexToPreserve] || null;

            const newWeatherData = await weatherManager.fetchWeatherForLocation(AppState.lastLat, AppState.lastLng, currentTime);
            if (newWeatherData) {
                await updateUIWithNewWeatherData(newWeatherData, currentTime);
            }
        } else {
            Utils.handleError(I18n.t('map.select_position'));
        }
    });

    document.addEventListener('ui:jumpFeatureChanged', () => {
        console.log("[main-mobile] Jump feature changed, recalculating jump.");
        if (AppState.weatherData && AppState.lastLat && AppState.lastLng && Settings.state.userSettings.calculateJump) {
            calculateJump();
        }
    });

    document.addEventListener('ui:showJumpRunTrackChanged', (e) => {
        const isChecked = e.detail.checked;

        if (isChecked) {
            // Wenn die Box aktiviert wird, zeichne den Track.
            // Die Logik hier verwendet jetzt entweder den berechneten Wert 
            // oder einen neu eingegebenen benutzerdefinierten Wert.
            displayManager.updateJumpRunTrackDisplay();
        } else {
            // 1. Die Visualisierung von der Karte entfernen.
            mapManager.drawJumpRunTrack(null);

            // 2. Die benutzerdefinierte Richtung und das Eingabefeld zurücksetzen.
            // Das 'false' als Parameter verhindert ein unnötiges Neuzeichnen.
            resetJumpRunDirection(false);
        }
    });

    document.addEventListener('ui:showCutAwayFinderChanged', (e) => {
        const isChecked = e.detail.checked;
        console.log(`[main-mobile] Cut Away Finder toggled: ${isChecked}`);

        // Die komplette if/else-Logik hierher:
        const submenu = document.getElementById('showCutAwayFinder').closest('li')?.querySelector('ul.submenu');
        if (submenu) {
            submenu.classList.toggle('hidden', !isChecked);
        }

        if (!isChecked) {
            mapManager.clearCutAwayMarker();
            AppState.cutAwayLat = null;
            AppState.cutAwayLng = null;
        }

        if (AppState.weatherData && AppState.lastLat && AppState.lastLng && Settings.state.userSettings.calculateJump) {
            calculateJump();
        }
    });

    document.addEventListener('ui:trackPositionToggled', (e) => {
        const isChecked = e.detail.checked;
        console.log(`[main-mobile] Live Tracking toggled: ${isChecked}`);

        if (isChecked) {
            liveTrackingManager.startPositionTracking();
        } else {
            liveTrackingManager.stopPositionTracking();
        }
    });

    document.addEventListener('ui:showTableChanged', (e) => {
        const isChecked = e.detail.checked;
        console.log(`[main-mobile] Show Table toggled: ${isChecked}`);

        const info = document.getElementById('info');
        if (info) {
            info.style.display = isChecked ? 'block' : 'none';
        }

        // Wenn die Tabelle eingeschaltet wird, muss sie mit den aktuellen Daten gefüllt werden.
        if (isChecked && AppState.weatherData && AppState.lastLat && AppState.lastLng) {
            displayManager.updateWeatherDisplay(getSliderValue());
        }

        mapManager.recenterMap();
    });

    document.addEventListener('autoupdate:tick', async (event) => {
        if (AutoupdateManager.isAutoupdateDue(event.detail.isInitialTick)) await updateToCurrentHour();
    });

    document.addEventListener('ui:jumpMasterLineTargetChanged', () => {
        console.log('[main-mobile] Jump Master Line target changed, updating panel and line.');
        updateJumpMasterLineAndPanel();
    });

    document.addEventListener('ui:downloadClicked', () => {
        console.log('[main-mobile] Download button clicked.');

        // Wert direkt vom Select-Element lesen, um Probleme mit veralteten localStorage-Werten zu vermeiden
        const selectElement = document.getElementById('downloadFormat');
        const downloadFormat = selectElement ? selectElement.value : getDownloadFormat();
        if (downloadFormat === 'SurfaceData') {
            downloadSurfaceDataAsAscii();
        } else if (downloadFormat === 'ComprehensiveReport') {
            exportComprehensiveReportAsHtml();
        } else {
            downloadTableAsAscii(downloadFormat);
        }
    });

    document.addEventListener('ui:clearDateClicked', async () => {
        console.log('[main-mobile] Clear date button clicked.');

        const datePicker = document.getElementById('historicalDatePicker');
        if (datePicker) {
            datePicker.value = '';
            if (AppState.lastLat && AppState.lastLng) {
                try {
                    // Aktuelle Wetterdaten neu laden
                    const newWeatherData = await weatherManager.fetchWeatherForLocation(AppState.lastLat, AppState.lastLng, null);

                    if (newWeatherData) {
                        //Rufe die zentrale Funktion auf, die alle spezifischen Updates durchführt
                        await updateUIWithNewWeatherData(newWeatherData);
                    }
                } catch (error) {
                    displayError(I18n.t('messages.clear_date_failed'));
                }
            }
        }
    });

    document.addEventListener('ui:recalculateJump', () => {
        console.log('[main-mobile] Recalculate jump triggered.');
        if (AppState.weatherData && AppState.lastLat && AppState.lastLng && Settings.state.userSettings.calculateJump) {
            calculateJump();
        }
    });

    // ===================================================================
    // Pin Jump Event-Handler
    // ===================================================================

    document.addEventListener('pin:createPin', () => {
        const trackDrawData = displayManager.getLastTrackDrawData();
        const pin = PinManager.createPin(
            AppState.lastVisualizationData,
            trackDrawData,
            AppState.lastTrackData
        );
        if (!pin) {
            console.warn('[PinManager] Pin konnte nicht erstellt werden.');
            return;
        }
        // Pin wird NICHT aktiviert — Live-Berechnung bleibt sichtbar
        mapManager.redrawPinMarkers();
        if (AppState.harpMarker) {
            const pos = AppState.harpMarker.getLatLng();
            mapManager.updateHarpMarkerPopup(AppState.harpMarker, pos.lat, pos.lng, true);
        }
    });

    document.addEventListener('pin:activate', (e) => {
        const pin = PinManager.activatePin(e.detail.pinId);
        if (!pin) return;
        mapManager.redrawPinMarkers();
        if (pin.visualizationData) {
            mapManager.drawJumpVisualization(pin.visualizationData);
        }
        if (pin.trackDrawData) {
            mapManager.drawJumpRunTrack(pin.trackDrawData);
        }
        if (Settings.state.userSettings.showJumpMasterLine) {
            updateJumpMasterLineAndPanel();
        }
    });

    document.addEventListener('pin:remove', (e) => {
        const removed = PinManager.removePin(e.detail.pinId);
        mapManager.redrawPinMarkers();

        // HARP an die Position des entfernten Pins verschieben und
        // dessen Parameter wiederherstellen → Live-Berechnung dort fortführen
        if (removed && removed.harpLatLng && AppState.harpMarker) {
            const { lat, lng } = removed.harpLatLng;
            AppState.harpMarker.setLatLng([lat, lng]);
            Settings.state.userSettings.harpLat = lat;
            Settings.state.userSettings.harpLng = lng;
            // Der Pin merkt sich Meter; Felder und Settings stehen in der eingestellten Höheneinheit
            const openingAltitude = metersToStoredHeight(removed.openingAltitudeM);
            const exitAltitude = metersToStoredHeight(removed.exitAltitudeM);
            Settings.state.userSettings.openingAltitude = openingAltitude;
            Settings.state.userSettings.exitAltitude = exitAltitude;
            Settings.save();
            // UI-Höhenfelder aktualisieren
            const openingInput = document.getElementById('openingAltitude');
            const exitInput = document.getElementById('exitAltitude');
            if (openingInput) openingInput.value = openingAltitude;
            if (exitInput) exitInput.value = exitAltitude;
        }

        // Live-Berechnung wiederherstellen
        calculateJump();
        displayManager.updateJumpRunTrackDisplay();
        if (AppState.harpMarker) {
            const pos = AppState.harpMarker.getLatLng();
            mapManager.updateHarpMarkerPopup(AppState.harpMarker, pos.lat, pos.lng, true);
        }
    });

    document.addEventListener('pin:clearAll', () => {
        PinManager.clearAllPins();
        mapManager.clearAllPinMarkers();
        calculateJump();
        displayManager.updateJumpRunTrackDisplay();
        if (AppState.harpMarker) {
            const pos = AppState.harpMarker.getLatLng();
            mapManager.updateHarpMarkerPopup(AppState.harpMarker, pos.lat, pos.lng, true);
        }
    });

    document.addEventListener('ui:landingPatternEnabled', () => {
        console.log('[main-mobile] Landing pattern enabled, updating display.');
        displayManager.updateLandingPatternDisplay();
    });

    document.addEventListener('ui:landingPatternDisabled', () => {
        console.log('[main-mobile] Landing pattern disabled, clearing display.');
        mapManager.drawLandingPattern(null); // Ruft die Funktion zum Löschen des Musters auf
    });

    document.addEventListener('ui:invalidInput', (e) => {
        const { id, defaultValue } = e.detail;
        console.log(`[main-mobile] Received invalid input for ${id}. Resetting UI to ${defaultValue}.`);

        applySettingToInput(id, defaultValue);
    });

    document.addEventListener('setting:changed', async (e) => {
        const { key, value } = e.detail;
        console.log(`[main-mobile] Setting '${key}' changed. Triggering UI updates.`);

        if (key === 'timeZone') {
            await displayManager.updateSliderLabels();
        }

        if (key === 'showFtAmsl') {
            await displayManager.updateWeatherDisplay(getSliderValue(), 'weather-table-container', 'selectedTime');
        }

        if (key === 'heightUnit') {
            updatePlannerUnits(value);
        }

        // Hinzugefügte Logik
        if (key === 'maxForecastTime') {
            if (AppState.lastLat && AppState.lastLng) {
                const timeIndexToPreserve = getSliderValue();
                const currentTime = AppState.weatherData?.time?.[timeIndexToPreserve] || null;

                const newWeatherData = await weatherManager.fetchWeatherForLocation(AppState.lastLat, AppState.lastLng, currentTime);
                if (newWeatherData) {
                    await updateUIWithNewWeatherData(newWeatherData, currentTime);
                }
            }
        }

        // North Reference geändert: Suffixes und Input-Werte aktualisieren
        if (key === 'northReference') {
            Utils.updateNorthReferenceSuffixes();
            const customLL = document.getElementById('customLandingDirectionLL');
            const customRR = document.getElementById('customLandingDirectionRR');
            const savedLL = Settings.state.userSettings.customLandingDirectionLL;
            const savedRR = Settings.state.userSettings.customLandingDirectionRR;
            console.log(`[NorthRef] Changed to: ${value}, savedLL: ${savedLL}, savedRR: ${savedRR}, lat: ${AppState.lastLat}, lng: ${AppState.lastLng}`);
            if (customLL && savedLL !== '' && !isNaN(savedLL)) {
                customLL.value = Math.round(Utils.applyNorthReference(savedLL, AppState.lastLat, AppState.lastLng));
            }
            if (customRR && savedRR !== '' && !isNaN(savedRR)) {
                customRR.value = Math.round(Utils.applyNorthReference(savedRR, AppState.lastLat, AppState.lastLng));
            }
            const jrtInput = document.getElementById('jumpRunTrackDirection');
            const savedJRT = Settings.state.userSettings.customJumpRunDirection;
            if (jrtInput && savedJRT !== null && savedJRT !== undefined) {
                const parsed = parseFloat(savedJRT);
                if (Number.isFinite(parsed)) {
                    jrtInput.value = Math.round(Utils.applyNorthReference(parsed, AppState.lastLat, AppState.lastLng));
                }
            }
            // Kartenanzeige aktualisieren (JRT + Approach Tooltips)
            displayManager.updateJumpRunTrackDisplay();
            displayManager.updateLandingPatternDisplay();
        }

        // All Einheiten-Änderungen erfordern jetzt eine breite Aktualisierung
        const settingsThatTriggerFullUpdate = [
            'refLevel', 'heightUnit', 'windUnit', 'temperatureUnit', 'timeZone', 'coordFormat'
        ];

        if (settingsThatTriggerFullUpdate.includes(key)) {
            // Führe alle notwendigen UI-Updates aus
            const sliderIndex = getSliderValue();

            await displayManager.updateWeatherDisplay(sliderIndex, 'weather-table-container', 'selectedTime');

            //Ruft die Funktion auf, die die Labels aktualisiert
            if (key === 'heightUnit' || key === 'refLevel') { }

            if (AppState.lastAltitude !== 'N/A') {
                calculateMeanWind();
            }
            if (Settings.getValue('calculateJump', false)) {
                calculateJump();
            }

            displayManager.updateLandingPatternDisplay();
            updateJumpMasterLineAndPanel();
            console.log(`[Main] Triggering generateMeteogram due to change in '${key}'`); // <-- ADD THIS
            generateMeteogram(sliderIndex);
            await displayManager.refreshMarkerPopup();

            // Wichtig: explizites Update des Fadenkreuz-Displays
            if (AppState.map) {
                AppState.map.fire('move');
            }
        }
    });

    ['sensor:armed', 'sensor:disarmed', 'recording:changed'].forEach(name => document.addEventListener(name, updateRecordingButtons));

    document.addEventListener('sensor:armed', liveTrackingManager.clearArmedPoints);

    document.addEventListener('sensor:freefall_detected', () => {
        // Eine bereits laufende (manuelle) Aufzeichnung läuft einfach weiter
        if (AppState.isArmed && liveTrackingManager.startRecording('auto')) {
            console.log("Freefall detected, starting automatic recording...");
            Utils.handleMessage(I18n.t('tracking.freefall_detected')); // Informiert den Nutzer, dass die Aufzeichnung gestartet wurde
        }
        SensorManager.disarm(); // auch bei Erkennung über GPS
    });

    document.addEventListener('track:point_added', () => {
        if (AppState.recordedTrackPoints.length > 1) {
            mapManager.drawRecordedTrack(AppState.recordedTrackPoints);
        }
    });

    document.addEventListener('sensor:disarmed', () => {
        // Linie entfernen, außer es wird gerade aufgezeichnet
        if (!AppState.isAutoRecording && !AppState.isManualRecording) mapManager.clearRecordedTrack();
    });

    document.addEventListener('sensor:landing_detected', () => liveTrackingManager.stopRecording());

    document.addEventListener('ui:recalculateAlerts', () => {
        console.log('[Main] Received ui:recalculateAlerts event.');        if (AppState.weatherData) {
            const alertResults = weatherManager.checkWeatherAlerts(AppState.weatherData); // Ergebnis in Variable speichern
            console.log('[Main] checkWeatherAlerts result:', alertResults);
            const { highWinds, highGusts, thunderstorms, cloudAlerts } = alertResults;
            const alertIndices = [...new Set([...highWinds, ...highGusts, ...thunderstorms, ...cloudAlerts])];
            console.log('[Main] Combined alert indices:', alertIndices);

            displayManager.updateAlertSliderBackground(alertIndices);

            const alertIcon = document.getElementById('map-alert-icon');
            if (alertIcon) {
                alertIcon.classList.toggle('hidden', alertIndices.length === 0);
                console.log('[Main] Alert icon visibility updated:', alertIndices.length === 0 ? 'hidden' : 'visible');            }
        } else {
            console.log('[Main] No weather data available to recalculate alerts.');        }
    });

    // Listener für Orientierungsänderung
    window.addEventListener('resize', () => {
        // Kurze Verzögerung, damit der Browser das Layout fertig berechnet hat
        setTimeout(() => {
            if (AppState.map) {
                console.log('[App] Resize detected, invalidating map size.');
                AppState.map.invalidateSize();

                // Falls nötig, UI-Elemente neu zentrieren (z.B. Marker Popup)
                // if (AppState.currentMarker && AppState.currentMarker.isPopupOpen()) { ... }
            }
        }, 300);
    });

    // Listener, um veraltete Daten beim Reaktivieren der App zu aktualisieren
    document.addEventListener('visibilitychange', async () => {
        // Nur handeln, wenn der Tab/die App sichtbar wird
        if (document.visibilityState === 'visible') {
            console.log('[App Visibility] Tab/App became visible.');

            // Prüfen, ob Wetterdaten vorhanden sind und eine Zeitachse existiert
            if (AppState.weatherData && AppState.weatherData.time && AppState.weatherData.time.length > 0) {
                // Tag des letzten Abrufs. Der erste Zeitstempel taugt dafür nicht: Je nach Modelllauf
                // beginnen auch frische Daten am Vortag.
                const loadedDay = DateTime.fromMillis(AppState.weatherLoadedAt ?? Date.now(), { zone: 'utc' }).startOf('day');
                // Aktuelles UTC-Datum holen
                const currentUtcDay = DateTime.utc().startOf('day');

                // Prüfen, ob ein historisches Datum aktiv ausgewählt ist
                const historicalPicker = document.getElementById('historicalDatePicker');
                const isHistoricalDateSelected = historicalPicker && historicalPicker.value !== '';

                console.log(`[App Visibility] Loaded on: ${loadedDay.toISO()}, Current UTC date: ${currentUtcDay.toISO()}, Historical selected: ${isHistoricalDateSelected}`);

                // WENN: Die Daten an einem vergangenen Tag geladen wurden UND kein historisches Datum explizit gewählt wurde
                if (loadedDay < currentUtcDay && !isHistoricalDateSelected && AppState.lastDataSource !== 'custom-profile') {
                    console.log('[App Visibility] Weather data is outdated and no historical date is selected. Refreshing to current forecast...');
                    Utils.handleMessage(I18n.t('messages.refresh_in_progress')); // Info für den Nutzer

                    // Sicherstellen, dass der Date Picker geleert wird (falls er doch irgendwie befüllt war)
                    if (historicalPicker) {
                        historicalPicker.value = '';
                    }
                    Settings.state.userSettings.historicalDatePicker = ''; // Auch in Settings leeren
                    Settings.save();

                    // Prüfen, ob eine Position vorhanden ist
                    if (AppState.lastLat != null && AppState.lastLng != null) {
                        // Einen gewählten Zeitpunkt in der Zukunft beibehalten
                        const selectedTime = AppState.weatherData.time[getSliderValue()];
                        const timeToKeep = selectedTime?.substring(0, 13) > new Date().toISOString().substring(0, 13) ? selectedTime : null;
                        try {
                            // Wetterdaten für den aktuellen Tag neu laden (null als Zeitstempel übergeben)
                            const newWeatherData = await weatherManager.fetchWeatherForLocation(AppState.lastLat, AppState.lastLng, null);
                            if (newWeatherData) {
                                // UI komplett mit den neuesten Daten aktualisieren (lässt Slider auf aktueller Stunde starten)
                                await updateUIWithNewWeatherData(newWeatherData, timeToKeep);
                                Utils.handleMessage(I18n.t('messages.refresh_successful'));
                            } else {
                                Utils.handleError(I18n.t('messages.refresh_failed'));
                            }
                        } catch (error) {
                            console.error("[App Visibility] Error refreshing weather data:", error);
                            Utils.handleError(I18n.t('messages.refresh_failed'));
                        }
                    } else {
                        console.warn("[App Visibility] Cannot refresh weather, no location selected.");
                    }
                } else {
                    console.log('[App Visibility] Weather data is current or historical date selected. No automatic refresh needed.');
                }
            } else {
                console.log('[App Visibility] No weather data available to check for outdatedness.');
            }
        }
    });

}

// =================================================================
//  7. ANWENDUNGS-STARTPUNKT
// =================================================================
// Beschreibung: Der Code in diesem Block wird ausgeführt, sobald das
// HTML-Dokument vollständig geladen ist. Er startet die gesamte Anwendung.
document.addEventListener('DOMContentLoaded', async () => {
    const versionEl = document.getElementById('appVersion');
    if (versionEl) versionEl.textContent = 'v' + __APP_VERSION__;

    // Die Statusleiste wird nativ ausgeblendet (Android: MainActivity.java via
    // WindowInsetsControllerCompat, iOS: Info.plist UIStatusBarHidden) statt über
    // das @capacitor/status-bar-Plugin, dessen Android-Implementierung auch bei
    // targetSdk 36 noch deprecated Edge-to-edge-APIs (Window.setStatusBarColor,
    // View.setSystemUiVisibility) aufruft und von der Play Console beanstandet wurde.

    await initializeApp();
    setupLanguageDropdown();
    initializeUIElements();
    updateLockStatesUI();

    // In der mobilen App soll die Tabelle im Data-Panel immer angezeigt werden.
    Settings.state.userSettings.showTable = true;
    applyDeviceSpecificStyles();

    // Aufzeichnungen nachspeichern, die beim letzten Mal nicht als Datei geschrieben werden konnten
    trackManager.retryPendingTracks().catch(error => console.error('[App] retryPendingTracks failed:', error));

    // Per "Öffnen mit" übergebene Dateien erst verarbeiten, wenn der App-Start abgeschlossen ist
    // (Listener eingerichtet, erster Standort samt Wetter geladen). Sonst laufen Import und
    // Start-Initialisierung parallel (Live-Tracking startet mitten in die Standortabfrage, der
    // Start-Standort überschreibt den importierten DIP).
    let resolveAppReady;
    const appReady = new Promise(resolve => { resolveAppReady = resolve; });
    let initialLocationLoad = Promise.resolve();

    // === START: Code für GPX-Öffnen ===
    try {
        const { App, Filesystem, isNative } = await getCapacitor(); // Hole Plugins über den Adapter

        if (isNative && App) {
            App.addListener('appUrlOpen', async (event) => { // Behalte async bei
                console.log('App opened with URL:', event.url);
                const fileUrl = event.url;

                const lowerCaseUrl = fileUrl ? fileUrl.toLowerCase() : '';
                const isGpxFileExtension = lowerCaseUrl.endsWith('.gpx');
                const isKmlFileExtension = lowerCaseUrl.endsWith('.kml');                // Prüfe auch auf MIME-Typen, die in der URL vorkommen könnten (Android)
                const isGpxMime = lowerCaseUrl.includes(encodeURIComponent('application/gpx+xml'));
                const isKmlMime = lowerCaseUrl.includes(encodeURIComponent('application/vnd.google-earth.kml+xml'));                const isXmlMime = lowerCaseUrl.includes(encodeURIComponent('application/xml')) || lowerCaseUrl.includes(encodeURIComponent('text/xml')); // Fallback
                const isAndroidContentUri = fileUrl && fileUrl.startsWith('content://');

                let fileType = null;
                if (isGpxFileExtension || isGpxMime) {
                    fileType = 'gpx';
                } else if (isKmlFileExtension || isKmlMime) {                    fileType = 'kml';
                } else if (isAndroidContentUri && isXmlMime) {
                    // Bei content URI mit XML-Typ wissen wir es nicht sicher,
                    // wir übergeben den Typ an handleOpenFileUrl zur weiteren Prüfung
                    fileType = 'unknown_xml';
                } else if (isAndroidContentUri) {
                    // Vermutung basierend auf häufiger Nutzung, aber unsicher
                    fileType = 'gpx'; // Oder 'unknown' und in handleOpenFileUrl entscheiden
                    console.warn("Detected content URI without clear type, assuming GPX. May need refinement.");
                }


                if (fileType) {
                    console.log(`Detected type: ${fileType}, attempting to handle:`, fileUrl);
                    await handleOpenFileUrl(fileUrl, fileType); // Übergebe den erkannten Typ
                } else {
                    console.log('Opened URL is not a recognized track file (GPX/KML) or content URI, ignoring.');
                }
            });
            console.log('appUrlOpen listener added successfully.');
        } else if (!isNative) {
            console.log('Not a native app, appUrlOpen listener skipped.');
        } else {
            console.warn('Capacitor App plugin not available, cannot add appUrlOpen listener.');
        }
    } catch (error) {
        console.error('Error setting up appUrlOpen listener:', error);
    }

    // Wartet, bis die App im Vordergrund ist (beim Öffnen aus einer anderen App kommt die URL
    // ggf. noch während des Wechsels; Standortfreigabe und Tracking-Start brauchen den Vordergrund).
    async function waitUntilAppActive() {
        const { App } = await getCapacitor();
        if (!App?.getState) return;
        const { isActive } = await App.getState();
        if (isActive) return;
        await new Promise(resolve => {
            let handle = null;
            let done = false;
            App.addListener('appStateChange', (state) => {
                if (!state.isActive || done) return;
                done = true;
                handle?.remove();
                resolve();
            }).then(h => { handle = h; if (done) h.remove(); });
        });
    }

    // Hilfsfunktion zum Verarbeiten der geöffneten Datei       
    async function handleOpenFileUrl(fileUrl, detectedType) { // Behalte detectedType für den ersten Hinweis
        await appReady;
        // Die erste GPS-Abfrage läuft unabhängig vom App-Start weiter; erst nach ihr steht fest,
        // welche Start-Standorte (samt Wetterabfrage) noch abgeschlossen werden müssen.
        await mapManager.whenInitialGeolocationSettled();
        await initialLocationLoad;
        await waitUntilAppActive();
        const loadingElement = document.getElementById('loading');
        if (loadingElement) loadingElement.style.display = 'block'; //
        Utils.handleMessage(I18n.t('tracks.opening_track_file')); //

        try {
            const { Filesystem } = await getCapacitor(); //
            if (!Filesystem) throw new Error('Filesystem plugin not available'); //

            console.log(`Reading file content for URL: ${fileUrl}`);
            const result = await Filesystem.readFile({ path: fileUrl }); //

            if (!result.data) {
                throw new Error('Could not read file data.'); //
            }

            // Base64 → Bytes → UTF-8-Text. atob() allein liefert ein Byte pro Zeichen; daraus ein Blob
            // gebaut, würden BOM (z. B. HEIDIS-Dateien) und Umlaute doppelt kodiert und das XML unlesbar.
            const binary = atob(result.data);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            const fileContent = new TextDecoder('utf-8').decode(bytes); // entfernt ein führendes BOM
            console.log(`File content read successfully (length: ${fileContent.length}). First 100 chars: ${fileContent.substring(0, 100)}`);

            // --- Finale Typ-Entscheidung basierend auf INHALT (robustere Prüfung) ---
            let finalFileType = null;
            const trimmedContent = fileContent.trim(); // Kein toLowerCase nötig für includes
            // Prüfe auf <kml...> Tag, auch wenn <?xml...> davor steht
            if (trimmedContent.includes('<kml')) { // <<< KORRIGIERTE PRÜFUNG: includes statt startsWith
                finalFileType = 'kml';
            } else if (trimmedContent.includes('<gpx')) { // Prüfe auf <gpx...> Tag
                finalFileType = 'gpx';
            } else {
                // Wenn der Inhalt nicht eindeutig ist, vertraue dem ursprünglich erkannten Typ (falls gpx/kml)
                if (detectedType === 'kml' || detectedType === 'gpx') {
                    finalFileType = detectedType;
                    console.warn("Content check inconclusive, relying on initially detected type from URL/MIME:", detectedType);
                } else {
                    throw new Error('Cannot determine file type from content (not valid KML or GPX).');
                }
            }
            console.log(`Final file type determined from content: ${finalFileType}`);

            // --- Dateinamen-Erkennung und Korrektur basierend auf finalFileType ---
            let fileName = 'track.' + finalFileType; // Standardname basiert jetzt auf dem erkannten Typ
            try {
                const decodedUrl = decodeURIComponent(fileUrl); //
                const namePart = decodedUrl.substring(decodedUrl.lastIndexOf('/') + 1); //
                if (namePart && !/^\d+$/.test(namePart) && namePart.includes('.')) { //
                    const dotIndex = namePart.lastIndexOf('.');
                    if (dotIndex > 0) {
                        const baseName = namePart.substring(0, dotIndex);
                        fileName = baseName + '.' + finalFileType; // Setze die korrekte Endung
                    } else {
                        fileName = namePart + '.' + finalFileType; // Füge korrekte Endung hinzu
                    }
                }
            } catch (e) {
                console.warn("Could not reliably determine filename from URL, using default name based on content type.");
            }
            console.log(`Final filename: ${fileName}`);


            // --- Blob/File erstellen und Ladefunktion aufrufen ---
            let blob;
            let fileToLoad;
            let successMessage;
            let loaded = null;

            if (finalFileType === 'kml') {
                blob = new Blob([fileContent], { type: 'application/vnd.google-earth.kml+xml' }); //
                fileToLoad = new File([blob], fileName, { type: blob.type }); //
                console.log('Creating KML File object:', fileToLoad.name, fileToLoad.size); //
                loaded = await trackManager.loadKmlTrack(fileToLoad); //
                successMessage = I18n.t('tracks.kml_loaded'); // <<< Korrekte Nachricht

            } else { // Annahme: GPX
                blob = new Blob([fileContent], { type: 'application/gpx+xml' }); //
                fileToLoad = new File([blob], fileName, { type: blob.type }); //
                console.log('Creating GPX File object:', fileToLoad.name, fileToLoad.size); //
                loaded = await trackManager.loadGpxTrack(fileToLoad); //
                successMessage = "GPX file loaded successfully."; // <<< Korrekte Nachricht
            }

            // Bei Fehlern hat der Trackmanager schon eine Meldung gezeigt – nicht mit "Erfolg" überschreiben.
            if (loaded) Utils.handleMessage(successMessage); //

        } catch (error) {
            console.error('Error handling opened file:', error); //
            let userMessage = `I18n.t('common.error_opening_file', { error })`; //
            if (error.message && error.message.includes('permission')) { //
                userMessage = 'Could not open file: Permission denied.'; //
            } else if (error.message && error.message.includes('Could not read file')) { //
                userMessage = 'Could not read the file content.'; //
            } else if (error.message && error.message.includes('Cannot determine file type')) { //
                userMessage = 'Could not determine if file is GPX or KML.'; //
            } //
            Utils.handleError(userMessage); //
        } finally {
            if (loadingElement) loadingElement.style.display = 'none'; //
        }
    }
    // === ENDE: Code für GPX-Öffnen ===

    // Explizit den Slider auf den aktuellen Zeitpunkt setzen (anhand weatherData.time)
    const slider = document.getElementById('timeSlider');
    if (slider && AppState.weatherData) {
        const currentIndex = weatherManager.findCurrentTimeIndex(AppState.weatherData);
        slider.value = currentIndex;
        console.log(`[App] Initialized timeSlider to current time index: ${currentIndex}`);
    }

    document.addEventListener('location:selected', (event) => {
        const loading = handleLocationSelected(event);
        // Alle Start-Standorte sammeln (beim Start laufen z. B. 'geolocation_retry' und 'geolocation'
        // nacheinander) – ein importierter Track darf erst danach kommen, sonst überschreiben sie den DIP.
        if (['geolocation', 'geolocation_fallback', 'geolocation_retry', 'home_dz_fallback'].includes(event.detail.source)) {
            initialLocationLoad = Promise.all([initialLocationLoad, loading.catch(() => { })]);
        }
    });

    async function handleLocationSelected(event) {
        const { lat, lng, source } = event.detail;
        console.log(`App: Event 'location:selected' empfangen. Quelle: ${source}, Koordinaten: ${lat}, ${lng}`);
        mapManager.clearTerrainWarning();
        AppState.terrainAnalysisCache = null;
        AppState.terrainDangerousPoints = null;
        AppState.terrainAllPoints = null;
        const terrainBtn = document.getElementById('analyzeTerrainButton');
        if (terrainBtn) {
            terrainBtn.classList.remove('btn-success', 'btn-danger');
            terrainBtn.classList.add('btn-secondary');
        }

        // Validierung der Koordinaten
        if (!Utils.isValidLatLng(lat, lng)) {
            console.warn('[App] Ungültige Koordinaten empfangen:', { lat, lng });
            Utils.handleError(I18n.t('map.invalid_position'));
            return;
        }

        const isCurrent = () => AppState.lastLat === lat && AppState.lastLng === lng;
        const loadingElement = document.getElementById('loading');
        if (loadingElement) loadingElement.style.display = 'block';

        try {
            AppState.lastLat = lat;
            AppState.lastLng = lng;

            const sliderIndex = getSliderValue();
            const isInitialLoad = (source === 'geolocation' || source === 'geolocation_fallback');
            const currentTimeToPreserve = isInitialLoad ? null : (AppState.weatherData?.time?.[getSliderValue()] || null);

            console.log(`[App] Fetching weather data for lat: ${lat}, lng: ${lng}, time: ${currentTimeToPreserve || 'current'}`);
            const newWeatherData = await weatherManager.fetchWeatherForLocation(lat, lng, currentTimeToPreserve);

            // Inzwischen wurde ein anderer DIP gewählt: dessen Auswahl zeichnet selbst
            if (!isCurrent()) return;

            // Marker (und damit AppState.lastAltitude) vor dem Zeichnen setzen: Tabelle und
            // Sprungberechnung brauchen die Geländehöhe des neuen DIP, nicht die des alten.
            await mapManager.createOrUpdateMarker(lat, lng);
            if (!isCurrent()) return;

            if (newWeatherData) {
                console.log('[App] Weather data loaded successfully:', newWeatherData);
                await updateUIWithNewWeatherData(newWeatherData, isInitialLoad ? null : currentTimeToPreserve);
            } else {
                AppState.weatherData = null;
                Utils.handleError(I18n.t('weather.weather_fetch_failed'));
            }

            await displayManager.refreshMarkerPopup();

            if (source !== 'marker_click') {
                mapManager.recenterMap(true);
            }
            AppState.isManualPanning = false;

            if (source === 'geolocation' || source === 'geolocation_fallback') {
                console.log('[App] Starting initial caching after geolocation...');
                cacheTilesForDIP({
                    map: AppState.map,
                    lastLat: lat,
                    lastLng: lng,
                    baseMaps: AppState.baseMaps,
                    radiusKm: 5,
                    silent: true
                });
            }
        } catch (error) {
            console.error('[App] Fehler beim Verarbeiten von "location:selected":', error);
            displayError(I18n.t('messages.location_select_error', { error: error.message }));
        } finally {
            if (loadingElement && isCurrent()) loadingElement.style.display = 'none';
        }
    }

    // Initialisiert die Karte und prüft, ob Wetterdaten geladen wurden
    try {
        console.log('[App] Starting map initialization...');
        await mapManager.initializeMap();
        console.log('[App] Map initialization completed.');

        // Prüfe, ob Wetterdaten geladen wurden
        if (!AppState.weatherData) {
            console.warn('[App] No weather data loaded after map initialization.');
            // Prüfe, ob eine gültige Position vorliegt
            if (!Utils.isValidLatLng(AppState.lastLat, AppState.lastLng)) {
                console.warn('[App] Keine gültige Position nach Karteninitialisierung. Verwende Fallback.');
                const fallbackLat = 51.505; // Beispiel: London
                const fallbackLng = -0.09;
                AppState.lastLat = fallbackLat;
                AppState.lastLng = fallbackLng;
                document.dispatchEvent(new CustomEvent('location:selected', {
                    detail: { lat: fallbackLat, lng: fallbackLng, source: 'geolocation_fallback' }
                }));
            } else {
                // Gültige Position vorhanden, aber keine Wetterdaten -> erneuter Versuch
                console.log('[App] Retrying weather data fetch with existing coordinates:', AppState.lastLat, AppState.lastLng);
                document.dispatchEvent(new CustomEvent('location:selected', {
                    detail: { lat: AppState.lastLat, lng: AppState.lastLng, source: 'geolocation_retry' }
                }));
            }
        }
    } catch (error) {
        console.error('[App] Fehler bei der Karteninitialisierung:', error);
        displayError(I18n.t('map.map_init_failed'));

        // Fallback: Verwende eine Standardposition
        const fallbackLat = 51.505; // Beispiel: London
        const fallbackLng = -0.09;
        console.log(`[App] Using fallback coordinates: ${fallbackLat}, ${fallbackLng}`);
        AppState.lastLat = fallbackLat;
        AppState.lastLng = fallbackLng;
        document.dispatchEvent(new CustomEvent('location:selected', {
            detail: { lat: fallbackLat, lng: fallbackLng, source: 'geolocation_fallback' }
        }));
    }

    // Alle anderen Listener können sicher nach der Karteninitialisierung eingerichtet werden.
    setupAppEventListeners();
    AutoupdateManager.setupAutoupdate();
    // Initialisiert über setupCoordinateEvents() auch die Ortssuche
    EventManager.initializeEventListeners();
    resolveAppReady();

    // Initiales Zeichnen der Favoriten-Marker beim Start
    const initialFavorites = LocationManager.getCoordHistory().filter(item => item.isFavorite);
    if (initialFavorites.length > 0) {
        console.log(`[App] Found ${initialFavorites.length} favorite(s) on startup, plotting on map.`);
        mapManager.updateFavoriteMarkers(initialFavorites);
    }

    showKofiBannerIfNeeded();

    document.addEventListener('cutaway:marker_placed', () => {
        console.log("App: Event 'cutaway:marker_placed' empfangen. Neuberechnung wird ausgelöst.");
        if (AppState.weatherData && AppState.lastLat && AppState.lastLng) {
            calculateJump();
        }
    });

    document.addEventListener('track:dragend', (event) => {
        console.log("App: Event 'track:dragend' empfangen. Neuberechnung der Offsets relativ zum Ankerpunkt (DIP oder HARP).");

        const { newPosition, originalTrackData } = event.detail;

        let anchorPosition;
        const harpAnchor = AppState.harpMarker ? AppState.harpMarker.getLatLng() : null;

        if (harpAnchor) {
            anchorPosition = harpAnchor;
            console.log("JRT-Ankerpunkt ist HARP.");
        } else {
            anchorPosition = L.latLng(AppState.lastLat, AppState.lastLng);
            console.log("JRT-Ankerpunkt ist DIP.");
        }

        const trackLength = originalTrackData.trackLength;
        const trackDirection = originalTrackData.airplane.bearing;
        const newEndPoint = newPosition;

        const [newStartLat, newStartLng] = Utils.calculateNewCenter(
            newEndPoint.lat,
            newEndPoint.lng,
            trackLength,
            (trackDirection + 180) % 360
        );
        const newStartPoint = L.latLng(newStartLat, newStartLng);

        const totalDistance = AppState.map.distance(anchorPosition, newStartPoint);
        const bearingFromAnchorToStart = Utils.calculateBearing(anchorPosition.lat, anchorPosition.lng, newStartPoint.lat, newStartPoint.lng);

        let angleDifference = bearingFromAnchorToStart - trackDirection;
        angleDifference = (angleDifference + 180) % 360 - 180;

        const angleRad = angleDifference * (Math.PI / 180);
        // Die Offset-Felder stehen in der eingestellten Höheneinheit (m oder ft)
        const forwardOffset = metersToStoredHeight(totalDistance * Math.cos(angleRad));
        const lateralOffset = metersToStoredHeight(totalDistance * Math.sin(angleRad));

        Settings.state.userSettings.jumpRunTrackOffset = lateralOffset;
        Settings.state.userSettings.jumpRunTrackForwardOffset = forwardOffset;
        Settings.save();

        setInputValueSilently('jumpRunTrackOffset', lateralOffset);
        setInputValueSilently('jumpRunTrackForwardOffset', forwardOffset);
        updateOffsetNmHints();

        displayManager.updateJumpRunTrackDisplay();
    });

    document.addEventListener('harp:updated', () => {
        console.log('[App] HARP has been updated, triggering JRT recalculation.');
        displayManager.updateJumpRunTrackDisplay();
    });

    document.addEventListener('ui:lockStateChanged', updateLockStatesUI);
    document.addEventListener('i18n:loaded', updateLockStatesUI);

    setTimeout(() => {
        if (AppState.map) {
            console.log("[App] Finalizing layout: invalidating map size and redrawing overlays.");
            AppState.map.invalidateSize();

            // Erzwinge eine Neuberechnung und Neuzeichnung der Overlays,
            // nachdem die Kartengröße finalisiert wurde.
            if (Settings.state.userSettings.showJumpRunTrack) {
                displayManager.updateJumpRunTrackDisplay();
            }
            if (Settings.state.userSettings.showLandingPattern) {
                displayManager.updateLandingPatternDisplay();
            }
            // `calculateJump` zeichnet alle Kreise (Exit, Canopy etc.) neu
            if (Settings.state.userSettings.calculateJump) {
                calculateJump();
            }
        }
    }, 250); // Ein etwas längerer Timeout für mehr Sicherheit auf langsameren Geräten.
});

// =================================================================
//  8. HILFSFUNKTIONEN (INTERN)
// =================================================================
// Beschreibung: Kleinere Helfer, die hauptsächlich von `initializeUIElements`
// verwendet werden, um den Code sauber zu halten.

function applySettingToCheckbox(id, value) {
    const element = document.getElementById(id);
    if (element) element.checked = value;
}
function applySettingToSelect(id, value) {
    const element = document.getElementById(id);
    if (element) element.value = value;
    else console.warn(`Element ${id} not found`);
}
export function applySettingToInput(id, value) {
    const element = document.getElementById(id);
    if (element) element.value = value;
}
export function setInputValueSilently(id, value) {
    const input = document.getElementById(id);
    if (input) {
        const lastValue = input.value;
        input.value = value;
        console.log(`Set ${id} silently:`, { old: lastValue, new: value });
    }
}
function applySettingToRadio(name, value) {
    const radio = document.querySelector(`input[name="${name}"][value="${value}"]`);
    if (radio) radio.checked = true;
    else console.warn(`Radio ${name} with value ${value} not found`);
}

// =================================================================
//  KO-FI SUPPORT BANNER
// =================================================================
function showKofiBannerIfNeeded() {
    const count = parseInt(localStorage.getItem('kofiStartCount') || '0') + 1;
    localStorage.setItem('kofiStartCount', count.toString());

    // Zeige Banner ab dem 5. Start, dann alle 20 Starts (5, 25, 45, ...)
    if (count < 5 || (count - 5) % 10 !== 0) return;

    setTimeout(() => {
        const banner = document.getElementById('kofi-banner');
        if (!banner) return;
        banner.style.display = 'flex';
        I18n.updateDom();

        const hide = () => { banner.style.display = 'none'; };
        const autoHide = setTimeout(hide, 12000);

        banner.querySelector('.kofi-banner-close').addEventListener('click', () => {
            clearTimeout(autoHide);
            hide();
        }, { once: true });
        banner.querySelector('.kofi-banner-btn').addEventListener('click', () => {
            clearTimeout(autoHide);
            hide();
        }, { once: true });
    }, 2500);
}

window.simulateFreefall = () => document.dispatchEvent(new CustomEvent('sensor:freefall_detected'));