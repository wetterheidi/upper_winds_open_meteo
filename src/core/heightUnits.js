/**
 * @file heightUnits.js
 * @description Einheit der gespeicherten Höhen und Strecken an einer Stelle.
 *
 * Konvention: Die Höhenfelder des Planners und die zugehörigen userSettings stehen immer in der
 * eingestellten Höheneinheit (m oder ft) – im Eingabefeld wie im Local Storage. Beim Umschalten
 * der Einheit müssen deshalb beide umgerechnet werden (convertHeightSettings), und wer einen
 * gespeicherten Wert für Berechnungen oder Exporte braucht, liest ihn mit storedHeightToMeters.
 */
import { Settings } from './settings.js';
import { CONVERSIONS } from './constants.js';

/** Alle Eingabefelder (= Schlüssel in userSettings), die in der Höheneinheit geführt werden. */
export const HEIGHT_SETTING_IDS = [
    'exitAltitude', 'openingAltitude', 'safetyHeight',
    'legHeightDownwind', 'legHeightBase', 'legHeightFinal',
    'cutAwayAltitude', 'terrainClearance',
    'jumpRunTrackOffset', 'jumpRunTrackForwardOffset',
    'lowerLimit', 'upperLimit',
];

const currentUnit = () => Settings.getValue('heightUnit', 'm');

/** Wert in der angegebenen Einheit -> Meter (ungerundet). */
export function storedHeightToMeters(value, unit = currentUnit()) {
    const number = Number(value);
    return unit === 'ft' ? number / CONVERSIONS.METERS_TO_FEET : number;
}

/** Meter -> ganze Zahl in der angegebenen Einheit. */
export function metersToStoredHeight(meters, unit = currentUnit()) {
    return Math.round(unit === 'ft' ? meters * CONVERSIONS.METERS_TO_FEET : meters);
}

/** Gespeicherte Höhe in Metern; ohne brauchbaren Wert der Standardwert (in Metern). */
export function getHeightSettingMeters(id, defaultMeters) {
    const value = parseFloat(Settings.state.userSettings[id]);
    return Number.isFinite(value) ? storedHeightToMeters(value) : defaultMeters;
}

/**
 * Rechnet beim Umschalten der Höheneinheit alle Höhenfelder und die gespeicherten Werte um.
 * Nur bei einem tatsächlichen Wechsel aufrufen: Die Ausgangseinheit ist immer die jeweils andere.
 * @param {'m'|'ft'} toUnit - Die neue Einheit.
 */
export function convertHeightSettings(toUnit) {
    const fromUnit = toUnit === 'ft' ? 'm' : 'ft';
    const { userSettings } = Settings.state;
    HEIGHT_SETTING_IDS.forEach(id => {
        const input = document.getElementById(id);
        const shown = parseFloat(input?.value);
        const value = Number.isFinite(shown) ? shown : parseFloat(userSettings[id]);
        if (!Number.isFinite(value)) return;
        const converted = metersToStoredHeight(storedHeightToMeters(value, fromUnit), toUnit);
        userSettings[id] = converted;
        if (input) input.value = converted;
    });
    Settings.save();
}
