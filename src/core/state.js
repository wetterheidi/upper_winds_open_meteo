/**
 * @file state.js
 * @description Definiert das zentrale, globale Zustandsobjekt `AppState`.
 * Dieses Objekt enthält alle zur Laufzeit veränderlichen Daten, die von
 * verschiedenen Modulen der Anwendung gemeinsam genutzt werden.
 */

export const AppState = {
    // = an =================================================================
    // Kernzustand & App-Verwaltung
    // ===================================================================
    isInitialized: false,           // @type {boolean} - True, wenn die App ihre Initialisierung abgeschlossen hat.
    isMapInitialized: false,        // @type {boolean} - True, wenn speziell die Karte initialisiert wurde. (von mapManager.js)
    isCachingCancelled: false,      // @type {boolean} - Flag, um laufende Caching-Prozesse abzubrechen. (von tileCache.js)
    hasTileErrorSwitched: false,    // @type {boolean} - Verhindert wiederholte "Fallback-Basemap"-Meldungen. (von mapManager.js)

    // ===================================================================
    // Kartenzustand & UI-Interaktion
    // ===================================================================
    map: null,                      // @type {L.Map|null} - Die Leaflet-Karteninstanz.
    baseMaps: {},                   // @type {Object.<string, L.TileLayer>} - Die verfügbaren Basiskarten-Layer.
    coordsControl: null,            // @type {L.Control|null} - Das Leaflet-Control zur Anzeige von Koordinaten.
    lastMouseLatLng: null,          // @type {{lat: number, lng: number}|null} - Die letzte bekannte Position des Mauszeigers auf der Karte.
    isManualPanning: false,         // @type {boolean} - True, wenn der Benutzer die Karte manuell verschiebt.
    isInteractionLocked: false,     // @type {boolean} - True, wenn alle Marker-Interaktionen gesperrt sind.
    labelZoomListener: null,        // @type {function|null} - Der Event-Listener zur Anpassung der Label-Grössen beim Zoomen.

    // ===================================================================
    // Hauptmarker (DIP - Desired Impact Point)
    // ===================================================================
    currentMarker: null,            // @type {L.Marker|null} - Der Hauptmarker (DIP).
    lastLat: null,                  // @type {number|null} - Die letzte bekannte Breite des DIP.
    lastLng: null,                  // @type {number|null} - Die letzte bekannte Länge des DIP.
    lastAltitude: null,             // @type {number|string|null} - Die Geländehöhe am DIP in Metern oder 'N/A'.

    // ===================================================================
    // QFE-Genauigkeit
    // ===================================================================
    terrainRuggednessCache: null,   // @type {{key: string, isRugged: boolean}|null} - Cache der letzten Terrain-Struktur-Prüfung um den DIP.
    qfeTerrainRugged: false,        // @type {boolean} - True, wenn das Gelände um den DIP stark strukturiert ist (QFE ggf. ungenauer).
    qfeCalibrationOffset: null,     // @type {number|null} - Manueller QFE-Korrekturoffset in hPa (nur im Speicher, nicht persistiert).
    qfeCalibrationExpiresAt: null,  // @type {number|null} - Zeitstempel (ms), bis zu dem der Kalibrierungs-Offset gültig ist.

    // ===================================================================
    // Wetter & Zeit
    // ===================================================================
    weatherData: null,              // @type {object|null} - Das 'hourly' Objekt aus der Open-Meteo API-Antwort.
    cloudThresholds: [],            // @type {object[]} - Speichert die berechneten RH-Schwellenwerte für jede Stunde.
    weatherLoadedAt: null,          // @type {number|null} - Zeitpunkt (ms) des letzten erfolgreichen Wetterabrufs.
    lastModelRun: null,             // @type {string|null} - Zeitstempel des letzten Wettermodell-Laufs.
    customPressureLevels: null,     // @type {number[]|null} - Überschreibt STANDARD_PRESSURE_LEVELS wenn Progtemp- oder Modelllevel-Daten geladen sind.
    lastDataServer: null,           // @type {{host: string, fallback: boolean}|null} - Server, der die zuletzt geladenen Profildaten tatsächlich geliefert hat.
    lastOrography: null,            // @type {{modelM: number|null, demM: number|null}|null} - Modell- vs. DEM90-Geländehöhe bei Modelllevel-Daten.
    lastDataSource: null,           // @type {'model-level'|'sounding'|'pressure-level'|'custom-profile'|null} - Herkunft der zuletzt geladenen vertikalen Profildaten.
    modelFallbackFrom: null,        // @type {string|null} - Gewünschtes Modell, für das wegen Ausfall von api.open-meteo.com ersatzweise ICON vom eigenen Server geladen wurde.
    customProfile: null,            // @type {object|null} - Importiertes "Eigenes Profil" (s. customProfileManager.js); nur bis zum Neuladen der Seite.
    lastProfileGround: null,        // @type {{profileM: number, demM: number|null}|null} - Bodenhöhe des Eigenen Profils vs. Geländehöhe am DIP.
    landingWindDir: null,           // @type {number|null} - Windrichtung in 10m Höhe für das Landemuster.
    autoupdateInterval: null,       // @type {number|null} - Die ID des Intervall-Timers für das Auto-Update.

    // ===================================================================
    // Sprungplanung & Visualisierung
    // ===================================================================
    jumpVisualizationLayerGroup: null, // @type {L.LayerGroup|null} - Gruppe für Exit- & Canopy-Kreise.
    landingPatternLayerGroup: null,    // @type {L.LayerGroup|null} - Gruppe für das Landemuster.
    isLandingDirectionLocked: false,   // @type {boolean} - True, wenn die Landerichtung manuell gesperrt ist.
    lockedLandingDirection: null,      // @type {number|null} - Die gesperrte Landerichtung in Grad.
    jumpRunTrackLayerGroup: null,      // @type {L.LayerGroup|null} - Gruppe für den Jump Run Track.
    lastTrackData: null,               // @type {object|null} - Speichert die letzten JRT-Daten, um Drag&Drop zu ermöglichen.
    isPlacingHarp: false,              // @type {boolean} - True, wenn der Benutzer gerade einen HARP platziert.
    harpMarker: null,                  // @type {L.Marker|null} - Der HARP-Marker.
    importedJumpRun: null,             // @type {{harpLat: number, harpLng: number, direction: number, trackLength: number}|null} - Aus einer Planungsdatei (HEIDIS) übernommener JRT; gilt nur, solange HARP und Richtung unverändert sind.
    pinnedJumps: [],                   // @type {object[]} - Array von bis zu 4 gepinnten Sprung-Snapshots.
    activePinId: null,                 // @type {number|null} - ID des aktiven Pins (1-4) oder null.
    pinLayerGroup: null,               // @type {L.LayerGroup|null} - Gruppe für Pin-Marker auf der Karte.
    lastVisualizationData: null,       // @type {object|null} - Letzte berechnete Visualisierungsdaten (für Pinning).
    cutAwayMarker: null,               // @type {L.Marker|null} - Der Marker für den Abtrennpunkt.
    cutAwayLat: null,                  // @type {number|null} - Breite des Abtrennpunkts.
    cutAwayLng: null,                  // @type {number|null} - Länge des Abtrennpunkts.
    cutAwayCircle: null,               // @type {L.Circle|null} - Der Unsicherheitskreis für den Cut-Away.
    // ===================================================================
    // Live Tracking & Aufzeichnung
    // ===================================================================
    watchId: null,                     // @type {string|number|null} - Die ID des aktiven Geolocation-Watchers.
    liveMarker: null,                  // @type {L.Marker|null} - Der Marker, der die Live-Position anzeigt.
    livePositionControl: null,         // @type {L.Control|null} - Das Control zur Anzeige der Live-Positionsdaten.
    headingUpControl: null,            // @type {L.Control|null} - Das Toggle-Control für den "Heading Up"-Modus.
    followControl: null,               // @type {L.Control|null} - Das Re-Center-Control für den Auto-Follow-Modus.
    accuracyCircle: null,              // @type {L.Circle|null} - Der Genauigkeitskreis um den Live-Marker.
    jumpMasterLine: null,              // @type {L.Polyline|null} - Die Linie vom Live-Marker zum Ziel (DIP/HARP).
    aircraftMarker: null,              // @type {L.Marker|null} - Der Marker für das Absetzflugzeug.
    aircraftTrackLayer: null,          // @type {L.Polyline|null} - Die Linie für den Flugpfad.
    adsbTrackPoints: [],               // @type {Array[]} - Die gesammelten Koordinaten des Pfades.
    isArmed: false,                    // @type {boolean} - True, wenn die automatische Sprungerkennung "scharf" ist.
    isAutoRecording: false,            // @type {boolean} - True, wenn ein Sprung automatisch aufgezeichnet wird.
    altitudeCorrectionPerformed: false, // @type {boolean} - True, wenn die Höhenkorrektur-Prüfung durchgeführt wurde.
    isManualRecording: false,          // @type {boolean} - True, wenn ein Sprung manuell aufgezeichnet wird.
    recordedTrackPoints: [],           // @type {object[]} - Die Punkte des aktuell aufgezeichneten Tracks.
    recordedTrackLayer: null,          // @type {L.Polyline|null} - Der Layer für den live aufgezeichneten Track.
    autoRecordingStartTime: null,      // @type {number|null} - Zeitstempel des Starts der Auto-Aufzeichnung.
    altitudeCorrectionOffset: 0,       // @type {number} - Korrekturwert zur Anpassung der Gerätehöhe an die Geländehöhe.

    // --- Zwischenspeicher für Berechnungen ---
    prevTime: null,                    // @type {number|null} - Zeitstempel der letzten Position.
    prevLat: null,                     // @type {number|null} - Letzte Breite für Geschwindigkeitsberechnung.
    prevLng: null,                     // @type {number|null} - Letzte Länge für Geschwindigkeitsberechnung.
    prevAltitude: null,                // @type {number|null} - Letzte Gerätehöhe für Variometerberechnung.
    lastDeviceAltitude: null,          // @type {number|null} - Letzte Gerätehöhe (unbearbeitet).
    lastAltitudeAccuracy: null,        // @type {number|null} - Genauigkeit der Gerätehöhe.
    lastAccuracy: null,                // @type {number|null} - Horizontale Genauigkeit der Position.
    lastSmoothedSpeedMs: 0,            // @type {number} - Geglättete Geschwindigkeit in m/s.
    lastSmoothedRateOfClimbMps: 0,     // @type {number} - Geglättete Sink-/Steigrate in m/s (Variometer).
    lastSmoothedHeading: null,         // @type {number|null} - Geglättetes Heading für "Heading Up"-Modus in Grad.
    lastDirection: 'N/A',              // @type {number|string} - Geglättete Richtung in Grad.
    // ===================================================================
    // Geladene Tracks & POIs (GPX, KML, CSV)
    // ===================================================================
    gpxLayer: null,                    // @type {L.LayerGroup|null} - Der Layer für einen geladenen GPX/KML/CSV-Track.
    gpxPoints: [],                     // @type {object[]} - Die geparsten Punkte aus der geladenen Datei.
    isLoadingGpx: false,               // @type {boolean} - True, während eine Track-Datei verarbeitet wird.
    isTrackLoaded: false,              // @type {boolean} - True, wenn ein Track erfolgreich geladen und angezeigt wird.
    favoritesLayerGroup: null,         // @type {L.LayerGroup|null} - Gruppe für alle Favoriten-Marker.
    poiLayerGroup: null,               // @type {L.LayerGroup|null} - Gruppe für alle POI-Marker (Dropzones etc.).

    // ===================================================================
    // Ensemble-Vorhersagen
    // ===================================================================
    ensembleModelsData: null,          // @type {object|null} - Speichert die Wetterdaten für jedes ausgewählte Ensemble-Modell.
    selectedEnsembleModels: [],        // @type {string[]} - Array der Namen der ausgewählten Ensemble-Modelle.
    currentEnsembleScenario: 'all_models', // @type {string} - Das aktuell ausgewählte Szenario.
    ensembleLayerGroup: null,          // @type {L.LayerGroup|null} - Gruppe für alle Ensemble-Visualisierungen.
    ensembleScenarioCircles: {},       // @type {Object.<string, L.Circle>} - Speichert die Leaflet-Layer für Szenario-Kreise.
    heatmapLayer: null,                // @type {L.HeatLayer|null} - Der Leaflet.heat-Layer für die Heatmap-Darstellung.

    // ===================================================================
    // Geländeanalyse
    // ===================================================================
    terrainAnalysisCache: null,         // @type {{key: string, data: object[]}|null} - Cache der letzten Geländeanalyse.
    terrainMissingPoints: 0,            // @type {number} - Punkte ohne Höhendaten in der letzten Geländeanalyse (> 0: unvollständig).
    terrainAllPoints: null,             // @type {object[]|null} - Alle analysierten Geländepunkte der letzten Analyse.
    terrainRequiredClearance: null,     // @type {number|null} - Erforderliche Bodenfreiheit der letzten Analyse in Metern.

    // ===================================================================
    // Wetterradar (RainViewer)
    // ===================================================================
    radarLayer: null,                  // @type {L.TileLayer|null} - Der aktuelle Radar-Tile-Layer.
    radarTimestamps: [],               // @type {number[]} - Verfügbare Radar-Zeitstempel von RainViewer.
    radarCurrentIndex: -1,             // @type {number} - Index des aktuell angezeigten Radar-Frames.
    radarAnimationTimer: null,         // @type {number|null} - Intervall-ID für die Radar-Animation.
    radarRefreshTimer: null,           // @type {number|null} - Intervall-ID für das automatische Neuladen der Radar-Daten.
    isRadarVisible: false,             // @type {boolean} - True, wenn der Radar-Layer sichtbar ist.
};