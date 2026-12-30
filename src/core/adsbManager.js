import { AppState } from './state.js';
import { Utils } from './utils.js';
import { getCapacitor } from './capacitor-adapter.js';
import { I18n } from './i18n.js';

let adsbInterval = null;
const ADSB_ATTRIBUTION = 'ADS-B Data provided by <a href="https://adsb.lol/" target="_blank">adsb.lol</a> (ODbL)';
const ADSB_TIMEOUT_MS = 15_000;
const ADSB_SEARCH_RADIUS_NM = 15;
const ADSB_UPDATE_INTERVAL_MS = 10_000;

/**
 * Fragt adsb.lol direkt ab. In der App läuft die Anfrage nativ, weil adsb.lol keine CORS-Header
 * sendet. Im Browser scheitert sie deshalb; fremde CORS-Proxys werden aus Datenschutzgründen
 * nicht verwendet.
 * @param {string} path - Pfad ab /v2/
 * @returns {Promise<{status: number, data: object}>}
 */
async function fetchAdsb(path) {
    const url = `https://api.adsb.lol/v2/${path}`;
    const headers = { Accept: 'application/json' };
    const { isNative, CapacitorHttp } = await getCapacitor();
    if (isNative) {
        const { status, data } = await CapacitorHttp.get({ url, headers, connectTimeout: ADSB_TIMEOUT_MS, readTimeout: ADSB_TIMEOUT_MS });
        return { status, data: typeof data === 'string' && status === 200 ? JSON.parse(data) : data };
    }
    let response;
    try {
        response = await fetch(url, { headers, signal: AbortSignal.timeout(ADSB_TIMEOUT_MS) });
    } catch {
        throw new Error(I18n.t('adsb.error_web_unavailable'));
    }
    return { status: response.status, data: response.ok ? await response.json() : null };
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

    Utils.handleMessage(I18n.t('adsb.searching'));

    try {
        // Auf ~1 km gerundet: Für den Suchradius reicht das, der genaue DIP bleibt auf dem Gerät
        const lat = AppState.lastLat.toFixed(2);
        const lng = AppState.lastLng.toFixed(2);
        const { status, data } = await fetchAdsb(`lat/${lat}/lon/${lng}/dist/${ADSB_SEARCH_RADIUS_NM}`);
        if (status !== 200) throw new Error(`HTTP ${status}`);

        if (!data.ac || data.ac.length === 0) {
            Utils.handleMessage(I18n.t('adsb.no_aircraft_found'));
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

    const updateAircraftPosition = async () => {
        try {
            const { status, data } = await fetchAdsb(`hex/${aircraft.icao24}`);

            if (status === 404) {
                stopAircraftTracking();
                Utils.handleMessage(I18n.t('adsb.aircraft_lost', { callsign: aircraft.callsign }));
                return;
            }
            if (status !== 200) throw new Error(`HTTP ${status}`);

            if (data.ac && data.ac.length > 0) {
                const state = data.ac[0];
                const updatedAircraft = {
                    icao24: state.hex,
                    callsign: state.flight ? state.flight.trim() : 'N/A',
                    lat: state.lat, lon: state.lon, track: state.track,
                    altitude: state.alt_baro, velocity: state.gs, vertical_rate: state.baro_rate
                };

                if (updatedAircraft.lat && updatedAircraft.lon) {
                    AppState.adsbTrackPoints.push([updatedAircraft.lat, updatedAircraft.lon]);
                    dispatchAdsbEvent('adsb:aircraftUpdated', { aircraft: updatedAircraft });
                }
            }
        } catch (error) {
            console.error("Fehler beim ADSB-Tracking:", error);
        }
    };

    updateAircraftPosition();
    adsbInterval = setInterval(updateAircraftPosition, ADSB_UPDATE_INTERVAL_MS);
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