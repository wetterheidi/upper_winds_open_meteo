import { AppState } from '../core/state.js';
import { Settings, getInterpolationStep } from '../core/settings.js';
import { Utils } from '../core/utils.js';
import * as JumpPlanner from '../core/jumpPlanner.js';
import * as displayManager from './displayManager.js';
import * as mapManager from './mapManager.js';
import * as Coordinates from './coordinates.js';
import { TileCache, cacheTilesForDIP, cacheVisibleTiles } from '../core/tileCache.js';
import { loadKmlTrack, loadGpxTrack, loadCsvTrackUTC, exportToGpx, exportLandingPatternToGpx, exportCompositeJumpGpx } from '../core/trackManager.js';
import { SensorManager } from './sensorManager.js';
import * as liveTrackingManager from '../core/liveTrackingManager.js';
import { fetchEnsembleWeatherData, processAndVisualizeEnsemble, clearEnsembleVisualizations } from '../core/ensembleManager.js';
import { getSliderValue, displayMessage, hideProgress, displayProgress, displayWarning, toggleLoading, updatePlannerUnits, updateOffsetNmHints } from './ui.js';
import { updateModelSelectUI, cleanupSelectedEnsembleModels } from './ui.js';
import 'leaflet-gpx';
import { FilePicker } from '@capawesome/capacitor-file-picker';
import * as LocationManager from '../core/locationManager.js';
import * as AdsbManager from '../core/adsbManager.js';
import * as weatherManager from '../core/weatherManager.js';
import { DateTime } from 'luxon';
import { generateMeteogram } from '../core/meteogramChart.js';
import { I18n } from '../core/i18n.js';
import { CANOPY_OPENING_BUFFER_METERS, CONVERSIONS } from '../core/constants.js';
import { metersToStoredHeight } from '../core/heightUnits.js';
import { keepFloatingPopupAnchored, positionFloatingPopup } from '../core/floatingPopup.js';
import { CUSTOM_PROFILE_MODEL_ID, decodeProfileBytes } from '../core/customProfileImport.js';
import { setCustomProfile, clearCustomProfile, hasCustomProfile } from '../core/customProfileManager.js';
import { openCustomProfileDialog } from '../core/customProfileDialog.js';
import { stopAutoupdate } from '../core/autoupdateManager.js';


// =================================================================
// 1. Globale Variablen & Zustand
// =================================================================
let listenersInitialized = false;

// =================================================================
// 2. Allgemeine Hilfsfunktionen
// =================================================================
function dispatchAppEvent(eventName, detail = {}) {
    console.log(`[EventManager] Dispatching event: ${eventName}`, detail);
    const event = new CustomEvent(eventName, { detail, bubbles: true, cancelable: true });
    document.dispatchEvent(event);
}
function setupCheckbox(id, setting, callback) {
    console.log(`setupCheckbox called for id: ${id}`);
    const checkbox = document.getElementById(id);
    if (checkbox) {
        if (checkbox._changeHandler) {
            checkbox.removeEventListener('change', checkbox._changeHandler);
            console.log(`Removed previous change listener for ${id}`);
        }
        checkbox._changeHandler = (event) => {
            console.log(`Change event fired for ${id}, checked: ${checkbox.checked}, event:`, event);
            event.stopPropagation();
            callback(checkbox);
        };
        checkbox.addEventListener('change', checkbox._changeHandler);
        checkbox.addEventListener('click', (event) => {
            console.log(`Click event on ${id}, checked: ${checkbox.checked}, target:`, event.target);
        });
        console.log(`Attached change and click listeners to ${id}`);
    } else {
        console.warn(`Checkbox ${id} not found`);
    }
}
function setupRadioGroup(name, callback) {
    const radios = document.querySelectorAll(`input[name="${name}"]`);
    radios.forEach(radio => {
        radio.addEventListener('change', () => {

            // Liest den Wert direkt vom ausgewählten Radio-Button
            const checkedRadio = document.querySelector(`input[name="${name}"]:checked`);
            if (!checkedRadio) return;
            const newValue = checkedRadio.value;

            // Speichert den korrekten neuen Wert
            Settings.state.userSettings[name] = newValue;
            Settings.save();
            console.log(`${name} changed to: ${newValue} and saved to localStorage`);

            // Spezifische Logik für landingDirection kann hier bleiben, da sie die UI steuert
            if (name === 'landingDirection') {
                const customLL = document.getElementById('customLandingDirectionLL');
                const customRR = document.getElementById('customLandingDirectionRR');
                const lockContainerLL = document.getElementById('lock-container-LL');
                const lockContainerRR = document.getElementById('lock-container-RR');

                if (AppState.isLandingDirectionLocked) {
                    // Wenn gesperrt, bleiben Inputs deaktiviert UND Boxen unsichtbar
                    if (customLL) customLL.disabled = true;
                    if (customRR) customRR.disabled = true;
                    if (lockContainerLL) lockContainerLL.classList.add('hidden');
                    if (lockContainerRR) lockContainerRR.classList.add('hidden');
                } else {
                    // Original-Logik: Aktiviere/deaktiviere basierend auf Radio-Button
                    if (customLL) customLL.disabled = newValue !== 'LL';
                    if (customRR) customRR.disabled = newValue !== 'RR';

                    if (lockContainerLL) lockContainerLL.classList.toggle('hidden', newValue !== 'LL');
                    if (lockContainerRR) lockContainerRR.classList.toggle('hidden', newValue !== 'RR');

                    if (newValue === 'LL' && customLL && !customLL.value && Settings.state.userSettings.customLandingDirectionLL === '') {
                        const trueDir = Math.round(AppState.landingWindDir || 0);
                        customLL.value = Math.round(Utils.applyNorthReference(trueDir, AppState.lastLat, AppState.lastLng));
                        Settings.state.userSettings.customLandingDirectionLL = trueDir;
                        Settings.save();
                        console.log(`Set customLandingDirectionLL to ${trueDir} (true), displayed as ${customLL.value}`);
                    }
                    if (newValue === 'RR' && customRR && !customRR.value && Settings.state.userSettings.customLandingDirectionRR === '') {
                        const trueDir = Math.round(AppState.landingWindDir || 0);
                        customRR.value = Math.round(Utils.applyNorthReference(trueDir, AppState.lastLat, AppState.lastLng));
                        Settings.state.userSettings.customLandingDirectionRR = trueDir;
                        Settings.save();
                        console.log(`Set customLandingDirectionRR to ${trueDir} (true), displayed as ${customRR.value}`);
                    }
                }
            }
            // Event auslösen, um die Anwendung über die Änderung zu informieren
            document.dispatchEvent(new CustomEvent('ui:radioGroupChanged', {
                detail: { name: name, value: newValue }
            }));

            // Optionaler Callback für rein lokale UI-Updates (wie updateUnitLabels)
            if (callback) {
                callback();
            }
        });
    });
}
function setupInput(id, eventType, debounceTime, validationCallback) {
    const input = document.getElementById(id);
    if (!input) { /*...*/ return; }
    input.addEventListener(eventType, Utils.debounce(() => {
        const value = input.type === 'number' ? parseFloat(input.value) : input.value;

        if (validationCallback && validationCallback(value) === false) {
            return;
        }

        // Verwendet einfach die 'id' des Elements als Schlüssel.
        Settings.state.userSettings[id] = value;
        Settings.save();
        console.log(`${id} changed to: ${value} and saved to localStorage`);

        document.dispatchEvent(new CustomEvent('ui:inputChanged', {
            detail: { name: id, value: value }
        }));
    }, debounceTime));
}
function toggleSubmenu(element, submenu, isVisible) {
    console.log(`toggleSubmenu called for ${element.textContent || element.id}: ${isVisible ? 'show' : 'hide'}`);
    if (submenu) {
        // Sicherstellen, dass die Klasse .submenu vorhanden ist
        if (!submenu.classList.contains('submenu')) {
            submenu.classList.add('submenu');
        }

        // Klasse umschalten und Aria-Attribut für Barrierefreiheit setzen
        submenu.classList.toggle('hidden', !isVisible);
        element.setAttribute('aria-expanded', isVisible);
        console.log(`Submenu toggled for ${element.textContent || element.id}: ${isVisible ? 'shown' : 'hidden'}`);

        // WICHTIG: Die "forceVisibility"-Logik beibehalten, um UI-Bugs zu verhindern
        let attempts = 0;
        const maxAttempts = 5;
        const forceVisibility = () => {
            const currentState = {
                isHidden: submenu.classList.contains('hidden'),
                displayStyle: window.getComputedStyle(submenu).display
            };

            // Wenn das Menü geöffnet sein SOLL, aber aus irgendeinem Grund versteckt ist...
            if (isVisible && (currentState.isHidden || currentState.displayStyle === 'none')) {
                console.warn(`Submenu for ${element.textContent || element.id} was hidden unexpectedly. Forcing it to be visible.`);
                submenu.classList.remove('hidden');
                submenu.style.display = 'block'; // Erzwingt die Sichtbarkeit
                attempts++;
                if (attempts < maxAttempts) {
                    setTimeout(forceVisibility, 100); // Erneuter Check nach kurzer Zeit
                }
            }
        };
        setTimeout(forceVisibility, 100); // Initialer Check
    } else {
        console.warn(`Submenu for ${element.textContent || element.id} not found`);
    }
}

// =================================================================
// 3. UI-Komponenten-spezifische Setup-Funktionen
// =================================================================

// --- Haupt-Layout & Navigation ---

/**
 * Richtet die Klick-Handler für die Tabbar-Navigation ein, um Panels zu öffnen/schliessen.
 * Außer "map" schließt ein erneuter Tap auf ein geöffnetes Panel dieses wieder (zurück zur Map).
 * @private
 */
function setupTabBarEvents() {
    const tabBar = document.getElementById('tab-bar');
    const sliderContainer = document.getElementById('slider-container');
    const mapContainer = document.getElementById('map-container');
    const contentPanelsContainer = document.getElementById('content-panels');

    if (!tabBar || !sliderContainer || !mapContainer || !contentPanelsContainer) {
        console.error("Layout container(s) not found!");
        return;
    }

    tabBar.addEventListener('click', (e) => {
        let button = e.target.closest('.tab-button');
        if (!button) return;

        let panelId = button.dataset.panel;

        if ((panelId === 'planner' || panelId === 'data') && !Settings.isFeatureUnlocked(panelId)) {
            Settings.showPasswordModal(
                panelId,
                () => button.click(),
                () => { }
            );
            return;
        }

        // --- Aktuelles Panel ermitteln: Map aktiv, wenn mapContainer sichtbar ---
        const isCurrentlyOnMap = mapContainer.style.display === 'block';

        // --- Schließen-Logik: Erneuter Tap auf offenes Nicht-Map-Panel → zurück zur Map ---
        if (!isCurrentlyOnMap) {
            const activeButton = document.querySelector('.tab-button.active');
            const activePanelId = activeButton ? activeButton.dataset.panel : null;

            if (activePanelId === panelId && panelId !== 'map') {
                panelId = 'map'; // Umleiten: Wechsel zur Map
                button = document.querySelector('.tab-button[data-panel="map"]'); // Nur für active-Klasse
                console.log(`Panel "${activePanelId}" erneut angetippt → schließe und gehe zur Map`);
            }
        }

        // --- Normales Wechsel-Verhalten ---

        // MODIFIZIERT: Zeige Slider nur in 'map' und 'data' (Weather)
        sliderContainer.style.display = (panelId === 'map' || panelId === 'data') ? 'flex' : 'none';

        if (panelId === 'map') {
            mapContainer.style.display = 'block';
            contentPanelsContainer.style.display = 'none';
        } else {
            mapContainer.style.display = 'none';
            contentPanelsContainer.style.display = 'block';
        }

        // Spezifisches Panel anzeigen
        document.querySelectorAll('.content-panel').forEach(p => p.classList.add('hidden'));
        if (panelId !== 'map') {
            const panelToShow = document.getElementById(`panel-${panelId}`);
            if (panelToShow) panelToShow.classList.remove('hidden');
        }

        // Dashboard-Logik
        const trackPositionCheckbox = document.getElementById('trackPositionCheckbox');
        if (panelId === 'dashboard') {
            if (trackPositionCheckbox && !trackPositionCheckbox.checked) {
                trackPositionCheckbox.checked = true;
                trackPositionCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        // Active-Klasse setzen (direkt über panelId)
        document.querySelectorAll('.tab-button').forEach(btn => btn.classList.remove('active'));
        document.querySelector(`.tab-button[data-panel="${panelId}"]`)?.classList.add('active');

        // Body-Attribut für CSS
        document.body.setAttribute('data-active-panel', panelId);

        // Map invalidateSize bei Bedarf
        if (AppState.map && panelId === 'map') {
            setTimeout(() => AppState.map.invalidateSize(), 100);
        }

        console.log(`Tab gewechselt zu: ${panelId}`);
    });

    // Initialer Zustand
    mapContainer.style.display = 'block';
    contentPanelsContainer.style.display = 'none';
    sliderContainer.style.display = 'flex';
    document.querySelector('.tab-button[data-panel="map"]')?.classList.add('active');
    document.body.setAttribute('data-active-panel', 'map');
}
function setupMenuEvents() {
    console.log("setupMenuEvents wird aufgerufen für allgemeine Menü-Logik.");
    const hamburgerBtn = document.getElementById('hamburgerBtn');
    const menu = document.getElementById('menu');
    if (!hamburgerBtn || !menu) return;

    // Hamburger-Button und Klick-außerhalb-Logik
    hamburgerBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
        if (!menu.contains(e.target) && !hamburgerBtn.contains(e.target)) {
            menu.classList.add('hidden');
        }
    });

    // --- KORRIGIERTE LOGIK ZUM ÖFFNEN DER UNTERMENÜS ---
    menu.addEventListener('click', (event) => {
        // Wir interessieren uns nur für das Element, das direkt geklickt wurde.
        const target = event.target;

        // Prüfe, ob das geklickte Element (oder sein direktes Elternelement)
        // eine Menü-Überschrift ist. Das schließt tiefere Elemente wie Buttons aus.
        const isToggleLabel = target.matches('li > span') || target.matches('li > label');

        if (isToggleLabel) {
            // Verhindere, dass der Klick sich weiter ausbreitet
            event.preventDefault();
            event.stopPropagation();

            const submenu = target.closest('li').querySelector('ul.submenu');
            if (submenu) {
                submenu.classList.toggle('hidden');
            }
        }
    });
}

/**
 * Richtet die Klick-Handler für alle Akkordeon-Elemente ein.
 * @private
 */
function setupAccordionEvents() {
    const accordionHeaders = document.querySelectorAll('.accordion-header');
    const allAccordionItems = document.querySelectorAll('.accordion-item'); // Alle Elemente holen

    accordionHeaders.forEach(header => {
        header.addEventListener('click', () => {
            const currentItem = header.parentElement;
            const isOpen = currentItem.classList.contains('active'); // Prüfen, ob das Element BEREITS offen ist

            // Zuerst alle ANDEREN Elemente schließen
            allAccordionItems.forEach(item => {
                if (item !== currentItem) { // Nur andere Elemente schließen
                    item.classList.remove('active');
                }
            });

            // Das geklickte Element umschalten (öffnen, wenn geschlossen; schließen, wenn offen)
            currentItem.classList.toggle('active');
        });
    });
}
function setupInfoIcons() {
    const infoIcons = document.querySelectorAll('.info-icon');

    infoIcons.forEach(icon => {
        // Findet das *direkt folgende* Popup-Element.
        const popup = icon.nextElementSibling;

        if (popup && popup.classList.contains('info-popup')) {
            const infoText = icon.dataset.info;
            if (infoText) {
                popup.textContent = infoText; // Füllt das Popup mit dem Text
            }

            icon.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();

                // Schließe alle anderen offenen Popups
                document.querySelectorAll('.info-popup').forEach(p => {
                    if (p !== popup) p.style.display = 'none';
                });

                // Zeige oder verstecke das aktuelle Popup
                const isVisible = popup.style.display === 'block';
                popup.style.display = isVisible ? 'none' : 'block';
                // Im Viewport halten, sonst verschwindet das Popup hinter der Sidebar
                if (!isVisible) positionFloatingPopup(popup, icon);
            });
            keepFloatingPopupAnchored(popup, icon);
        }
    });

    // Globaler Klick-Listener, um alle Popups zu schließen
    document.addEventListener('click', (event) => {
        if (!event.target.closest('.info-icon')) {
            document.querySelectorAll('.info-popup').forEach(p => {
                p.style.display = 'none';
            });
        }
    });
}

// --- Globale Steuerelemente (Slider, Modellauswahl) ---

/**
 * Richtet die Event-Listener für den Zeit-Slider ein.
 * @private
 */
function setupSliderEvents() {
    const slider = document.getElementById('timeSlider');
    if (!slider) { /*...*/ return; }

    slider.addEventListener('input', () => {
        document.dispatchEvent(new CustomEvent('ui:sliderChanged', {
            detail: { sliderValue: slider.value }, // Wir geben den neuen Wert mit
            bubbles: true,
            cancelable: true
        }));
    });

    slider.addEventListener('change', async () => {
        document.dispatchEvent(new CustomEvent('ui:sliderChangeFinished', {
            detail: { sliderValue: slider.value },
            bubbles: true,
            cancelable: true
        }));
    });
}
function setupModelSelectEvents() {
    const modelSelect = document.getElementById('modelSelect');
    if (!modelSelect) { /*...*/ return; }

    modelSelect.addEventListener('change', () => {
        const newModel = modelSelect.value;
        console.log('Model select changed to:', newModel);

        // Das Eigene Profil lebt nur bis zum Neuladen: nie als Modell speichern,
        // sonst stünde nach einem Neustart ein Modell ohne Daten in den Settings.
        if (newModel !== CUSTOM_PROFILE_MODEL_ID) {
            Settings.state.userSettings.model = newModel;
            Settings.save();
        }

        // Event auslösen, anstatt die Logik hier auszuführen
        document.dispatchEvent(new CustomEvent('ui:modelChanged', {
            detail: { model: newModel }
        }));
    });

    // Der Listener für 'models:available' ist in Ordnung, da er nur die UI aktualisiert
    document.addEventListener('models:available', (event) => {
        const { availableModels, degraded } = event.detail;
        updateModelSelectUI(availableModels);
        updateEnsembleModelUI(availableModels);
        // Notbehelfsliste bei Ausfall von api.open-meteo.com: gespeicherte Auswahl nicht beschneiden
        if (!degraded) cleanupSelectedEnsembleModels(availableModels);
    });
}
function setupModelInfoButtonEvents() {
    const modelInfoButton = document.getElementById('modelInfoButton');
    const modelInfoPopup = document.getElementById('modelInfoPopup');

    if (!modelInfoButton || !modelInfoPopup) return;

    const reposition = keepFloatingPopupAnchored(modelInfoPopup, modelInfoButton);

    modelInfoButton.addEventListener('click', (event) => {
        event.stopPropagation(); // Verhindert, dass der Klick das Document-Event auslöst
        const isVisible = modelInfoPopup.style.display === 'block';
        modelInfoPopup.style.display = isVisible ? 'none' : 'block';
        if (!isVisible) reposition();
    });

    // Schließt das Popup, wenn irgendwo anders hingeklickt wird
    document.addEventListener('click', (event) => {
        if (modelInfoPopup.style.display === 'block' && !modelInfoButton.contains(event.target)) {
            modelInfoPopup.style.display = 'none';
        }
    });
}
function setupCoordinateEvents() {
    Coordinates.initializeLocationSearch();
    console.log("Coordinate events setup complete.");
}
function setupMapEventListeners() {
    console.log("App: Richte Event-Listener für Karten-Events ein.");

    if (!AppState.map) {
        console.error("Karte nicht initialisiert, Event-Listener können nicht gesetzt werden.");
        return;
    }

    const mapMoveHandler = () => {
        document.dispatchEvent(new CustomEvent('map:moved'));
    };

    const debouncedCacheHandler = Utils.debounce(() => {
        cacheVisibleTiles({
            map: AppState.map,
            baseMaps: AppState.baseMaps,
            onProgress: displayProgress,
            onComplete: (message) => {
                hideProgress();
                if (message) Utils.handleMessage(message);
            },
            onCancel: () => {
                hideProgress();
                Utils.handleMessage(I18n.t('map.cache.status_cancelled_all'));
            }
        });
    }, 1000);

    AppState.map.on('zoomend', mapMoveHandler);
    AppState.map.on('moveend', mapMoveHandler);
    AppState.map.on('moveend', debouncedCacheHandler); // Caching kann parallel laufen
}
/**
 * Richtet den Event-Listener für die "Alle Formate anzeigen" / "Weniger anzeigen" Links
 * in den DIP- und HARP-Popups ein.
 * @private
 */
function setupPopupFormatToggle() {
    if (!AppState.map) {
        console.warn('Map not initialized, skipping setup for popup format toggle.');
        return;
    }

    AppState.map.getContainer().addEventListener('click', (e) => {
        // Pin Jump Button im HARP-Popup
        if (e.target.closest('.pin-jump-btn')) {
            e.preventDefault();
            document.dispatchEvent(new CustomEvent('pin:createPin'));
            return;
        }
        // Alle Pins löschen Link im HARP-Popup
        if (e.target.closest('.clear-all-pins-btn')) {
            e.preventDefault();
            document.dispatchEvent(new CustomEvent('pin:clearAll'));
            return;
        }
        // QFE-Kalibrierung im DIP-Popup: Wert antippen öffnet die Eingabe
        if (e.target.closest('.qfe-calibrate-trigger')) {
            e.preventDefault();
            const isExpanded = e.target.closest('.leaflet-popup-content')
                ?.querySelector('.toggle-coords-format')?.dataset.expanded === 'true';
            displayManager.refreshMarkerPopup(isExpanded, true, true);
            return;
        }
        // QFE-Kalibrierung bestätigen
        if (e.target.closest('.qfe-calibrate-confirm')) {
            e.preventDefault();
            const popupContent = e.target.closest('.leaflet-popup-content');
            const isExpanded = popupContent?.querySelector('.toggle-coords-format')?.dataset.expanded === 'true';
            const input = popupContent?.querySelector('#qfe-calibrate-input');
            const measuredQfe = input ? parseFloat(input.value) : NaN;

            if (!isNaN(measuredQfe) && Utils.calibrateQfeFromMeasurement(measuredQfe, getSliderValue())) {
                if (AppState.harpMarker) {
                    const harpPos = AppState.harpMarker.getLatLng();
                    mapManager.updateHarpMarkerPopup(AppState.harpMarker, harpPos.lat, harpPos.lng);
                }
            } else {
                displayWarning(I18n.t('map.qfe_calibrate_invalid'));
            }
            displayManager.refreshMarkerPopup(isExpanded, true, false);
            return;
        }
        // QFE-Kalibrierung abbrechen
        if (e.target.closest('.qfe-calibrate-cancel')) {
            e.preventDefault();
            const isExpanded = e.target.closest('.leaflet-popup-content')
                ?.querySelector('.toggle-coords-format')?.dataset.expanded === 'true';
            displayManager.refreshMarkerPopup(isExpanded, true, false);
            return;
        }
        // Prüfen, ob auf einen unserer Links geklickt wurde
        if (e.target.classList.contains('toggle-coords-format')) {
            e.preventDefault(); // Verhindert, dass der Link die Seite neu lädt
            const target = e.target;
            const markerType = target.dataset.markerType;
            const isCurrentlyExpanded = target.dataset.expanded === 'true';

            if (markerType === 'dip') {
                // Ruft die Funktion auf, die das DIP-Popup neu rendert, mit dem umgekehrten Status
                displayManager.refreshMarkerPopup(!isCurrentlyExpanded, true); // Erzwingt das Öffnen
            } else if (markerType === 'harp' && AppState.harpMarker) {
                // Liest die im Link gespeicherten Koordinaten
                const lat = parseFloat(target.dataset.lat);
                const lng = parseFloat(target.dataset.lng);
                // Ruft die Funktion auf, die das HARP-Popup neu rendert, mit dem umgekehrten Status
                mapManager.updateHarpMarkerPopup(AppState.harpMarker, lat, lng, true, !isCurrentlyExpanded);
            }
        }
    });
}

// --- Planner- & Berechnungs-spezifische Events ---

function setupJumpRunTrackEvents() {
    console.log("App: Richte Event-Listener für Track-Einstellungen ein.");

    const setupInput = (inputId, settingName) => {
        const element = document.getElementById(inputId);
        if (element) {
            // Setze den Initialwert basierend auf Settings
            element.value = Settings.state.userSettings[settingName] || 0;
            console.log(`Set ${inputId} to initial value:`, element.value);
            element.addEventListener('input', () => {
                const value = parseFloat(element.value);
                if (isNaN(value)) return;
                Settings.state.userSettings[settingName] = value;
                Settings.save();
                displayManager.updateJumpRunTrackDisplay();
            });
        }
    };

    setupInput('numberOfJumpers', 'numberOfJumpers');
    setupInput('jumperSeparation', 'jumperSeparation');
    setupInput('jumpRunTrackOffset', 'jumpRunTrackOffset');
    setupInput('jumpRunTrackForwardOffset', 'jumpRunTrackForwardOffset');

    // Initiale nm-Hints setzen und bei Offset-Änderungen aktualisieren
    updateOffsetNmHints();
    document.getElementById('jumpRunTrackOffset')?.addEventListener('input', updateOffsetNmHints);
    document.getElementById('jumpRunTrackForwardOffset')?.addEventListener('input', updateOffsetNmHints);

    const directionInput = document.getElementById('jumpRunTrackDirection');
    if (directionInput) {
        // Initialwert setzen
        const savedJRT = Settings.state.userSettings.customJumpRunDirection;
        if (savedJRT !== null && savedJRT !== undefined) {
            const parsed = parseFloat(savedJRT);
            directionInput.value = Number.isFinite(parsed)
                ? Math.round(Utils.applyNorthReference(parsed, AppState.lastLat, AppState.lastLng))
                : savedJRT; // pass through non-numeric values like "IN", "CR+", "CR-"
        } else {
            directionInput.value = '';
        }

        directionInput.addEventListener('change', () => {
            const value = directionInput.value.trim();

            // --- Offsets zurücksetzen ---
            Settings.state.userSettings.jumpRunTrackOffset = 0;
            Settings.state.userSettings.jumpRunTrackForwardOffset = 0;
            const offsetInput = document.getElementById('jumpRunTrackOffset');
            const forwardOffsetInput = document.getElementById('jumpRunTrackForwardOffset');
            if (offsetInput) offsetInput.value = 0;
            if (forwardOffsetInput) forwardOffsetInput.value = 0;
            updateOffsetNmHints();
            console.log('Manuelle JRT-Richtungsänderung: Offsets auf 0 zurückgesetzt.');

            let saveValue = value || null;
            if (saveValue) {
                const parsed = parseFloat(saveValue);
                if (Number.isFinite(parsed)) {
                    saveValue = Utils.reverseNorthReference(parsed, AppState.lastLat, AppState.lastLng);
                }
            }
            Settings.state.userSettings.customJumpRunDirection = saveValue;
            Settings.save();
            console.log(`JRT direction input: "${value}", saved as: ${Settings.state.userSettings.customJumpRunDirection}`);

            // 1. UI Input Event auslösen
            document.dispatchEvent(new CustomEvent('ui:inputChanged', {
                detail: { name: 'jumpRunTrackDirection', value: Settings.state.userSettings.customJumpRunDirection }
            }));

            // 2. WICHTIG: Explizit Neuberechnung anfordern.
            document.dispatchEvent(new CustomEvent('ui:recalculateJump'));
        });
    }

    const showTrackCheckbox = document.getElementById('showJumpRunTrack');
    if (showTrackCheckbox) {
        showTrackCheckbox.addEventListener('change', (e) => {
            Settings.state.userSettings.showJumpRunTrack = e.target.checked;
            Settings.save();
            displayManager.updateJumpRunTrackDisplay();
        });
    }
}
function setupSafetyHeightValidation() {
    const input = document.getElementById('safetyHeight');
    if (!input) return;

    input.addEventListener('change', () => {
        const value = parseFloat(input.value);
        if (isNaN(value)) return;

        const heightUnit = Settings.getValue('heightUnit', 'radio', 'm');

        // 1. Relevante Werte aus der UI lesen (um den aktuellen Editier-Stand zu haben)
        const openingAlt = parseFloat(document.getElementById('openingAltitude')?.value) || 0;
        const legDown = parseFloat(document.getElementById('legHeightDownwind')?.value) || 0;

        // 2. Puffer in die aktuelle Einheit umrechnen
        // CANOPY_OPENING_BUFFER_METERS ist meist 200m
        const buffer = heightUnit === 'ft'
            ? CANOPY_OPENING_BUFFER_METERS * CONVERSIONS.METERS_TO_FEET
            : CANOPY_OPENING_BUFFER_METERS;

        // 3. Verfügbare Höhe berechnen (Öffnung - Puffer - Pattern Entry)
        const availableHeight = openingAlt - buffer - legDown;

        // 4. Festes Limit (600m)
        const limit600 = heightUnit === 'ft' ? 1968 : 600;

        // 5. Das tatsächliche Limit ist das Minimum aus beiden
        // Wir runden ab (floor), um "krumme" Kommazahlen beim Reset zu vermeiden
        const maxAllowed = Math.floor(Math.max(0, Math.min(availableHeight, limit600)));

        if (value > maxAllowed) {
            // 1. Grund für die Warnmeldung ermitteln und direkt den fertigen übersetzten Satz holen
            let warningMessage = "";
            if (availableHeight < limit600) {
                // Zu wenig Höhe insgesamt
                warningMessage = I18n.t('planner.safety_height_exceeds', { max: maxAllowed, unit: heightUnit });
            } else {
                // Generelles Limit
                warningMessage = I18n.t('planner.safety_height_limited', { max: maxAllowed, unit: heightUnit });
            }

            // 2. Warnung anzeigen
            displayWarning(warningMessage);

            // 2. Wert im Input korrigieren
            input.value = maxAllowed;

            // 3. Settings speichern
            Settings.state.userSettings.safetyHeight = maxAllowed;
            Settings.save();

            // 4. Neuberechnung auslösen
            document.dispatchEvent(new CustomEvent('ui:inputChanged', {
                detail: { name: 'safetyHeight', value: maxAllowed }
            }));
        }
    });
}
function setupCutawayRadioButtons() {
    const cutAwayRadios = document.querySelectorAll('input[name="cutAwayState"]');
    if (cutAwayRadios.length === 0) return;

    // Set the initial state from saved settings
    const currentSetting = Settings.state.userSettings.cutAwayState || 'Partially';
    const activeRadio = document.querySelector(`input[name="cutAwayState"][value="${currentSetting}"]`);
    if (activeRadio) {
        activeRadio.checked = true;
    }

    // Add event listeners
    cutAwayRadios.forEach(radio => {
        radio.addEventListener('change', () => {
            if (radio.checked) {
                console.log(`Cut Away State changed to: ${radio.value}`);

                // 1. Save the new setting
                Settings.state.userSettings.cutAwayState = radio.value;
                Settings.save();

                // 2. Trigger the recalculation and redraw
                document.dispatchEvent(new CustomEvent('ui:recalculateJump'));

            }
        });
    });
}
function setupResetCutAwayMarkerButton() {
    const resetButton = document.getElementById('resetCutAwayMarker');
    if (resetButton) {
        resetButton.addEventListener('click', () => {
            if (!AppState.map) {
                console.warn('Map not initialized, cannot reset cut-away marker');
                return;
            }
            if (AppState.cutAwayMarker) {
                AppState.map.removeLayer(AppState.cutAwayMarker);
                AppState.cutAwayMarker = null;
                AppState.cutAwayLat = null;
                AppState.cutAwayLng = null;
                console.log('Cut-away marker reset');
                if (AppState.cutAwayCircle) {
                    AppState.map.removeLayer(AppState.cutAwayCircle);
                    AppState.cutAwayCircle = null;
                    console.log('Cleared cut-away circle');
                }
                document.getElementById('info').textContent = I18n.t('planner.place_cut_away_hint');
            }
        });
    }
}
function setupDeselectAllEnsembleButton() {
    const deselectButton = document.getElementById('deselectAllEnsembleButton');
    if (!deselectButton) return;

    deselectButton.addEventListener('click', () => {
        // 1. Finde alle Checkboxen der Ensemble-Modelle
        const ensembleCheckboxes = document.querySelectorAll('#ensembleModelsSubmenu input[type="checkbox"]');

        // 2. Entferne bei allen den Haken
        ensembleCheckboxes.forEach(checkbox => {
            checkbox.checked = false;
        });

        // 3. Leere die Auswahl in den Einstellungen und speichere
        Settings.state.userSettings.selectedEnsembleModels = [];
        Settings.save();

        // 4. Lösche die geladenen Ensemble-Daten und die Visualisierungen
        AppState.ensembleModelsData = null;
        clearEnsembleVisualizations();

        Utils.handleMessage(I18n.t('planner.deselect_all'));
    });
}
/**
 * Richtet den Event-Listener für den Terrain-Analyse-Button ein.
 * @private
 */
function setupTerrainAnalysisEvents() {
    const analyzeTerrainBtn = document.getElementById('analyzeTerrainButton');
    if (analyzeTerrainBtn) {
        analyzeTerrainBtn.addEventListener('click', async () => {
            // Toggle: Wenn Analyse aktiv → deaktivieren
            if (AppState.terrainDangerousPoints !== null) {
                AppState.terrainDangerousPoints = null;
                AppState.terrainAllPoints = null;
                mapManager.clearTerrainWarning();
                _setTerrainButtonState(analyzeTerrainBtn, 'inactive');
                return;
            }

            if (!AppState.weatherData || AppState.lastLat == null || AppState.lastLng == null) {
                Utils.handleError(I18n.t('planner.error_location_weather'));
                return;
            }

            if (!Settings.state.userSettings.showCanopyArea) {
                Utils.handleError(I18n.t('planner.error_activate_canopy'));
                return;
            }

            toggleLoading(true, 'Analyzing terrain, this may take a moment...');

            try {
                const dangerousPoints = await JumpPlanner.analyzeTerrainClearance();
                AppState.terrainDangerousPoints = dangerousPoints.length > 0 ? dangerousPoints : [];
                mapManager.drawTerrainHeatmap(AppState.terrainAllPoints, AppState.terrainRequiredClearance);

                // Eine Snackbar ersetzt die vorige, deshalb beide Hinweise in einer Meldung
                const warnings = [];
                if (dangerousPoints.length > 0) warnings.push(I18n.t('planner.terrain_warning'));
                if (AppState.terrainMissingPoints > 0) {
                    warnings.push(I18n.t('planner.terrain_incomplete', {
                        missing: AppState.terrainMissingPoints,
                        total: AppState.terrainMissingPoints + AppState.terrainAllPoints.length
                    }));
                }
                if (warnings.length > 0) displayWarning(warnings.join(' '));
                _setTerrainButtonState(analyzeTerrainBtn, 'active');

            } catch (error) {
                console.error("Terrain analysis failed:", error);
                Utils.handleError(error.message || I18n.t('planner.terrain_error'));
                AppState.terrainDangerousPoints = null;
                AppState.terrainAllPoints = null;
                _setTerrainButtonState(analyzeTerrainBtn, 'inactive');
            } finally {
                toggleLoading(false);
            }
        });
    }
}

/**
 * Setzt den visuellen Zustand des Terrain-Analyse-Buttons.
 * @param {HTMLElement} btn - Der Button.
 * @param {'safe'|'danger'|'inactive'} state - Der Zustand.
 * @private
 */
function _setTerrainButtonState(btn, state) {
    if (!btn) return;
    btn.classList.remove('btn-secondary', 'btn-primary', 'btn-success', 'btn-danger');
    if (state === 'active') {
        btn.classList.add('btn-primary');
        btn.textContent = I18n.t('planner.analyze_terrain_active');
    } else {
        btn.classList.add('btn-secondary');
        btn.textContent = I18n.t('planner.analyze_terrain');
    }
}
/**
 * Verarbeitet die Logik, wenn eine der "Lock Landing Direction" Checkboxen
 * (entweder LL oder RR) geändert wird.
 * @param {HTMLInputElement} checkbox - Die Checkbox, die das Event ausgelöst hat.
 * @param {'LL'|'RR'} type - Der Typ der Checkbox (LL oder RR).
 */
function handleLockCheckboxChange(checkbox, type) {
    const isLocked = checkbox.checked;

    // Alle relevanten UI-Elemente holen
    const customLL = document.getElementById('customLandingDirectionLL');
    const customRR = document.getElementById('customLandingDirectionRR');
    const radioLL = document.querySelector('input[name="landingDirection"][value="LL"]');
    const radioRR = document.querySelector('input[name="landingDirection"][value="RR"]');
    const lockCheckboxLL = document.getElementById('lockLandingDirectionLL');
    const lockCheckboxRR = document.getElementById('lockLandingDirectionRR');

    const activeInput = (type === 'LL') ? customLL : customRR;
    const otherCheckbox = (type === 'LL') ? lockCheckboxRR : lockCheckboxLL;

    if (isLocked) {
        // --- SPERREN ---
        const direction = parseInt(activeInput.value, 10);

        if (activeInput && !isNaN(direction) && direction >= 0 && direction <= 360) {
            AppState.isLandingDirectionLocked = true;
            AppState.lockedLandingDirection = direction;
            console.log(`Landing direction locked to: ${direction}°`);
            Utils.handleMessage(I18n.t('planner.direction_locked', { direction: direction }));

            // Alle Eingaben deaktivieren
            if (customLL) customLL.disabled = true;
            if (customRR) customRR.disabled = true;
            if (radioLL) radioLL.disabled = true;
            if (radioRR) radioRR.disabled = true;

        } else {
            // Sperren fehlgeschlagen (ungültiger Wert)
            console.warn('Invalid landing direction to lock. Unchecking.');
            Utils.handleError(I18n.t('planner.direction_invalid'));
            checkbox.checked = false; // Checkbox zurücksetzen
            AppState.isLandingDirectionLocked = false;
            AppState.lockedLandingDirection = null;
        }
    } else {
        // --- ENTSPERREN ---
        console.log('Landing direction unlocked.');
        AppState.isLandingDirectionLocked = false;
        AppState.lockedLandingDirection = null;

        // Radio-Buttons wieder aktivieren
        if (radioLL) radioLL.disabled = false;
        if (radioRR) radioRR.disabled = false;

        // Nur das aktive Input-Feld wieder aktivieren
        if (customLL) customLL.disabled = (type !== 'LL');
        if (customRR) customRR.disabled = (type !== 'RR');

        // Sicherstellen, dass die andere Checkbox (falls sie existiert) auch "unlocked" ist
        if (otherCheckbox) otherCheckbox.checked = false;

        // Event auslösen, um die Felder ggf. mit der Windrichtung zu aktualisieren
        dispatchAppEvent('ui:sliderChanged', { sliderValue: getSliderValue() });
    }
}

// --- Track & Datei-Management ---

function setupTrackEvents() {
    const uploadButton = document.getElementById('uploadTrackButton');
    // Das trackFileInput wird für die native App nicht mehr benötigt
    const fileNameDisplay = document.getElementById('fileNameDisplay');
    const clearTrackButton = document.getElementById('clearTrack');

    if (!uploadButton || !fileNameDisplay || !clearTrackButton) {
        console.error('One or more track upload elements are missing from the DOM.');
        return;
    }

    // Klick auf den Button startet den nativen File Picker
    uploadButton.addEventListener('click', async () => {
        try {
            const result = await FilePicker.pickFiles({
                types: [
                    'application/gpx+xml',
                    'text/csv',
                    'text/comma-separated-values',
                    'application/octet-stream', // Erlaubt generische Binärdateien
                    'public.content',           // Generischer Inhaltstyp für iOS
                    'public.data'               // Generischer Datentyp für iOS
                ],
                readData: false
            });

            const file = result.files[0];
            if (!file) return;

            const loadingElement = document.getElementById('loading');
            fileNameDisplay.removeAttribute('data-i18n'); // Verhindert das Überschreiben beim Sprachwechsel
            fileNameDisplay.textContent = file.name;
            fileNameDisplay.style.fontStyle = 'normal';
            if (loadingElement) loadingElement.style.display = 'block';

            const extension = file.name.split('.').pop().toLowerCase();

            // WICHTIG: Wir übergeben das native 'file'-Objekt (inkl. 'path') an die Ladefunktionen
            if (extension === 'gpx') {
                await loadGpxTrack(file);
            } else if (extension === 'csv') {
                await loadCsvTrackUTC(file);
            } else if (extension === 'kml') {
                await loadKmlTrack(file);
            } else {
                Utils.handleError(I18n.t('tracks.error_unsupported_format'));
            }

        } catch (error) {
            // Fehlerbehandlung, z.B. wenn der Nutzer die Auswahl abbricht
            console.log('File picker was cancelled or failed.', error);
        } finally {
            const loadingElement = document.getElementById('loading');
            if (loadingElement) loadingElement.style.display = 'none';
        }
    });

    clearTrackButton.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!AppState.map) { Utils.handleError(I18n.t('tracks.error_clear_init')); return; }

        if (AppState.gpxLayer) {
            try {
                if (AppState.map.hasLayer(AppState.gpxLayer)) AppState.map.removeLayer(AppState.gpxLayer);
                AppState.gpxLayer = null;
                AppState.gpxPoints = [];
                AppState.isTrackLoaded = false;

                const trackFileInput = document.getElementById('trackFileInput');
                trackFileInput.value = ''; // Input zurücksetzen
                fileNameDisplay.setAttribute('data-i18n', 'settings.no_file_chosen'); // Reaktiviert die Übersetzung
                fileNameDisplay.textContent = I18n.t('settings.no_file_chosen');      // Setzt sofort den richtigen Text
                fileNameDisplay.style.fontStyle = 'italic';

            } catch (error) {
                Utils.handleError(I18n.t('tracks.error_clear_failed', { message: error.message }));
            }
        } else {
            Utils.handleMessage(I18n.t('tracks.no_track_to_clear'));
        }
    });
}
// --- Eigenes Profil (Radiosonde / NinJo-TEMP) ---

/** Profildateien sind klein (< 1 MB); größere sind sicher keine Sonden-/TEMP-Datei. */
const CUSTOM_PROFILE_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Rohbytes einer per FilePicker gewählten Datei. Bewusst nicht als UTF-8 lesen wie beim
 * Track-Import: Windsond-Exporte sind Latin-1, das würde nativ scheitern bzw. Zeichen
 * verfälschen. decodeProfileBytes() erkennt die Kodierung selbst.
 */
async function _pickedFileBytes(file) {
    if (file.blob) return new Uint8Array(await file.blob.arrayBuffer()); // Web
    if (file.data) { // iOS/Android mit readData: true (Base64)
        const bin = atob(file.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    }
    throw new Error('no file data');
}

function setupCustomProfileEvents() {
    const uploadButton = document.getElementById('uploadCustomProfileButton');
    const fileNameDisplay = document.getElementById('customProfileFileName');
    const clearButton = document.getElementById('clearCustomProfile');
    const modelSelect = document.getElementById('modelSelect');
    if (!uploadButton || !fileNameDisplay || !clearButton || !modelSelect) return;

    const resetFileName = () => {
        fileNameDisplay.setAttribute('data-i18n', 'settings.no_file_chosen');
        fileNameDisplay.textContent = I18n.t('settings.no_file_chosen');
        fileNameDisplay.style.fontStyle = 'italic';
    };

    const selectModel = (value) => {
        modelSelect.value = value;
        modelSelect.dispatchEvent(new Event('change'));
    };

    uploadButton.addEventListener('click', async () => {
        // Das Profil wird am DIP verankert -> ohne Position nichts zu rechnen
        if (AppState.lastLat == null || AppState.lastLng == null) {
            Utils.handleError(I18n.t('map.select_position'));
            return;
        }

        let file;
        try {
            const result = await FilePicker.pickFiles({
                types: ['text/plain', 'text/csv', 'application/octet-stream', 'public.text', 'public.data'],
                limit: 1,
                readData: true,
            });
            file = result.files[0];
        } catch (error) {
            console.log('[customProfile] File picker cancelled or failed.', error);
            return;
        }
        if (!file) return;

        try {
            if (file.size > CUSTOM_PROFILE_MAX_BYTES) {
                Utils.handleError(I18n.t('custom_profile.error_file_too_large'));
                return;
            }
            const text = decodeProfileBytes(await _pickedFileBytes(file));
            const profile = await openCustomProfileDialog({
                filename: file.name,
                text,
                defaultGroundM: Number.isFinite(AppState.lastAltitude) ? AppState.lastAltitude : undefined,
            });
            if (!profile) return;

            setCustomProfile(profile);
            fileNameDisplay.removeAttribute('data-i18n');
            fileNameDisplay.textContent = file.name;
            fileNameDisplay.style.fontStyle = 'normal';

            // Ein fester Zeitpunkt lässt sich nicht automatisch aktualisieren
            const autoupdateCheckbox = document.getElementById('autoupdateCheckbox');
            if (autoupdateCheckbox?.checked) {
                autoupdateCheckbox.checked = false;
                Settings.state.userSettings.autoupdate = false;
                Settings.save();
                stopAutoupdate();
            }

            if (![...modelSelect.options].some(o => o.value === CUSTOM_PROFILE_MODEL_ID)) {
                modelSelect.appendChild(new Option(`★ ${I18n.t('custom_profile.model_label')}`, CUSTOM_PROFILE_MODEL_ID));
            }
            selectModel(CUSTOM_PROFILE_MODEL_ID);
            Utils.handleMessage(I18n.t('custom_profile.loaded', { file: file.name, levels: profile.levelCount }));
        } catch (error) {
            console.error('[customProfile] Import fehlgeschlagen:', error);
            Utils.handleError(I18n.t('custom_profile.error_parse', { message: error.message }));
        }
    });

    clearButton.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!hasCustomProfile()) {
            Utils.handleMessage(I18n.t('custom_profile.none_loaded'));
            return;
        }
        const wasSelected = modelSelect.value === CUSTOM_PROFILE_MODEL_ID;
        clearCustomProfile();
        resetFileName();
        [...modelSelect.options].filter(o => o.value === CUSTOM_PROFILE_MODEL_ID).forEach(o => o.remove());
        if (wasSelected) {
            // Zurück zum zuletzt gespeicherten Modell (das Profil wurde nie gespeichert)
            const saved = Settings.state.userSettings.model;
            const fallback = [...modelSelect.options].some(o => o.value === saved) ? saved : modelSelect.options[0]?.value;
            if (fallback) selectModel(fallback);
        }
        Utils.handleMessage(I18n.t('custom_profile.removed'));
    });
}
function setupGpxExportEvent() {
    const exportCombinedBtn = document.getElementById('exportCombinedGpxButton');

    if (exportCombinedBtn) {
        exportCombinedBtn.addEventListener('click', async () => {
            const options = {
                includeJumpRun: document.getElementById('exportJumpRun')?.checked || false,
                includePattern: document.getElementById('exportLandingPattern')?.checked || false,
                includeExitCircles: document.getElementById('exportExitCircles')?.checked || false,
                includeCanopyCircles: document.getElementById('exportCanopyCircles')?.checked || false,
                includeDrawings: document.getElementById('exportDrawings')?.checked || false,

                mergeTracks: document.getElementById('mergeTracksCheckbox')?.checked || false
            };

            if (!Object.values(options).some(v => v)) {
                Utils.handleError(I18n.t('tracks.error_select_elements'));
                return;
            }

            await exportCompositeJumpGpx(options);
        });
    }
}

// --- Einstellungs-Panel ---

function setupSettingsPanels() {
    console.log("Setting up settings panel interactions...");

    // Eine Hilfsfunktion, um die Logik nicht zu wiederholen
    const setupSelectControl = (elementId, settingPath) => {
        const selectElement = document.getElementById(elementId);
        if (!selectElement) {
            console.error(`Settings element not found: #${elementId}`);
            return;
        }

        let currentValue = Settings.state.userSettings;
        const pathKeys = settingPath.split('.');
        pathKeys.forEach(key => {
            currentValue = currentValue ? currentValue[key] : undefined;
        });

        if (currentValue !== undefined) {
            selectElement.value = currentValue;
        }

        selectElement.addEventListener('change', (event) => {
            let settingRef = Settings.state.userSettings;

            // Gehe den Pfad entlang bis zum vorletzten Schlüssel
            for (let i = 0; i < pathKeys.length - 1; i++) {
                const key = pathKeys[i];
                // Wenn ein Teil des Pfades nicht existiert, erstelle ihn als leeres Objekt
                if (settingRef[key] === undefined || typeof settingRef[key] !== 'object') {
                    console.warn(`Creating missing settings path: ${key}`);
                    settingRef[key] = {};
                }
                settingRef = settingRef[key];
            }

            // Der letzte Schlüssel im Pfad (z.B. 'refLevel')
            const finalKey = pathKeys[pathKeys.length - 1];

            // Jetzt ist sichergestellt, dass settingRef ein gültiges Objekt ist
            if (settingRef) {
                settingRef[finalKey] = event.target.value;
                Settings.save(); // Speichern
                console.log(`Setting '${settingPath}' changed to:`, event.target.value);
                document.dispatchEvent(new CustomEvent('setting:changed', { detail: { key: settingPath, value: event.target.value } }));
            } else {
                console.error(`Failed to save setting. Parent object for path '${settingPath}' is not valid.`);
            }
        });
    };

    // Units Panel
    setupSelectControl('refLevel', 'refLevel');
    setupCheckbox('showFtAmslCheckbox', 'showFtAmsl', (checkbox) => {
        Settings.state.userSettings.showFtAmsl = checkbox.checked;
        Settings.save();
        document.dispatchEvent(new CustomEvent('setting:changed', {
            detail: { key: 'showFtAmsl', value: checkbox.checked }
        }));
    });
    setupSelectControl('heightUnit', 'heightUnit');
    setupSelectControl('temperatureUnit', 'temperatureUnit');
    setupSelectControl('windUnit', 'windUnit');
    setupSelectControl('timeZone', 'timeZone');
    setupSelectControl('coordFormat', 'coordFormat');
    setupSelectControl('maxForecastTime', 'maxForecastTime');
    setupSelectControl('northReference', 'northReference');

    // Download Panel
    setupSelectControl('downloadFormat', 'downloadFormat');
}
function setupCheckboxEvents() {
    if (!AppState.map) {
        console.warn('Map not initialized, skipping setupCheckboxEvents');
        return;
    }

    setupCheckbox('showExitAreaCheckbox', 'showExitArea', (checkbox) => {
        Settings.state.userSettings.showExitArea = checkbox.checked;
        Settings.save();
        document.dispatchEvent(new CustomEvent('ui:jumpFeatureChanged'));
    });

    setupCheckbox('showCanopyAreaCheckbox', 'showCanopyArea', (checkbox) => {
        Settings.state.userSettings.showCanopyArea = checkbox.checked;
        Settings.save();
        document.dispatchEvent(new CustomEvent('ui:jumpFeatureChanged'));
    });

    setupCheckbox('showJumpRunTrack', 'showJumpRunTrack', (checkbox) => {
        Settings.state.userSettings.showJumpRunTrack = checkbox.checked;
        Settings.save();

        document.dispatchEvent(new CustomEvent('ui:showJumpRunTrackChanged', {
            detail: { checked: checkbox.checked }
        }));
    });

    setupCheckbox('showCutAwayFinder', 'showCutAwayFinder', (checkbox) => {
        Settings.state.userSettings.showCutAwayFinder = checkbox.checked;
        Settings.save();

        document.dispatchEvent(new CustomEvent('ui:showCutAwayFinderChanged', {
            detail: { checked: checkbox.checked }
        }));
    });

    setupCheckbox('showLandingPattern', 'showLandingPattern', (checkbox) => {
        Settings.state.userSettings.showLandingPattern = checkbox.checked;
        Settings.save();

        // Sende ein spezifisches Event, je nach Zustand der Checkbox
        if (checkbox.checked) {
            document.dispatchEvent(new CustomEvent('ui:landingPatternEnabled'));
        } else {
            document.dispatchEvent(new CustomEvent('ui:landingPatternDisabled'));
        }
    });

    setupCheckbox('lockLandingDirectionLL', null, (checkbox) => {
        handleLockCheckboxChange(checkbox, 'LL');
    });

    setupCheckbox('lockLandingDirectionRR', null, (checkbox) => {
        handleLockCheckboxChange(checkbox, 'RR');
    });

    setupCheckbox('trackPositionCheckbox', 'trackPosition', (checkbox) => {
        Settings.state.userSettings.trackPosition = checkbox.checked;
        Settings.save();

        document.dispatchEvent(new CustomEvent('ui:trackPositionToggled', {
            detail: { checked: checkbox.checked }
        }));
    });

    setupCheckbox('lockInteractionCheckbox', 'isInteractionLocked', (checkbox) => {
        const isLocked = checkbox.checked;
        Settings.state.userSettings.isInteractionLocked = isLocked;
        Settings.save();

        // GeoMan-Steuerung (de-)aktivieren
        mapManager.toggleGeoManControls(isLocked);

        // Draggable-Status des JRT-Markers (Flugzeug) aktualisieren
        if (AppState.jumpRunTrackLayerGroup) {
            AppState.jumpRunTrackLayerGroup.eachLayer(layer => {
                if (layer instanceof L.Marker && layer.options.icon && layer.options.icon.options.iconUrl.includes('airplane')) {
                    if (isLocked) {
                        layer.dragging.disable();
                    } else {
                        layer.dragging.enable();
                    }
                }
            });
        }

        // DIP Marker (Hauptmarker)
        if (AppState.currentMarker) {
            if (isLocked) {
                AppState.currentMarker.dragging.disable();
            } else {
                AppState.currentMarker.dragging.enable();
            }
        }

        // HARP Marker
        if (AppState.harpMarker) {
            // HINWEIS: Der HARP-Marker war ursprünglich nicht verschiebbar. 
            // Diese Zeilen fügen die Sperr-Logik hinzu, falls er doch verschiebbar gemacht wird.
            if (isLocked) {
                if (AppState.harpMarker.dragging) AppState.harpMarker.dragging.disable();
            } else {
                if (AppState.harpMarker.dragging) AppState.harpMarker.dragging.enable();
            }
        }

        // Cutaway Marker
        if (AppState.cutAwayMarker) {
            if (isLocked) {
                AppState.cutAwayMarker.dragging.disable();
            } else {
                AppState.cutAwayMarker.dragging.enable();
            }
        }


        if (isLocked) {
            Utils.handleMessage(I18n.t('messages.interaction_locked'));
        } else {
            Utils.handleMessage(I18n.t('messages.interaction_unlocked'));
        }
    });

    const showJumpMasterLineCheckbox = document.getElementById('showJumpMasterLine');
    if (showJumpMasterLineCheckbox) {
        showJumpMasterLineCheckbox.disabled = !Settings.state.userSettings.trackPosition;
        showJumpMasterLineCheckbox.style.opacity = showJumpMasterLineCheckbox.disabled ? '0.5' : '1';

        showJumpMasterLineCheckbox.addEventListener('change', () => {
            const isChecked = showJumpMasterLineCheckbox.checked;

            if (isChecked && showJumpMasterLineCheckbox.disabled) {
                showJumpMasterLineCheckbox.checked = false;
                Utils.handleError(I18n.t('messages.start_tracking_first'));
                return;
            }

            Settings.state.userSettings.showJumpMasterLine = isChecked;
            Settings.save();
            dispatchAppEvent('ui:showJumpMasterLineChanged', { isChecked });

            // Finde das zugehörige Submenü
            const submenu = showJumpMasterLineCheckbox.closest('li')?.querySelector('ul.submenu');

            // Rufe die Hilfsfunktion auf, um das Menü basierend auf dem Status der Checkbox ein- oder auszublenden
            if (submenu) {
                toggleSubmenu(showJumpMasterLineCheckbox, submenu, isChecked);
            }
        });
    }

    setupRadioGroup('jumpMasterLineTarget', () => {
        // Holt den neuen Wert und speichert ihn
        const newValue = Settings.getValue('jumpMasterLineTarget', 'DIP');
        Settings.state.userSettings.jumpMasterLineTarget = newValue;
        Settings.save();
        console.log('jumpMasterLineTarget changed:', newValue);

        document.dispatchEvent(new CustomEvent('ui:jumpMasterLineTargetChanged'));
    });

    const placeHarpButton = document.getElementById('placeHarpButton');
    if (placeHarpButton) {
        placeHarpButton.addEventListener('click', () => {
            AppState.isPlacingHarp = true;
            console.log('HARP placement mode activated');
            AppState.map.on('click', mapManager.handleHarpPlacement);
            Utils.handleMessage(I18n.t('messages.place_harp_click'));

            //Zum Karten-Tab wechseln
            document.querySelector('.tab-button[data-panel="map"]')?.click();
        });
    }

    const clearHarpButton = document.getElementById('clearHarpButton');
    if (clearHarpButton) {
        clearHarpButton.addEventListener('click', mapManager.clearHarpMarker); // Use imported function
    }

    const menu = document.querySelector('.hamburger-menu');
    if (menu) {
        menu.addEventListener('click', (e) => {
            console.log('Menu click:', e.target, 'class:', e.target.className, 'id:', e.target.id);
        });
    }
}
function setupRadioEvents() {
    setupRadioGroup('refLevel', () => { });

    setupRadioGroup('heightUnit', () => { });

    setupRadioGroup('temperatureUnit', () => { }); // Löst nur das Event aus

    setupRadioGroup('windUnit', () => { });

    setupRadioGroup('timeZone', () => { }); // Löst nur das Event aus

    setupRadioGroup('coordFormat', () => { });

    setupRadioGroup('downloadFormat', () => { }); // Löst nur das Event aus

    setupRadioGroup('landingDirection', () => { });
    setupRadioGroup('patternShape', () => { });
    setupRadioGroup('jumpMasterLineTarget', () => {
        document.dispatchEvent(new CustomEvent('ui:jumpMasterLineTargetChanged'));
    });

    //Ensemble stuff
    const scenarioRadios = document.querySelectorAll('input[name="ensembleScenario"]');
    scenarioRadios.forEach(radio => {
        radio.addEventListener('change', async () => {
            if (radio.checked) {
                Settings.state.userSettings.currentEnsembleScenario = radio.value;
                AppState.currentEnsembleScenario = radio.value;
                Settings.save();
                console.log('Ensemble scenario changed to:', radio.value);

                const modelsLoaded = Settings.state.userSettings.selectedEnsembleModels.every(
                    m => AppState.ensembleModelsData && AppState.ensembleModelsData[m]
                );

                // Zuerst prüfen, ob Daten geholt werden müssen
                if (!modelsLoaded && radio.value !== 'all_models') {
                    const success = await fetchEnsembleWeatherData();
                    if (!success) {
                        Utils.handleError(I18n.t('planner.error_fetch_scenario'));
                        return; // Abbrechen bei Fehler
                    }
                }
                const sliderIndex = getSliderValue(); // Den Index aus der UI holen
                processAndVisualizeEnsemble(sliderIndex); // Den Index an die Core-Funktion übergeben
            }
        });
    });

    // Initialisierung des ausgewählten Szenarios beim Laden der Seite
    const initialScenario = Settings.state.userSettings.currentEnsembleScenario || 'all_models';
    const currentScenarioRadio = document.querySelector(`input[name="ensembleScenario"][value="${initialScenario}"]`);
    if (currentScenarioRadio) {
        currentScenarioRadio.checked = true;
        AppState.currentEnsembleScenario = initialScenario; // AppState synchron halten
    }

    // Sicherstellen, dass die ensembleLayerGroup initialisiert ist, wenn die Karte bereit ist
    if (AppState.map && !AppState.ensembleLayerGroup) {
        AppState.ensembleLayerGroup = L.layerGroup().addTo(AppState.map);
    }
}
function setupInputEvents() {
    // Helfer-Funktion, die den Event-Listener für die legHeight erstellt
    const createLegHeightListener = (id, defaultValue) => {
        const input = document.getElementById(id);
        if (!input) return;

        input.addEventListener('blur', () => {
            // Grenzen und Standardwerte sind in Metern definiert, die Felder stehen in der Höheneinheit
            const inUnit = (meters) => metersToStoredHeight(meters);
            let value = parseInt(input.value) || inUnit(defaultValue);

            const finalInput = document.getElementById('legHeightFinal');
            const baseInput = document.getElementById('legHeightBase');
            const downwindInput = document.getElementById('legHeightDownwind');

            let isValid = (!isNaN(value) && value >= inUnit(50) && value <= inUnit(1000) && Utils.validateLegHeights(finalInput, baseInput, downwindInput));

            if (!isValid) {
                // Die Logik zur automatischen Korrektur von früher
                let adjustedValue = inUnit(defaultValue);
                const finalVal = parseInt(finalInput.value) || inUnit(100);
                const baseVal = parseInt(baseInput.value) || inUnit(200);
                const downwindVal = parseInt(downwindInput.value) || inUnit(300);

                if (id === 'legHeightFinal') adjustedValue = Math.min(baseVal - 1, inUnit(100));
                if (id === 'legHeightBase') adjustedValue = Math.max(finalVal + 1, Math.min(downwindVal - 1, inUnit(200)));
                if (id === 'legHeightDownwind') adjustedValue = Math.max(baseVal + 1, inUnit(300));

                input.value = adjustedValue;
                value = adjustedValue; // Wichtig: Den Wert für das Event aktualisieren
                Utils.handleError(I18n.t('messages.leg_order_adjusted', { id: id, adjustedValue: adjustedValue }));
            }

            // Setting speichern und Event auslösen
            Settings.state.userSettings[id] = value;
            Settings.save();
            document.dispatchEvent(new CustomEvent('ui:inputChanged', {
                detail: { name: id, value: value }
            }));
        });
    };

    // Die neuen Listener für die legHeight erstellen
    createLegHeightListener('legHeightFinal', 100);
    createLegHeightListener('legHeightBase', 200);
    createLegHeightListener('legHeightDownwind', 300);

    setupInput('lowerLimit', 'change', 300);
    setupInput('upperLimit', 'change', 300);

    // Zulässiger Bereich für Absprung- und Öffnungshöhe (500–15000 m) in der eingestellten Einheit
    const jumpAltitudeRange = () => ({
        min: metersToStoredHeight(500),
        max: metersToStoredHeight(15000),
        unit: Settings.getValue('heightUnit', 'm')
    });

    setupInput('openingAltitude', 'change', 300, (value) => {
        const range = jumpAltitudeRange();
        if (isNaN(value) || value < range.min || value > range.max) {
            Utils.handleError(I18n.t('messages.opening_alt_range', range));

            // Event auslösen, um die UI zurückzusetzen
            document.dispatchEvent(new CustomEvent('ui:invalidInput', {
                detail: { id: 'openingAltitude', defaultValue: metersToStoredHeight(1200) }
            }));
            return false; // Verhindert weiterhin das Senden des 'ui:inputChanged' Events
        }
        return true;
    });

    setupInput('exitAltitude', 'change', 300, (value) => {
        const range = jumpAltitudeRange();
        if (isNaN(value) || value < range.min || value > range.max) {
            Utils.handleError(I18n.t('messages.exit_alt_range', range));

            document.dispatchEvent(new CustomEvent('ui:invalidInput', {
                detail: { id: 'exitAltitude', defaultValue: metersToStoredHeight(3000) }
            }));
            return false;
        }
        return true;
    });

    setupInput('safetyHeight', 'change', 300);

    setupInput('canopySpeed', 'change', 300);
    setupInput('descentRate', 'change', 300);
    setupInput('interpStep', 'change', 300, null, 'interpStep');

    // Landing Direction Inputs: Display-Wert (ggf. magnetic) → true north für Speicherung
    ['customLandingDirectionLL', 'customLandingDirectionRR'].forEach(id => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener('input', Utils.debounce(() => {
            const displayValue = parseFloat(input.value);
            const trueValue = Number.isFinite(displayValue)
                ? Utils.reverseNorthReference(displayValue, AppState.lastLat, AppState.lastLng)
                : displayValue;
            Settings.state.userSettings[id] = trueValue;
            Settings.save();
            console.log(`${id} display: ${displayValue}, saved as true: ${trueValue}`);
            document.dispatchEvent(new CustomEvent('ui:inputChanged', {
                detail: { name: id, value: trueValue }
            }));
        }, 100));
    });

    setupInput('jumpRunTrackDirection', 'change', 0);
    setupInput('jumpRunTrackOffset', 'change', 0);
    setupInput('jumpRunTrackForwardOffset', 'change', 0);

    setupInput('aircraftSpeedKt', 'change', 300);
    setupInput('numberOfJumpers', 'change', 300);
    setupInput('jumperSeparation', 'change', 300);

    setupInput('cutAwayAltitude', 'change', 300);
    setupInput('terrainClearance', 'change', 300);

    setupInput('historicalDatePicker', 'change', 300);
}
function setupDownloadEvents() {
    const downloadButton = document.getElementById('downloadButton');
    if (downloadButton) {
        downloadButton.addEventListener('click', () => {
            document.dispatchEvent(new CustomEvent('ui:downloadClicked'));
        });
    }
}
function setupClearHistoricalDate() {
    const clearButton = document.getElementById('clearHistoricalDate');
    if (clearButton) {
        clearButton.addEventListener('click', () => {
            document.dispatchEvent(new CustomEvent('ui:clearDateClicked'));
        });
    }
}

function setupDashboardToggleEvents() {
    const jumperBtn = document.getElementById('jumper-view-btn');
    const jumpmasterBtn = document.getElementById('jumpmaster-view-btn');
    const jumperView = document.getElementById('jumper-view');
    const jumpmasterView = document.getElementById('jumpmaster-view-mobile');

    if (!jumperBtn || !jumpmasterBtn || !jumperView || !jumpmasterView) return;

    jumperBtn.addEventListener('click', () => {
        jumperBtn.classList.add('active');
        jumpmasterBtn.classList.remove('active');
        jumperView.classList.remove('hidden');
        jumpmasterView.classList.add('hidden');
    });

    jumpmasterBtn.addEventListener('click', () => {
        jumpmasterBtn.classList.add('active');
        jumperBtn.classList.remove('active');
        jumpmasterView.classList.remove('hidden');
        jumperView.classList.add('hidden');
    });
}
function setupHtmlReportModalEvents() {
    const closeReportBtn = document.getElementById('closeReportBtn');
    const htmlReportModal = document.getElementById('htmlReportModal');

    if (closeReportBtn && htmlReportModal) {
        closeReportBtn.addEventListener('click', () => {
            htmlReportModal.style.display = 'none';
            const iframe = document.getElementById('reportIframe');
            if (iframe) {
                // Iframe leeren, um Ressourcen freizugeben und ggf. Töne zu stoppen
                iframe.src = 'about:blank';
            }
        });
    }
}
function setupAlertEventListeners() {
    setupCheckbox('alertWindEnabled', 'alerts.wind.enabled', (checkbox) => {
        Settings.state.userSettings.alerts.wind.enabled = checkbox.checked;
        Settings.save();
        console.log('[EventManager] Alert setting changed:', 'alertWindEnabled', checkbox.checked, '- Dispatching ui:recalculateAlerts');
        document.dispatchEvent(new CustomEvent('ui:recalculateAlerts'));
    });

    setupCheckbox('alertGustEnabled', 'alerts.gust.enabled', (checkbox) => {
        Settings.state.userSettings.alerts.gust.enabled = checkbox.checked;
        Settings.save();
        document.dispatchEvent(new CustomEvent('ui:recalculateAlerts'));
    });

    setupCheckbox('alertThunderstormEnabled', 'alerts.thunderstorm.enabled', (checkbox) => {
        Settings.state.userSettings.alerts.thunderstorm.enabled = checkbox.checked;
        Settings.save();
        document.dispatchEvent(new CustomEvent('ui:recalculateAlerts'));
    });

    setupCheckbox('alertCloudsEnabled', 'alerts.clouds.enabled', (checkbox) => {
        Settings.state.userSettings.alerts.clouds.enabled = checkbox.checked;
        Settings.save();
        console.log('[EventManager] Alert setting changed:', 'alertCloudCover', cloudCoverSelect.value, '- Dispatching ui:recalculateAlerts');
        document.dispatchEvent(new CustomEvent('ui:recalculateAlerts'));
    });

    const cloudCoverSelect = document.getElementById('alertCloudCover');
    if (cloudCoverSelect) {
        cloudCoverSelect.addEventListener('change', () => {
            Settings.state.userSettings.alerts.clouds.cover = cloudCoverSelect.value;
            Settings.save();
            document.dispatchEvent(new CustomEvent('ui:recalculateAlerts'));
        });
    }

    const setupAlertInput = (id, settingPath) => {
        const input = document.getElementById(id);
        if (input) {
            input.addEventListener('change', Utils.debounce(() => {
                const value = parseFloat(input.value);
                if (!isNaN(value)) {
                    // Setzt den Wert am korrekten, verschachtelten Pfad
                    const keys = settingPath.split('.');
                    let current = Settings.state.userSettings;
                    for (let i = 0; i < keys.length - 1; i++) {
                        current = current[keys[i]];
                    }
                    current[keys[keys.length - 1]] = value;

                    Settings.save();
                    console.log('[EventManager] Alert setting changed:', id, value, '- Dispatching ui:recalculateAlerts');
                    document.dispatchEvent(new CustomEvent('ui:recalculateAlerts'));
                }
            }, 300));
        }
    };

    setupAlertInput('alertWindThreshold', 'alerts.wind.threshold');
    setupAlertInput('alertGustThreshold', 'alerts.gust.threshold');
    setupAlertInput('alertCloudBase', 'alerts.clouds.base');
}

/**
 * Richtet den Klick-Event-Listener für das Wetter-Alarm-Icon auf der Karte ein.
 * @private
 */
async function setupAlertIconEvents() {
    const alertIcon = document.getElementById('map-alert-icon');
    if (alertIcon) {
        alertIcon.addEventListener('click', async () => {
            const { highWinds, highGusts, thunderstorms, cloudAlerts } = weatherManager.checkWeatherAlerts(AppState.weatherData);

            const popupContainer = document.getElementById('info-popup-container');
            const popupTitle = document.getElementById('info-popup-title');
            const popupList = document.getElementById('info-popup-list');
            const popupClose = document.getElementById('info-popup-close');

            if (!popupContainer || !popupTitle || !popupList || !popupClose) return;

            // 1. Titel übersetzen
            popupTitle.textContent = I18n.t('alerts.title');
            popupList.innerHTML = '';

            const createListItem = (text) => {
                const li = document.createElement('li');
                li.textContent = text;
                return li;
            };

            const timeZoneSetting = Settings.getValue('timeZone', 'Z');

            // 2. Starkwind-Warnung übersetzen
            if (highWinds.length > 0) {
                const windThreshold = Settings.state.userSettings.alerts.wind.threshold;
                const firstTime = await Utils.getDisplayTime(AppState.weatherData.time[highWinds[0]], AppState.lastLat, AppState.lastLng, timeZoneSetting);

                const msg = I18n.t('alerts.high_winds', { threshold: windThreshold, time: firstTime });
                popupList.appendChild(createListItem(msg));
            }

            // 3. Böen-Warnung übersetzen
            if (highGusts.length > 0) {
                const gustThreshold = Settings.state.userSettings.alerts.gust.threshold;
                const firstTime = await Utils.getDisplayTime(AppState.weatherData.time[highGusts[0]], AppState.lastLat, AppState.lastLng, timeZoneSetting);

                const msg = I18n.t('alerts.high_gusts', { threshold: gustThreshold, time: firstTime });
                popupList.appendChild(createListItem(msg));
            }

            // 4. Gewitter-Warnung übersetzen
            if (thunderstorms.length > 0) {
                const firstTime = await Utils.getDisplayTime(AppState.weatherData.time[thunderstorms[0]], AppState.lastLat, AppState.lastLng, timeZoneSetting);

                const msg = I18n.t('alerts.thunderstorms', { time: firstTime });
                popupList.appendChild(createListItem(msg));
            }

            // 5. Wolken-Warnung übersetzen
            if (cloudAlerts.length > 0) {
                const cloudConfig = Settings.state.userSettings.alerts.clouds;
                const firstTime = await Utils.getDisplayTime(AppState.weatherData.time[cloudAlerts[0]], AppState.lastLat, AppState.lastLng, timeZoneSetting);

                const msg = I18n.t('alerts.cloud_base', { base: cloudConfig.base, cover: cloudConfig.cover, time: firstTime });
                popupList.appendChild(createListItem(msg));
            }

            popupContainer.classList.remove('hidden');

            popupClose.onclick = () => {
                popupContainer.classList.add('hidden');
            };
        });
    }
}

// --- Cache Management ---
function setupCacheManagement() {
    const targetContainer = document.getElementById('app-management-settings');

    if (!targetContainer) {
        console.error('Ziel-Container für App-Management-Buttons nicht gefunden.');
        return;
    }

    const buttonWrapper = document.createElement('div');
    buttonWrapper.id = 'settings-cache-buttons';
    buttonWrapper.className = 'settings-grid';

    // --- Reset Settings Button ---
    const resetButton = document.createElement('button');
    resetButton.id = 'resetButton';
    resetButton.setAttribute('data-i18n', 'settings.reset_settings');
    resetButton.textContent = I18n.t('settings.reset_settings');
    resetButton.title = I18n.t('settings.reset_settings_title');
    resetButton.className = 'btn btn-danger';

    resetButton.addEventListener('click', () => {
        if (confirm(I18n.t('settings.reset_confirm'))) {
            localStorage.removeItem('unlockedFeatures');
            localStorage.removeItem('upperWindsSettings');
            window.location.reload();
        }
    });

    buttonWrapper.appendChild(document.createElement('label'));
    buttonWrapper.appendChild(resetButton);

    // --- Clear Tile Cache Button ---
    const clearCacheButton = document.createElement('button');
    clearCacheButton.id = 'clearCacheButton';
    clearCacheButton.setAttribute('data-i18n', 'settings.clear_cache');
    clearCacheButton.textContent = I18n.t('settings.clear_cache');
    clearCacheButton.title = I18n.t('settings.clear_cache_title');
    clearCacheButton.className = 'btn btn-danger';

    clearCacheButton.addEventListener('click', async () => {
        try {
            const size = await TileCache.getCacheSize();
            await TileCache.clearCache();
            Utils.handleMessage(I18n.t('map.cache.cleared_success', { size: size.toFixed(2) }));
        } catch (error) {
            Utils.handleError(I18n.t('map.cache.cleared_error', { error: error.message }));
        }
    });

    buttonWrapper.appendChild(document.createElement('label'));
    buttonWrapper.appendChild(clearCacheButton);

    targetContainer.appendChild(buttonWrapper);

    // Kleiner Bonus: Tooltips (titles) beim Sprachwechsel sofort mit übersetzen!
    document.addEventListener('i18n:loaded', () => {
        resetButton.title = I18n.t('settings.reset_settings_title');
        clearCacheButton.title = I18n.t('settings.clear_cache_title');
    });
}

function setupMapSettings() {
    const lockNorthUpCheckbox = document.getElementById('lockNorthUpCheckbox');
    if (lockNorthUpCheckbox) {
        lockNorthUpCheckbox.checked = Settings.getValue('lockNorthUp') === true;
        lockNorthUpCheckbox.addEventListener('change', () => {
            Settings.state.userSettings.lockNorthUp = lockNorthUpCheckbox.checked;
            Settings.save();
            mapManager.applyNorthLock(lockNorthUpCheckbox.checked);
        });
    }

    const liveAutoFollowCheckbox = document.getElementById('liveAutoFollowCheckbox');
    if (liveAutoFollowCheckbox) {
        liveAutoFollowCheckbox.checked = Settings.getValue('liveAutoFollow') !== false;
        liveAutoFollowCheckbox.addEventListener('change', () => {
            Settings.state.userSettings.liveAutoFollow = liveAutoFollowCheckbox.checked;
            Settings.save();
        });
    }
}

function setupCacheSettings() {
    const cacheRadiusInput = document.getElementById('cacheRadiusSelect');
    if (cacheRadiusInput) {
        // Setzt den Startwert aus den gespeicherten Einstellungen
        cacheRadiusInput.value = Settings.state.userSettings.cacheRadiusKm || 10;

        // Event-Listener für das Eingabefeld mit Validierung
        cacheRadiusInput.addEventListener('change', () => { // 'change' wird nach Verlassen des Feldes ausgelöst
            if (!Settings.state || !Settings.state.userSettings) {
                console.error('Settings not properly initialized');
                return;
            }

            let value = parseInt(cacheRadiusInput.value, 10);

            // Validierungslogik
            if (isNaN(value) || value < 1) {
                value = 1; // Auf Minimum setzen, wenn zu klein oder ungültig
                Utils.handleMessage(I18n.t('map.cache.radius_min_warning'));
            } else if (value > 50) {
                value = 50; // Auf Maximum setzen, wenn zu groß
                Utils.handleMessage(I18n.t('map.cache.radius_max_warning'));
            }

            // Korrigierten Wert im UI und in den Settings speichern
            cacheRadiusInput.value = value;
            Settings.state.userSettings.cacheRadiusKm = value;
            Settings.save();
            console.log('Updated cacheRadiusKm:', Settings.state.userSettings.cacheRadiusKm);
        });

        console.log('cacheRadiusSelect listener attached, initial value:', cacheRadiusInput.value);
    } else {
        console.warn('cacheRadiusSelect not found in DOM');
    }

    const zoomMinInput = document.getElementById('cacheZoomMin');
    const zoomMaxInput = document.getElementById('cacheZoomMax');

    if (zoomMinInput && zoomMaxInput) {
        const updateZoomLevels = () => {
            // Speichere die ursprünglichen Werte vor der Validierung
            const originalMinValue = zoomMinInput.value;
            const originalMaxValue = zoomMaxInput.value;

            let minZoom = parseInt(originalMinValue, 10);
            let maxZoom = parseInt(originalMaxValue, 10);

            // Validierungsschritt 1: Werte auf den Bereich 6-15 begrenzen
            if (isNaN(minZoom) || minZoom < 6) minZoom = 6;
            if (minZoom > 15) minZoom = 15;
            if (isNaN(maxZoom) || maxZoom > 15) maxZoom = 15;
            if (maxZoom < 6) maxZoom = 6;

            // Validierungsschritt 2: Sicherstellen, dass min <= max
            if (minZoom > maxZoom) {
                maxZoom = minZoom;
            }

            // Aktualisiere die Input-Felder mit den korrigierten Werten
            zoomMinInput.value = minZoom;
            zoomMaxInput.value = maxZoom;

            // Prüfe, ob eine Änderung stattgefunden hat, und sende die Nachricht
            if (String(minZoom) !== originalMinValue || String(maxZoom) !== originalMaxValue) {
                Utils.handleMessage(I18n.t('map.cache.zoom_autoadjust'));
            }

            // Erstelle das Array und speichere die Einstellung
            const zoomLevels = Array.from({ length: maxZoom - minZoom + 1 }, (_, i) => minZoom + i);
            Settings.state.userSettings.cacheZoomLevels = zoomLevels;
            Settings.save();
            console.log('Updated cacheZoomLevels:', Settings.state.userSettings.cacheZoomLevels);
        };

        const savedLevels = Settings.state.userSettings.cacheZoomLevels || [11, 12, 13, 14];
        zoomMinInput.value = Math.min(...savedLevels);
        zoomMaxInput.value = Math.max(...savedLevels);

        zoomMinInput.addEventListener('change', updateZoomLevels);
        zoomMaxInput.addEventListener('change', updateZoomLevels);

    } else {
        console.warn('Zoom level input fields not found in DOM');
    }

    const recacheNowButton = document.getElementById('recacheNowButton');
    if (recacheNowButton) {
        recacheNowButton.addEventListener('click', () => {
            cacheTilesForDIP({
                map: AppState.map,
                lastLat: AppState.lastLat,
                lastLng: AppState.lastLng,
                baseMaps: AppState.baseMaps,
                onProgress: displayProgress,
                onComplete: (message) => {
                    hideProgress();
                    if (message) displayMessage(message);
                },
                onCancel: () => {
                    hideProgress();
                    displayMessage(I18n.t('map.cache.status_cancelled_all'));
                }
            });
        });
        console.log('recacheNowButton listener attached');
    } else {
        console.warn('recacheNowButton not found in DOM');
    }
}
/** Beschriftet den Theme-Button; der Schlüssel wird mitgeführt, damit ein Sprachwechsel den passenden Text setzt. */
function setThemeButtonText(button, isDark) {
    button.setAttribute('data-i18n', isDark ? 'settings.light_mode' : 'settings.dark_mode');
    button.textContent = I18n.t(button.getAttribute('data-i18n'));
}
function setupThemeToggle() {
    const toggleButton = document.getElementById('theme-toggle');
    const body = document.body;

    // Gespeichertes Theme beim Laden anwenden
    const currentTheme = localStorage.getItem('theme');
    if (currentTheme) {
        body.setAttribute('data-theme', currentTheme);
        if (toggleButton) {
            setThemeButtonText(toggleButton, currentTheme === 'dark');
        }
    }

    if (toggleButton) {
        toggleButton.addEventListener('click', () => {
            const isDarkMode = body.getAttribute('data-theme') === 'dark';
            let newTheme, newBaseMapName;

            // Logik zum Umschalten des Themes und der Basiskarte
            if (isDarkMode) {
                // Von Dark zu Light wechseln
                body.removeAttribute('data-theme');
                localStorage.removeItem('theme');
                setThemeButtonText(toggleButton, false);
                newTheme = 'light';
                newBaseMapName = 'Esri Street'; // Dein Standard für den Light Mode
            } else {
                // Von Light zu Dark wechseln
                body.setAttribute('data-theme', 'dark');
                localStorage.setItem('theme', 'dark');
                setThemeButtonText(toggleButton, true);
                newTheme = 'dark';
                newBaseMapName = 'Esri Dark Gray'; // Deine dunkle Karte
            }

            // Basiskarte wechseln
            if (AppState.map && AppState.baseMaps[newBaseMapName]) {
                // Alle aktiven Basiskarten entfernen
                for (const layerName in AppState.baseMaps) {
                    if (AppState.map.hasLayer(AppState.baseMaps[layerName])) {
                        AppState.map.removeLayer(AppState.baseMaps[layerName]);
                    }
                }
                // Neue Basiskarte hinzufügen
                AppState.map.addLayer(AppState.baseMaps[newBaseMapName]);
                // Einstellung speichern
                Settings.state.userSettings.baseMaps = newBaseMapName;
                Settings.save();
                console.log(`Theme switched to ${newTheme}, basemap set to ${newBaseMapName}.`);
            }
            if (AppState.map && AppState.baseMaps[newBaseMapName]) { //
                // 1. Alle aktuell aktiven Basiskarten von der Karte entfernen
                for (const layerName in AppState.baseMaps) { //
                    if (AppState.map.hasLayer(AppState.baseMaps[layerName])) { //
                        AppState.map.removeLayer(AppState.baseMaps[layerName]); //
                    }
                }

                // 2. Die neue, passende Basiskarte hinzufügen
                AppState.map.addLayer(AppState.baseMaps[newBaseMapName]); //

                // 3. Die Einstellung speichern, damit sie beim Neuladen erhalten bleibt
                Settings.state.userSettings.baseMaps = newBaseMapName; //
                Settings.save(); //

                console.log(`Theme switched to ${newTheme}, basemap set to ${newBaseMapName}.`);
            }
            if (AppState.weatherData) { // Nur neu zeichnen, wenn Wetterdaten vorhanden sind
                const sliderIndex = getSliderValue(); // Aktuellen Slider-Wert holen
                // Rufe die Funktion auf (kann direkt aufgerufen werden, da sie bereits importiert ist)
                generateMeteogram(sliderIndex); //
                console.log(`[Theme Toggle] Regenerated meteograms for ${newTheme} theme.`);
            }
        });
    }
}

function setupKofiButton() {
    // Remove target="_blank" from all Ko-fi links so Capacitor can intercept them.
    // Capacitor intercepts external URLs automatically:
    // - iOS: WKNavigationDelegate calls UIApplication.shared.open() → Safari
    // - Android: shouldOverrideUrlLoading calls Intent.ACTION_VIEW → System browser
    // This avoids SFSafariViewController which blocks PayPal's popup flow.
    document.querySelectorAll('.btn-kofi, .kofi-banner-btn').forEach(link => {
        link.removeAttribute('target');
    });
}

// --- Live Tracking & Dashboard ---

function setupTrackRecordingEvents() {
    const manualRecordButton = document.getElementById('manual-recording-button');
    if (manualRecordButton) {
        manualRecordButton.addEventListener('click', () => {
            liveTrackingManager.toggleManualRecording();
        });
    }

    const armButton = document.getElementById('arm-recording-button');
    if (armButton) {
        armButton.addEventListener('click', () => {
            if (AppState.isArmed) {
                SensorManager.disarm();
            } else {
                SensorManager.arm();
            }
        });
    }
}
function setupHarpCoordInputEvents() {
    const harpCoordInput = document.getElementById('harpCoordInput');
    const placeHarpCoordButton = document.getElementById('placeHarpCoordButton');
    const harpRadio = document.querySelector('input[name="jumpMasterLineTarget"][value="HARP"]');

    if (!harpCoordInput || !placeHarpCoordButton || !harpRadio) {
        console.warn('HARP coordinate input elements not found. Skipping setup.');
        return;
    }

    placeHarpCoordButton.addEventListener('click', async () => {
        const inputValue = harpCoordInput.value.trim();
        if (!inputValue) {
            Utils.handleError(I18n.t('messages.enter_coords'));
            return;
        }
        const parsedCoords = LocationManager.parseQueryAsCoordinates(inputValue);

        if (parsedCoords) {
            if (AppState.harpMarker) {
                AppState.map.removeLayer(AppState.harpMarker);
            }
            AppState.harpMarker = mapManager.createHarpMarker(parsedCoords.lat, parsedCoords.lng).addTo(AppState.map);
            AppState.map.panTo([parsedCoords.lat, parsedCoords.lng]);
            Settings.state.userSettings.harpLat = parsedCoords.lat;
            Settings.state.userSettings.harpLng = parsedCoords.lng;

            Settings.state.userSettings.jumpRunTrackOffset = 0;
            Settings.state.userSettings.jumpRunTrackForwardOffset = 0;
            updateOffsetNmHints();
            console.log('HARP placed via coords. JRT offsets reset to 0.');

            Settings.save();
            Utils.handleMessage(I18n.t('planner.harp_placed'));
            harpRadio.disabled = false;
            harpRadio.checked = true;
            document.dispatchEvent(new CustomEvent('ui:jumpMasterLineTargetChanged'));
            document.dispatchEvent(new CustomEvent('ui:recalculateJump'));
            document.dispatchEvent(new CustomEvent('harp:updated'));

            //Zum Karten-Tab wechseln
            document.querySelector('.tab-button[data-panel="map"]')?.click();
        } else {
            Utils.handleError(I18n.t('messages.invalid_coords_format'));
        }
    });
}
function setupJmlTargetToggleEvents() {
    const dipBtn = document.getElementById('jml-target-dip-btn');
    const harpBtn = document.getElementById('jml-target-harp-btn');
    const harpRadioPlanner = document.querySelector('input[name="jumpMasterLineTarget"][value="HARP"]');

    if (!dipBtn || !harpBtn) return;

    dipBtn.addEventListener('click', () => {
        Settings.state.userSettings.jumpMasterLineTarget = 'DIP';
        Settings.save();
        document.dispatchEvent(new CustomEvent('ui:jumpMasterLineTargetChanged'));
    });

    harpBtn.addEventListener('click', () => {
        if (harpRadioPlanner && harpRadioPlanner.disabled) {
            console.warn("HARP marker is not placed yet.");
            Utils.handleMessage(I18n.t('planner.place_harp'));
            return;
        }
        Settings.state.userSettings.jumpMasterLineTarget = 'HARP';
        Settings.save();
        document.dispatchEvent(new CustomEvent('ui:jumpMasterLineTargetChanged'));
    });
}
function setupAdsbEvents() {
    const findShipButton = document.getElementById('findJumpShipBtn');
    if (findShipButton) {
        findShipButton.addEventListener('click', () => {
            // Löst die Logik im adsbManager aus
            AdsbManager.findAndSelectJumpShip();
        });
    }

    // Event-Listener für die Anzeige des Auswahl-Modals
    document.addEventListener('adsb:showSelection', (e) => {
        const { aircraftList } = e.detail;
        const modal = document.getElementById('adsbSelectionModal');
        const list = document.getElementById('aircraftList');
        const cancelBtn = document.getElementById('adsbCancel');

        if (!modal || !list || !cancelBtn) return;

        list.innerHTML = '';
        aircraftList.sort((a, b) => b.altitude - a.altitude);

        aircraftList.forEach(ac => {
            const li = document.createElement('li');
            li.textContent = `${ac.callsign} / ${ac.altitude} ft`;
            li.onclick = () => {
                modal.style.display = 'none';
                // Startet das Tracking über den adsbManager
                AdsbManager.startAircraftTracking(ac);
            };
            list.appendChild(li);
        });

        cancelBtn.onclick = () => {
            modal.style.display = 'none';
        };

        modal.style.display = 'flex';
    });

    // Event-Listener für das Erstellen/Aktualisieren des Flugzeug-Markers
    document.addEventListener('adsb:aircraftSelected', (e) => {
        const { aircraft, attribution } = e.detail;
        if (AppState.aircraftMarker) AppState.map.removeLayer(AppState.aircraftMarker);
        mapManager.clearAircraftTrack();
        const marker = mapManager.createAircraftMarker(aircraft.lat, aircraft.lon, aircraft.track);
        marker.bindTooltip("", { permanent: true, direction: 'top', offset: [0, -15], className: 'adsb-tooltip' });

        if (AppState.map && AppState.map.attributionControl) {
            AppState.map.attributionControl.addAttribution(attribution);
        }

        // Tooltip sofort aktualisieren
        document.dispatchEvent(new CustomEvent('adsb:aircraftUpdated', { detail: { aircraft } }));
    });

    document.addEventListener('adsb:aircraftUpdated', (e) => {
        const { aircraft } = e.detail;
        if (AppState.aircraftMarker && aircraft.lat && aircraft.lon) {
            AppState.aircraftMarker.setLatLng([aircraft.lat, aircraft.lon]);
            if (aircraft.track) {
                // setRotationAngle() takes degrees directly (unlike web's setRotation() which takes radians)
                AppState.aircraftMarker.setRotationAngle(aircraft.track);
            }
            updateAircraftTooltip(aircraft);
            mapManager.drawAircraftTrack(AppState.adsbTrackPoints);
        }
    });

    // Event-Listener zum Beenden des Trackings
    document.addEventListener('adsb:trackingStopped', (e) => {
        const { attribution } = e.detail;
        if (AppState.aircraftMarker) {
            AppState.map.removeLayer(AppState.aircraftMarker);
            AppState.aircraftMarker = null;
        }
        mapManager.clearAircraftTrack();
        if (AppState.map && AppState.map.attributionControl) {
            AppState.map.attributionControl.removeAttribution(attribution);
        }
    });

    // Hilfsfunktion zum Aktualisieren des Tooltips (kann hier platziert werden)
    function updateAircraftTooltip(aircraftData) {
        if (!AppState.aircraftMarker) return;
        const heightUnit = Settings.getValue('heightUnit', 'm');
        const speedUnit = Settings.getValue('windUnit', 'kt');
        const altitudeFt = aircraftData.altitude;
        const altitudeText = heightUnit === 'm'
            ? `${Math.round(altitudeFt * 0.3048)} m`
            : `${altitudeFt} ft`;
        const speedKt = aircraftData.velocity;
        const speed = Utils.convertWind(speedKt, speedUnit, 'kt');
        const hasNumericSpeed = Number.isFinite(speed);
        const speedText = hasNumericSpeed
            ? `${speedUnit === 'bft' ? Math.round(speed) : speed.toFixed(0)} ${speedUnit}`
            : 'N/A';

        // "Level" übersetzen
        let verticalRateText = I18n.t('adsb.level');
        if (aircraftData.vertical_rate) {
            const rateFPM = aircraftData.vertical_rate;
            if (rateFPM > 100) verticalRateText = `+${rateFPM} ft/min`;
            else if (rateFPM < -100) verticalRateText = `${rateFPM} ft/min`;
        }

        // 2. Den HTML-Tooltip mit übersetzten Labels zusammenbauen
        const tooltipContent = `
            <strong>${aircraftData.callsign || 'N/A'}</strong><br>
            ${I18n.t('adsb.altitude')}: ${altitudeText}<br>
            ${I18n.t('adsb.speed')}: ${speedText}<br>
            ${I18n.t('adsb.vs')}: ${verticalRateText}
        `;
        AppState.aircraftMarker.setTooltipContent(tooltipContent);
    }
}

// --- Ensemble-spezifische UI-Updates ---

export function updateEnsembleModelUI(availableModels) {
    const submenu = document.getElementById('ensembleModelsSubmenu');
    if (!submenu) return;
    submenu.innerHTML = '';
    availableModels.filter(m => m !== CUSTOM_PROFILE_MODEL_ID).forEach(model => {
        const li = document.createElement('li');
        const label = document.createElement('label');
        label.className = 'radio-label';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.name = 'ensembleModel';
        checkbox.value = model;
        checkbox.checked = Settings.state.userSettings.selectedEnsembleModels.includes(model);

        // Den Event-Listener zu async machen
        checkbox.addEventListener('change', async () => {
            const selected = Array.from(submenu.querySelectorAll('input:checked')).map(cb => cb.value);
            Settings.state.userSettings.selectedEnsembleModels = selected;
            Settings.save();

            // 1. Daten abrufen und auf Erfolg warten
            const success = await fetchEnsembleWeatherData();

            // 2. Nur wenn die Daten erfolgreich geladen wurden, die Visualisierung anstoßen
            if (success) {
                const sliderIndex = getSliderValue(); // Den UI-Zustand hier abrufen
                processAndVisualizeEnsemble(sliderIndex); // Und an die Core-Funktion übergeben
            }
        });

        label.append(checkbox, ` ${model.replace(/_/g, ' ').toUpperCase()}`);
        li.appendChild(label);
        submenu.appendChild(li);
    });
}

// --- Search Options ---

function setupPoiSearchButton() {
    const poiButton = document.getElementById('findPoisInViewBtn');
    if (!poiButton) {
        console.warn('POI search button not found.');
        return;
    }

    poiButton.addEventListener('click', async () => {
        if (!AppState.map) {
            Utils.handleError(I18n.t('tracks.error_map_init'));
            return;
        }

        const currentZoom = AppState.map.getZoom();
        const minZoomForPoiSearch = 10;

        if (currentZoom < minZoomForPoiSearch) {
            displayWarning(I18n.t('location.warning_zoom_poi', { zoom: minZoomForPoiSearch }));
            return;
        }

        try {
            toggleLoading(true, 'Searching for Dropzones...');

            const bounds = AppState.map.getBounds();
            const sw = bounds.getSouthWest();
            const ne = bounds.getNorthEast();

            const poiResults = await LocationManager.findParachutingPOIs(
                sw.lat, sw.lng, ne.lat, ne.lng
            );

            mapManager.updatePoiMarkers(poiResults);

            const coordinatesModule = await import('./coordinates.js');
            if (coordinatesModule && typeof coordinatesModule.renderResultsList === 'function') {
                coordinatesModule.renderResultsList(poiResults);
            }
        } catch (error) {
            console.error("Error during POI search:", error);
            Utils.handleError(I18n.t('messages.poi_search_error'));
        } finally {
            toggleLoading(false);
        }
    });
}

// =================================================================
// 4. Haupt-Initialisierungsfunktion
// =================================================================

/**
 * Initialisiert alle Event-Listener für die Web-Anwendung.
 * Diese Funktion sollte nur einmal aufgerufen werden, wenn das DOM geladen ist.
 */
export function initializeEventListeners() {
    if (listenersInitialized) {
        return; // Bricht die Funktion sofort ab, wenn sie schon einmal lief
    }
    console.log("Initializing all UI event listeners...");

    // Logische Reihenfolge der Aufrufe
    // 1. Grund-Layout
    setupTabBarEvents();
    setupMenuEvents();
    setupAccordionEvents();
    setupInfoIcons();

    // 2. Globale Controls
    setupSliderEvents();
    setupModelSelectEvents();
    setupModelInfoButtonEvents();
    setupCoordinateEvents();
    setupPopupFormatToggle();

    // 3. Einstellungen & Features
    setupSettingsPanels();
    setupCheckboxEvents();
    setupRadioEvents();
    setupInputEvents();
    setupDownloadEvents();
    setupClearHistoricalDate();
    setupHtmlReportModalEvents();
    setupAlertIconEvents();
    setupAlertEventListeners();

    // 4. Spezifische Planner-Funktionen
    setupJumpRunTrackEvents();
    setupSafetyHeightValidation();
    setupCutawayRadioButtons();
    setupTerrainAnalysisEvents();
    setupResetCutAwayMarkerButton();
    setupDeselectAllEnsembleButton();

    // 5. Datei- & Track-Management
    setupTrackEvents();
    setupCustomProfileEvents();
    setupGpxExportEvent();

    // 6. App-Management & Cache
    setupDashboardToggleEvents();
    setupJmlTargetToggleEvents();
    setupCacheManagement();
    setupMapSettings();
    setupCacheSettings();
    setupThemeToggle();
    setupKofiButton();

    // 7. Live-Funktionen
    setupTrackRecordingEvents();
    setupHarpCoordInputEvents();
    setupAdsbEvents();

    // 8. Search
    setupPoiSearchButton();

    // 9. Event Listener für Karten-Interaktionen
    setupMapEventListeners();

    document.addEventListener('loading:start', (e) => toggleLoading(true, e.detail.message));
    document.addEventListener('loading:stop', () => toggleLoading(false));

    listenersInitialized = true;
    console.log("Event listeners initialized successfully (first and only time).");
}