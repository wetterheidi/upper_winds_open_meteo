/**
 * @file openMeteoServers.js
 * @description Server-Ketten für die Open-Meteo-Abrufe mit ICON-Bezug und die
 * DEM90-Geländehöhe.
 *
 * Seit 2026-09 ist open-meteo.wetterheidi.de der bevorzugte Server: er hostet
 * ICON-D2, ICON-EU und ICON Global mit identischem API-Aufbau wie Michaels Server
 * (CORS offen), dazu Oberflächenfelder, meta.json und DEM90-Höhen. Die öffentliche
 * Instanz bleibt Fallback. Michaels Server (open-meteo.mah.priv.at, ICON Global auf
 * open-meteo-temp.mah.priv.at) waren bis 2026-12 ebenfalls Fallback und sind
 * abgeschaltet.
 *
 * Bekannte Eigenheiten (Stichprobe 2026-09-27):
 *  - `elevation` in /v1/forecast-Antworten ist dort (wie auf Michaels Server) die
 *    MODELL-Geländehöhe, nicht DEM90 wie bei api.open-meteo.com. Wer DEM-bezogene
 *    Werte braucht (T2m, Bodendruck am DIP), muss `elevation=<DEM>` mitschicken.
 *  - `timezone=auto` lässt den Server abstürzen (≈20 s Hänger, dann HTTP 502 und
 *    kurzer Ausfall) -- Zeitzonen-Abfragen deshalb NICHT dorthin schicken.
 *  - Mit `cell_selection=nearest` + `elevation=<DEM>` sind die Oberflächenwerte
 *    wertgleich mit der öffentlichen Instanz; mit dem Default `land` kann ICON-EU
 *    in steilem Gelände eine andere Gitterzelle wählen.
 */

export const OM_PRIMARY = 'https://open-meteo.wetterheidi.de';
export const OM_PUBLIC = 'https://api.open-meteo.com';

/** Modelllevel-/ICON-Server je Modell in Prioritätsreihenfolge. */
export const ICON_SERVERS = {
    icon_d2:     [OM_PRIMARY],
    icon_eu:     [OM_PRIMARY],
    icon_global: [OM_PRIMARY],
};

/** DEM90-Geländehöhe (/v1/elevation): modellunabhängig. */
export const ELEVATION_SERVERS = [OM_PRIMARY, OM_PUBLIC];

export const hostOf = (base) => new URL(base).host;

/**
 * Höchstalter eines Modelllaufs (meta.json), bevor ein Server als eingefroren gilt.
 * ICON läuft alle 3-6 h; ein Lauf älter als 24 h heißt: Ingestion steht (so geschehen
 * auf Michaels früherem ICON-Global-Server, Stand 17.09.2026).
 */
export const MAX_RUN_AGE_SECONDS = 24 * 3600;

/** true, wenn meta.json einen Lauf meldet, der nicht älter als MAX_RUN_AGE_SECONDS ist. */
export const isFreshRunMeta = (meta) => Number.isFinite(meta?.last_run_initialisation_time)
    && Date.now() / 1000 - meta.last_run_initialisation_time <= MAX_RUN_AGE_SECONDS;

/**
 * true, wenn `hourly[field]` ab der aktuellen Stunde mindestens einen echten Wert hat.
 * Ein eingefrorener Server liefert sonst für Vergangenheitsfenster "gültige" Daten.
 * Zeitstempel sind GMT (Open-Meteo-Default ohne `timezone`).
 */
export function hasValuesFromNow(hourly, field) {
    const nowHour = Math.floor(Date.now() / 3600000) * 3600000;
    const times = hourly?.time || [];
    const values = hourly?.[field] || [];
    return times.some((t, i) => Date.parse(`${t}Z`) >= nowHour && Number.isFinite(values[i]));
}

// ===================================================================
// Ausfall-Merker für die öffentliche Instanz (api.open-meteo.com)
// ===================================================================
// Hängt api.open-meteo.com (seit 2026-11 häufig: Anfragen laufen ohne Antwort in den
// Timeout), soll nicht jede weitere Anfrage erneut 10-30 s warten. Nach dem ersten
// Timeout/Netzfehler gilt die Instanz PUBLIC_DOWN_HOLD_MS lang als ausgefallen:
// fetchJsonFromServers überspringt sie, weatherManager weicht auf ICON vom eigenen
// Server aus. Danach wird sie wieder normal versucht.

/** Wie lange api.open-meteo.com nach einem Timeout/Netzfehler übersprungen wird. */
export const PUBLIC_DOWN_HOLD_MS = 5 * 60 * 1000;
let publicDownUntil = 0;

/** Merkt api.open-meteo.com für PUBLIC_DOWN_HOLD_MS als nicht erreichbar vor. */
export function markPublicUnreachable() {
    if (!isPublicUnreachable()) console.warn(`[openMeteoServers] ${hostOf(OM_PUBLIC)} nicht erreichbar -- wird ${PUBLIC_DOWN_HOLD_MS / 60000} min übersprungen.`);
    publicDownUntil = Date.now() + PUBLIC_DOWN_HOLD_MS;
}

/** Hebt den Ausfall-Vermerk auf (api.open-meteo.com hat geantwortet). */
export function markPublicReachable() {
    publicDownUntil = 0;
}

/** true, solange api.open-meteo.com als ausgefallen vorgemerkt ist. */
export function isPublicUnreachable() {
    return Date.now() < publicDownUntil;
}

/** true für Fehler, die auf einen hängenden/unerreichbaren Server deuten (Timeout, Netzfehler). */
export const isNetworkError = (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError' || e instanceof TypeError;

/**
 * Holt JSON vom ersten Server, der eine brauchbare Antwort liefert. Weiter zum
 * nächsten Server bei Netzwerkfehler, Timeout, HTTP ≠ 2xx, ungültigem JSON (z. B.
 * `{"elevation":[nan]}`), `error`-Feld oder wenn `validate(data)` false liefert.
 * Die öffentliche Instanz wird übersprungen, solange sie als ausgefallen vorgemerkt
 * ist (s. markPublicUnreachable); ein Timeout/Netzfehler dort setzt den Vermerk.
 * @param {string[]} servers - Basis-URLs, bevorzugte zuerst.
 * @param {string} pathAndQuery - z. B. '/v1/forecast?latitude=…'
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs=30000]
 * @param {(data: object) => boolean} [opts.validate]
 * @returns {Promise<{data: object, server: string}>}
 */
export async function fetchJsonFromServers(servers, pathAndQuery, { timeoutMs = 30000, validate } = {}) {
    let lastError = null;
    for (const server of servers) {
        const isPublic = server === OM_PUBLIC;
        if (isPublic && isPublicUnreachable()) {
            lastError = Object.assign(new Error(`${hostOf(server)} derzeit nicht erreichbar (übersprungen)`), { name: 'TimeoutError' });
            continue;
        }
        try {
            let response;
            try {
                response = await fetch(`${server}${pathAndQuery}`, { signal: AbortSignal.timeout(timeoutMs) });
            } catch (e) {
                if (isPublic && isNetworkError(e)) markPublicUnreachable();
                throw e;
            }
            if (isPublic) markPublicReachable();
            const text = await response.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch {
                throw new Error(`HTTP ${response.status}: ungültiges JSON (${text.slice(0, 80)})`);
            }
            if (!response.ok || data.error) {
                throw new Error(data.reason ? `HTTP ${response.status}: ${data.reason}` : `HTTP ${response.status}`);
            }
            if (validate && !validate(data)) throw new Error('unbrauchbare Antwort');
            return { data, server };
        } catch (e) {
            console.warn(`[openMeteoServers] ${hostOf(server)}${pathAndQuery.split('?')[0]} nicht nutzbar:`, e.message);
            lastError = e;
        }
    }
    throw lastError ?? new Error('Kein Server konfiguriert');
}

const demCache = new Map();
/** Ersatzhöhen für Punkte, solange kein Server antwortet (s. setDemSubstitute). */
const demSubstitutes = new Map();
const demKey = (lat, lng) => `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;

/**
 * Hinterlegt eine Geländehöhe aus anderer Quelle für einen Punkt. fetchDemElevation versucht
 * weiterhin zuerst die Server und nutzt sie nur, wenn keiner liefert.
 */
export function setDemSubstitute(lat, lng, elevation) {
    demSubstitutes.set(demKey(lat, lng), elevation);
}

/**
 * DEM90-Geländehöhe eines Punkts über ELEVATION_SERVERS (statisch, gecacht).
 * @returns {Promise<number|null>} Höhe in m MSL oder null, wenn weder Server noch Ersatzhöhe liefern.
 */
export async function fetchDemElevation(lat, lng) {
    const key = demKey(lat, lng);
    if (demCache.has(key)) return demCache.get(key);
    const first = (d) => (Array.isArray(d.elevation) ? d.elevation[0] : d.elevation);
    try {
        const { data } = await fetchJsonFromServers(
            ELEVATION_SERVERS,
            `/v1/elevation?latitude=${lat}&longitude=${lng}`,
            { timeoutMs: 15000, validate: (d) => Number.isFinite(first(d)) }
        );
        demCache.set(key, first(data));
        return first(data);
    } catch {
        return demSubstitutes.get(key) ?? null; // nicht cachen -- nächster Aufruf versucht es erneut
    }
}
