import { AppState } from './state.js';
import { Utils } from './utils.js';
import { getCapacitor } from './capacitor-adapter.js';
import { I18n } from './i18n.js';

let adsbInterval = null;
const ADSB_ATTRIBUTION = 'ADS-B data: <a href="https://adsb.lol/" target="_blank" rel="noopener">adsb.lol</a> (ODbL), <a href="https://adsb.fi/" target="_blank" rel="noopener">adsb.fi</a>';
const ADSB_TIMEOUT_MS = 15_000;
const ADSB_SEARCH_RADIUS_NM = 15;
const ADSB_UPDATE_INTERVAL_MS = 10_000;
const ADSB_CONTACT_LOST_MS = 60_000;
// So lange wird ein ausgefallener Dienst übersprungen, damit nicht jede Abfrage erneut auf ihn wartet
const ADSB_RETRY_AFTER_MS = 10 * 60_000;

// Beide Dienste liefern dasselbe Format ({ ac: [...] }). Reihenfolge = Priorität.
const ADSB_SOURCES = [
    { name: 'adsb.lol', base: 'https://api.adsb.lol', area: 'v2' },
    { name: 'adsb.fi', base: 'https://opendata.adsb.fi/api', area: 'v3' },
];

// Weiterleitung zu adsb.fi auf dem eigenen Webserver (scripts/adsb-proxy/). Nur gesetzt, wenn sie
// dort eingerichtet ist; deploy-hetzner.sh prüft das und setzt die Variable beim Bauen.
const ADSB_WEB_PROXY = import.meta.env?.VITE_ADSB_PROXY || '';

const unavailableUntil = new Map();

const areaPath = (lat, lng) => (source) => `${source.area}/lat/${lat}/lon/${lng}/dist/${ADSB_SEARCH_RADIUS_NM}`;
const aircraftPath = (icao24) => () => `v2/hex/${icao24}`;

async function requestNative(url) {
    const { CapacitorHttp } = await getCapacitor();
    const { status, data } = await CapacitorHttp.get({
        url, headers: { Accept: 'application/json' }, connectTimeout: ADSB_TIMEOUT_MS, readTimeout: ADSB_TIMEOUT_MS
    });
    return { status, data: typeof data === 'string' && status === 200 ? JSON.parse(data) : data };
}

async function requestWeb(url) {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(ADSB_TIMEOUT_MS) });
    return { status: response.status, data: response.ok ? await response.json() : null };
}

/**
 * Fragt Flugzeugdaten ab. In der App läuft die Anfrage nativ, weil die Dienste keine CORS-Header
 * senden: zuerst adsb.lol, bei Ausfall oder erreichtem Abfragelimit adsb.fi. Im Browser geht es
 * nur über die eigene Weiterleitung; fremde CORS-Proxys werden aus Datenschutzgründen nicht verwendet.
 * @param {(source: object) => string} path - Liefert den Pfad für den jeweiligen Dienst
 * @returns {Promise<{ac: object[]}>}
 */
async function fetchAdsb(path) {
    const { isNative } = await getCapacitor();
    if (!isNative && !ADSB_WEB_PROXY) throw new Error(I18n.t('adsb.error_web_unavailable'));

    const all = isNative ? ADSB_SOURCES : [{ name: 'adsb.fi', base: ADSB_WEB_PROXY, area: 'v3' }];
    const available = all.filter(source => !(unavailableUntil.get(source.name) > Date.now()));
    let lastError;
    for (const source of available.length ? available : all) {
        try {
            const { status, data } = await (isNative ? requestNative : requestWeb)(`${source.base}/${path(source)}`);
            if (status !== 200) throw new Error(`HTTP ${status}`);
            if (!Array.isArray(data?.ac)) throw new Error('Invalid response');
            unavailableUntil.delete(source.name);
            return data;
        } catch (error) {
            console.warn(`[adsbManager] ${source.name} nicht verfügbar:`, error);
            unavailableUntil.set(source.name, Date.now() + ADSB_RETRY_AFTER_MS);
            lastError = error;
        }
    }
    throw lastError;
}

/**
 * Löst ein benutzerdefiniertes Event im gesamten Dokument aus.
 * @param {string} eventName - Der Name des Events.
 * @param {object} detail - Die mit dem Event zu übergebenden Daten.
 * @private
 */
function dispatchAdsbEvent(eventName, detail = {}) {
    document.dispatchEvent(new CustomEvent(eventName, { detail, bubbles: true }));
}

// Am Boden liefern die Dienste als Höhe das Wort "ground" statt einer Zahl
export const isOnGround = (aircraft) => aircraft.altitude === 'ground';

/**
 * @param {object} aircraft
 * @param {'m'|'ft'} unit
 * @returns {string} Höhe mit Einheit, "am Boden" oder "N/A"
 */
export function formatAircraftAltitude(aircraft, unit) {
    if (isOnGround(aircraft)) return I18n.t('adsb.on_ground');
    if (!Number.isFinite(aircraft.altitude)) return 'N/A';
    return unit === 'm' ? `${Math.round(aircraft.altitude * 0.3048)} m` : `${aircraft.altitude} ft`;
}

/** Sortierung für die Auswahlliste: höchstes Flugzeug zuerst, am Boden zuletzt. */
export function compareByAltitude(a, b) {
    return (isOnGround(a) - isOnGround(b)) || (isOnGround(a) ? 0 : b.altitude - a.altitude);
}

export async function findAndSelectJumpShip() {
    if (adsbInterval) {
        stopAircraftTracking();
        Utils.handleMessage(I18n.t('adsb.tracking_stopped'));
        return;
    }

    if (AppState.lastLat == null || AppState.lastLng == null) {
        Utils.handleError(I18n.t('adsb.error_no_dip'));
        return;
    }

    Utils.handleMessage(I18n.t('adsb.searching', { radius: ADSB_SEARCH_RADIUS_NM }));

    try {
        // Auf ~1 km gerundet: Für den Suchradius reicht das, der genaue DIP bleibt auf dem Gerät
        const lat = AppState.lastLat.toFixed(2);
        const lng = AppState.lastLng.toFixed(2);
        const data = await fetchAdsb(areaPath(lat, lng));

        if (data.ac.length === 0) {
            Utils.handleMessage(I18n.t('adsb.no_aircraft_found', { radius: ADSB_SEARCH_RADIUS_NM }));
            return;
        }

        const aircraftList = data.ac
            .filter(ac => ac.lat && ac.lon && ac.alt_baro)
            .map(ac => ({
                icao24: ac.hex,
                callsign: ac.flight ? ac.flight.trim() : 'N/A',
                altitude: ac.alt_baro,
                lat: ac.lat,
                lon: ac.lon,
                track: ac.track,
                velocity: ac.gs,
                vertical_rate: ac.baro_rate
            }));

        dispatchAdsbEvent('adsb:showSelection', { aircraftList });

    } catch (error) {
        console.error("Fehler bei der ADSB-Abfrage:", error);
        Utils.handleError(I18n.t('adsb.error_fetch_failed', { error: error.message }));
    }
}

/**
 * Startet das periodische Tracking für ein ausgewähltes Flugzeug.
 * @param {object} aircraft - Das ausgewählte Flugzeug-Objekt.
 */
export function startAircraftTracking(aircraft) {
    Utils.handleMessage(I18n.t('adsb.tracking_started', { callsign: aircraft.callsign }));

    const findShipButton = document.getElementById('findJumpShipBtn');
    if (findShipButton) {
        findShipButton.textContent = I18n.t('adsb.btn_stop');
        findShipButton.classList.remove('btn-secondary');
        findShipButton.classList.add('btn-danger');
    }

    AppState.adsbTrackPoints = [[aircraft.lat, aircraft.lon]];

    dispatchAdsbEvent('adsb:aircraftSelected', { aircraft, attribution: ADSB_ATTRIBUTION });

    let interval = null;
    let requestRunning = false;
    let lastPositionTime = Date.now();
    let contactLostReported = false;
    const updateAircraftPosition = async () => {
        // Beim Wechsel des Dienstes kann eine Abfrage länger dauern als das Intervall
        if (requestRunning) return;
        requestRunning = true;
        try {
            const data = await fetchAdsb(aircraftPath(aircraft.icao24));
            if (adsbInterval !== interval) return; // inzwischen gestoppt

            if (data.ac.length > 0) {
                const state = data.ac[0];
                const updatedAircraft = {
                    icao24: state.hex,
                    callsign: state.flight ? state.flight.trim() : 'N/A',
                    lat: state.lat, lon: state.lon, track: state.track,
                    altitude: state.alt_baro, velocity: state.gs, vertical_rate: state.baro_rate
                };

                if (updatedAircraft.lat && updatedAircraft.lon) {
                    // seen_pos = Alter der Position in Sekunden; verlorene Flugzeuge werden noch eine Weile mitgeliefert
                    lastPositionTime = Math.max(lastPositionTime, Date.now() - (state.seen_pos ?? 0) * 1000);
                    AppState.adsbTrackPoints.push([updatedAircraft.lat, updatedAircraft.lon]);
                    dispatchAdsbEvent('adsb:aircraftUpdated', { aircraft: updatedAircraft });
                }
            }
        } catch (error) {
            console.error("Fehler beim ADSB-Tracking:", error);
        } finally {
            requestRunning = false;
        }

        if (adsbInterval !== interval) return;
        const contactLost = Date.now() - lastPositionTime >= ADSB_CONTACT_LOST_MS;
        if (contactLost && !contactLostReported) {
            Utils.handleMessage(I18n.t('adsb.contact_lost', { callsign: aircraft.callsign }));
        }
        contactLostReported = contactLost;
    };

    interval = adsbInterval = setInterval(updateAircraftPosition, ADSB_UPDATE_INTERVAL_MS);
    updateAircraftPosition();
}

/**
 * Stoppt das ADSB-Tracking und setzt die UI zurück.
 */
export function stopAircraftTracking() {
    if (adsbInterval) {
        clearInterval(adsbInterval);
        adsbInterval = null;
    }

    AppState.adsbTrackPoints = [];

    dispatchAdsbEvent('adsb:trackingStopped', { attribution: ADSB_ATTRIBUTION });

    const findShipButton = document.getElementById('findJumpShipBtn');
    if (findShipButton) {
        findShipButton.textContent = I18n.t('adsb.btn_find');
        findShipButton.classList.remove('btn-danger');
        findShipButton.classList.add('btn-secondary');
    }
}