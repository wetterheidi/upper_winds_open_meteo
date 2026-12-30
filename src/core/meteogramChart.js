/**
 * @file meteogramChart.js
 * @description Erstellt getrennte Meteogramm-Diagramme für Boden- und Höhenwetterdaten.
 */

import { AppState } from './state.js';
import { Settings } from './settings.js';
import { Utils } from './utils.js';
import * as weatherManager from './weatherManager.js';
import { DateTime } from 'luxon';
import { I18n } from './i18n.js';

// Chart.js wird global geladen.

let meteogramUpperInstance = null;
let meteogramSurfaceInstance = null;

// Laufende Nummer des jüngsten generateMeteogram-Aufrufs. Ältere, noch in einem
// await hängende Aufrufe erkennen daran, dass sie überholt wurden, und brechen ab,
// bevor sie ein zweites Chart auf demselben Canvas erzeugen ("Canvas is already in use").
let meteogramRunId = 0;

// Cache für Zeitzonen-Abfragen (Key: "lat,lng")
const _timezoneCache = new Map();

function getPrecipCategory(code) {
    // Hazard (rot): Gewitter + alle Vereisung (FZ)
    if (code === 95 || code === 96 || code === 99) return 'hazard';
    if (code === 48 || code === 56 || code === 57 || code === 66 || code === 67) return 'hazard';
    // Nebel (gelb)
    if (code === 45) return 'fog';
    // Schauer (konvektiv)
    if ((code >= 80 && code <= 83) || code === 85 || code === 86) return 'shower';
    // Regen/Niesel ohne FZ
    if ((code >= 51 && code <= 55) || (code >= 61 && code <= 65)) return 'rain';
    // Schnee
    if (code >= 71 && code <= 77) return 'snow';
    return null;
}

function getCloudColor(cloudCoverPercent, style) {
    if (cloudCoverPercent <= 5) return style.getPropertyValue('--cc-clear').trim();
    if (cloudCoverPercent <= 25) return style.getPropertyValue('--cc-few').trim();
    if (cloudCoverPercent <= 50) return style.getPropertyValue('--cc-sct').trim();
    if (cloudCoverPercent <= 87) return style.getPropertyValue('--cc-bkn').trim();
    return style.getPropertyValue('--cc-ovc').trim();
}

/**
 * Generiert und zeigt die Skydiver-Meteogramme (Boden & Höhe) an.
 */
export async function generateMeteogram(sliderIndex) {
    const runId = ++meteogramRunId;
    const tempUnit = Settings.getValue('temperatureUnit', 'C');

    const upperCanvas = document.getElementById('meteogramUpperChart');
    const surfaceCanvas = document.getElementById('meteogramSurfaceChart');

    // Fallback: Suche über die Struktur, falls IDs im HTML fehlen
    const upperTitleElement = document.getElementById('meteogramUpperTitle') || upperCanvas?.previousElementSibling;
    const surfaceTitleElement = document.getElementById('meteogramSurfaceTitle') || surfaceCanvas?.previousElementSibling;

    destroyCharts();

    // Ein Eigenes Profil hat nur einen Zeitpunkt (und keine Böen/Wettercodes):
    // ein Meteogramm wäre sinnlos, daher ausblenden.
    const isCustomProfile = AppState.lastDataSource === 'custom-profile';
    document.getElementById('meteogram-container')?.classList.toggle('hidden', isCustomProfile);
    if (isCustomProfile) return;

    if (!AppState.weatherData || !AppState.weatherData.time || sliderIndex < 0) {
        if (upperTitleElement) upperTitleElement.textContent = I18n.t('weather.charts.upper_air');
        if (surfaceTitleElement) surfaceTitleElement.textContent = I18n.t('weather.charts.surface');
        displayChartPlaceholder(upperCanvas, I18n.t('weather.no_data'));
        displayChartPlaceholder(surfaceCanvas, I18n.t('weather.no_data'));
        return;
    }

    const upperCtx = upperCanvas.getContext('2d');
    const surfaceCtx = surfaceCanvas.getContext('2d');
    const weatherData = AppState.weatherData;

    const heightUnit = Settings.getValue('heightUnit', 'm');
    const windUnit = Settings.getValue('windUnit', 'kt');
    const timeZone = Settings.getValue('timeZone', 'Z');
    const baseHeight = Math.round(AppState.lastAltitude) || 0;
    const style = getComputedStyle(document.body);
    const gridColor = style.getPropertyValue('--border-color').trim();
    const textColor = style.getPropertyValue('--text-primary').trim();
    const barbColor = textColor;
    const freezingLevelColor = style.getPropertyValue('--color-success').trim();

    const upperChartMaxHeightDisplay = heightUnit === 'ft' ? 15000 : 4500;
    const yAxisStepSize = heightUnit === 'ft' ? 1000 : 500;
    const cloudHeightStep = heightUnit === 'ft' ? 300 : 100;
    const windBarbAltitudes = heightUnit === 'ft' ? [1500, 3000, 5000, 7000, 9000, 11000, 13000, 15000] : [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500];

    const tempColor = style.getPropertyValue('--wind-exceeding').trim();
    const dewPointColor = style.getPropertyValue('--cc-few').trim();
    const surfaceWindColor = style.getPropertyValue('--palette-grey-700').trim();
    const surfaceGustColor = style.getPropertyValue('--color-danger').trim();

    let locationTimezone = 'utc';
    if (timeZone.toLowerCase() === 'loc' && AppState.lastLat != null) {
        const cacheKey = `${AppState.lastLat},${AppState.lastLng}`;
        if (_timezoneCache.has(cacheKey)) {
            locationTimezone = _timezoneCache.get(cacheKey);
        } else {
            const locData = await Utils.getLocationData(AppState.lastLat, AppState.lastLng);
            locationTimezone = locData.timezone || 'utc';
            _timezoneCache.set(cacheKey, locationTimezone);
        }
    }
    if (runId !== meteogramRunId) return; // von einem neueren Aufruf überholt

    const sliderTime = DateTime.fromISO(weatherData.time[sliderIndex], { zone: 'utc' }).setZone(locationTimezone);

    // Clamped Sliding Window: immer 24h, an Datengrenzen eingefroren
    const dataStart = DateTime.fromISO(weatherData.time[0], { zone: 'utc' }).setZone(locationTimezone);
    const dataEnd = DateTime.fromISO(weatherData.time[weatherData.time.length - 1], { zone: 'utc' }).setZone(locationTimezone);
    let windowEnd = sliderTime.plus({ hours: 24 });
    if (windowEnd > dataEnd) windowEnd = dataEnd;
    let windowStart = windowEnd.minus({ hours: 24 });
    if (windowStart < dataStart) windowStart = dataStart;

    const isLocalTime = timeZone.toLowerCase() === 'loc';
    const labelFmt = isLocalTime ? 'HH' : "HH'Z'";
    const boundaryFmt = isLocalTime ? 'MMM dd HH:mm' : "MMM dd HH'Z'";
    const displayDateStr = windowStart.hasSame(windowEnd, 'day')
        ? windowStart.toFormat('MMM dd')
        : `${windowStart.toFormat(boundaryFmt)} – ${windowEnd.toFormat(boundaryFmt)}`;

    const timeIndicesForDay = [];
    const timeLabels = [];
    let sliderLabelIndex = -1;
    let minSliderDiff = Infinity;
    const midnightMarkers = []; // { labelIndex, dateStr } für jeden Tageswechsel im Fenster
    let prevDay = null;
    for (let i = 0; i < weatherData.time.length; i++) {
        const dt = DateTime.fromISO(weatherData.time[i], { zone: 'utc' }).setZone(locationTimezone);
        if (dt >= windowStart && dt < windowEnd) {  // exklusives Ende → kein doppelter Stunden-Label
            timeIndicesForDay.push(i);
            const label = dt.toFormat(labelFmt);
            timeLabels.push(label);
            // Nächstgelegenen Datenpunkt zum Slider-Zeitpunkt finden (robust auch an Fenstergrenzen)
            const diff = Math.abs(dt.valueOf() - sliderTime.valueOf());
            if (diff < minSliderDiff) { minSliderDiff = diff; sliderLabelIndex = timeLabels.length - 1; }
            const currentDay = dt.startOf('day').valueOf();
            if (prevDay !== null && currentDay !== prevDay) {
                midnightMarkers.push({ labelIndex: timeLabels.length - 1, dateStr: dt.toFormat('MMM dd') });
            }
            prevDay = currentDay;
        }
    }

    const windBarbDataPoints = [];
    const cloudBarData = [];
    const freezingLevelData = [];
    const surfaceTempData = [];
    const surfaceDewPointData = [];
    const surfaceWindSpeedData = [];
    const surfaceWindGustData = [];
    const precipData = [];
    const precipSurface = []; // 2-m-Werte je Balken, für Schneeregen (translateWmoCodeToTaf)

    // Fehlende Werte (Modell liefert z. B. keine Böen) als Lücke zeichnen
    const orNull = (value) => (Number.isFinite(value) ? value : null);
    const windOrNull = (kmh) => {
        const value = orNull(Utils.convertWind(kmh, windUnit, 'km/h'));
        return value === null ? null : parseFloat(value.toFixed(1));
    };

    let pointsProcessed = 0;
    for (const i of timeIndicesForDay) {
        const currentLabel = timeLabels[pointsProcessed];
        pointsProcessed++;

        const tempC = weatherData.temperature_2m[i];
        surfaceTempData.push(orNull(tempUnit === 'F' ? Utils.convertTemperature(tempC, '°F') : tempC));
        const dpC = Utils.calculateDewpoint(tempC, weatherData.relative_humidity_2m[i]);
        surfaceDewPointData.push(orNull(tempUnit === 'F' ? Utils.convertTemperature(dpC, '°F') : dpC));

        surfaceWindSpeedData.push(windOrNull(weatherData.wind_speed_10m?.[i]));
        surfaceWindGustData.push(windOrNull(weatherData.wind_gusts_10m?.[i]));
        precipData.push(weatherData.weather_code ? (weatherData.weather_code[i] ?? 0) : 0);
        precipSurface.push({ t2m: tempC, rh2m: weatherData.relative_humidity_2m?.[i] });

        const interpolated = weatherManager.interpolateWeatherData(weatherData, i, 100, baseHeight, 'm');

        let fl_m = null;
        for (let j = 0; j < interpolated.length - 1; j++) {
            if (interpolated[j].temp >= 0 && interpolated[j + 1].temp < 0) {
                fl_m = interpolated[j].height - baseHeight;
                break;
            }
        }
        freezingLevelData.push(fl_m !== null ? Math.round(Utils.convertHeight(fl_m, heightUnit)) : null);

        if (interpolated.length === 0) continue; // keine Höhendaten für diese Stunde

        if (pointsProcessed % 2 === 1) {
            windBarbAltitudes.forEach(alt => {
                const altM = heightUnit === 'ft' ? Utils.convertFeetToMeters(alt) : alt;
                const closest = interpolated.reduce((prev, curr) => Math.abs(curr.height - (baseHeight + altM)) < Math.abs(prev.height - (baseHeight + altM)) ? curr : prev);
                if (closest && Number.isFinite(closest.spd)) {
                    windBarbDataPoints.push({ x: currentLabel, y: alt, speedKt: parseFloat(Utils.convertWind(closest.spd, 'kt', 'km/h').toFixed(1)), direction: Math.round(closest.dir) });
                }
            });
        }

        for (let h = 0; h < upperChartMaxHeightDisplay; h += cloudHeightStep) {
            const midM = heightUnit === 'ft' ? Utils.convertFeetToMeters(h + cloudHeightStep / 2) : h + cloudHeightStep / 2;
            const closest = interpolated.reduce((prev, curr) => Math.abs(curr.height - (baseHeight + midM)) < Math.abs(prev.height - (baseHeight + midM)) ? curr : prev);
            cloudBarData.push({ x: currentLabel, y: [h, h + cloudHeightStep], cover: closest ? Number(closest.cc) : 0 });
        }
    }

    upperTitleElement.textContent = `${I18n.t('weather.charts.upper_air')} - ${displayDateStr}`;
    surfaceTitleElement.textContent = `${I18n.t('weather.charts.surface')} - ${displayDateStr}`;

    const verticalLinePlugin = {
        id: 'verticalLine',
        afterDraw(chart) {
            const xScale = chart.scales.x;
            if (!xScale) return;
            const { ctx, chartArea } = chart;

            const dayLineColor = style.getPropertyValue('--text-secondary').trim() || 'rgba(150,150,150,0.6)';
            for (const marker of midnightMarkers) {
                const x = xScale.getPixelForValue(timeLabels[marker.labelIndex]);
                ctx.save();
                ctx.beginPath();
                ctx.moveTo(x, chartArea.top);
                ctx.lineTo(x, chartArea.bottom);
                ctx.lineWidth = 1;
                ctx.strokeStyle = dayLineColor;
                ctx.setLineDash([]);
                ctx.stroke();
                ctx.font = `10px sans-serif`;
                ctx.fillStyle = dayLineColor;
                ctx.textAlign = 'left';
                ctx.fillText(marker.dateStr, x + 3, chartArea.top + 10);
                ctx.restore();
            }

            if (sliderLabelIndex >= 0) {
                const x = xScale.getPixelForValue(timeLabels[sliderLabelIndex]);
                ctx.save();
                ctx.beginPath();
                ctx.moveTo(x, chartArea.top);
                ctx.lineTo(x, chartArea.bottom);
                ctx.lineWidth = 1.5;
                ctx.strokeStyle = style.getPropertyValue('--color-warning').trim() || 'rgba(255,200,0,0.9)';
                ctx.setLineDash([5, 3]);
                ctx.stroke();
                ctx.restore();
            }
        }
    };

    const dangerColor = style.getPropertyValue('--color-danger').trim();
    const warningColor = style.getPropertyValue('--color-warning').trim();
    const precipPlugin = {
        id: 'precipitationMarkers',
        afterDraw(chart) {
            const xScale = chart.scales.x;
            if (!xScale || precipData.length === 0) return;
            const { ctx, chartArea } = chart;
            const barHeight = 14;
            const stepWidth = timeLabels.length > 1
                ? Math.abs(xScale.getPixelForValue(timeLabels[1]) - xScale.getPixelForValue(timeLabels[0]))
                : 20;
            precipData.forEach((code, idx) => {
                const category = getPrecipCategory(code);
                if (!category || idx >= timeLabels.length) return;
                const fillColor = category === 'hazard' ? dangerColor
                    : category === 'fog' ? warningColor
                    : category === 'shower' ? 'rgba(160, 80, 220, 0.80)'
                    : category === 'rain' ? 'rgba(30, 144, 255, 0.75)'
                    : 'rgba(176, 224, 230, 0.85)';
                const x = xScale.getPixelForValue(timeLabels[idx]);
                const barTop = chartArea.bottom - barHeight;
                ctx.save();
                ctx.fillStyle = fillColor;
                ctx.fillRect(x - stepWidth / 2, barTop, stepWidth, barHeight);
                const label = Utils.translateWmoCodeToTaf(code, precipSurface[idx]);
                ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
                ctx.font = 'bold 8px sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(label, x, barTop + barHeight / 2, stepWidth - 2);
                ctx.restore();
            });
        }
    };

    const barbImages = await Promise.all(windBarbDataPoints.map(p => new Promise(res => {
        const img = new Image(40, 40);
        img.src = `data:image/svg+xml;base64,${btoa(Utils.generateWindBarb(p.direction, p.speedKt, null, barbColor))}`;
        img.rawData = p;
        img.onload = () => res(img);
        img.onerror = () => res(null);
    })));

    const scatterData = barbImages.filter(img => img).map(img => ({ x: img.rawData.x, y: img.rawData.y, image: img }));

    if (runId !== meteogramRunId) return; // von einem neueren Aufruf überholt

    meteogramUpperInstance = new Chart(upperCtx, {
        type: 'bar', // Basis-Typ bleibt Bar für die Wolken
        plugins: [verticalLinePlugin],
        data: {
            labels: timeLabels,
            datasets: [
                {
                    label: I18n.t('weather.cloud_cover'),
                    data: cloudBarData,
                    backgroundColor: (ctx) => getCloudColor(ctx.raw?.cover, style),
                    order: 3, // Wolken ganz nach hinten
                    barPercentage: 1.0,
                    categoryPercentage: 1.0
                },
                {
                    label: I18n.t('weather.wind'),
                    data: scatterData,
                    type: 'scatter',
                    pointStyle: scatterData.map(d => d.image),
                    pointRadius: 15,
                    order: 1, // Wind nach vorne
                    xAxisID: 'x',
                    yAxisID: 'y'
                },
                {
                    label: I18n.t('weather.freezing_level'),
                    type: 'line',
                    data: freezingLevelData,
                    borderColor: freezingLevelColor,
                    borderWidth: 2,
                    borderDash: [5, 5],
                    pointRadius: 0,
                    fill: false,
                    tension: 0.1,
                    yAxisID: 'y',                // Muss exakt mit der ID in scales übereinstimmen
                    xAxisID: 'x',                // muss der X-Achse zugewiesen sein
                    order: 0                     // Sorgt dafür, dass die Linie ÜBER den Wolken liegt
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            // Wichtig: Scatter-Daten dürfen nicht gestapelt werden
            scales: {
                x: {
                    type: 'category', // Explizit für Bar-Basis
                    stacked: false,
                    grid: { color: gridColor },
                    ticks: { color: textColor }
                },
                y: {
                    stacked: false, // Wolken sind als Y-Bereich [start, end] definiert
                    min: 0,
                    max: upperChartMaxHeightDisplay,
                    title: { display: true, text: `${I18n.t('weather.altitude')} (${heightUnit})`, color: textColor },
                    ticks: { stepSize: yAxisStepSize, color: textColor },
                    grid: { color: gridColor }
                }
            },
            plugins: {
                legend: {
                    labels: {
                        color: textColor,
                        filter: (item) => item.text === I18n.t('weather.freezing_level')
                    }
                },
                tooltip: {
                    callbacks: {
                        label: (ctx) => {
                            const raw = ctx.raw.image ? ctx.raw.image.rawData : ctx.raw;
                            if (!raw) return '';
                            // String-Vergleich muss exakt mit dem Label oben übereinstimmen
                            if (ctx.dataset.label === I18n.t('weather.wind')) {
                                return ` ${I18n.t('weather.wind')}: ${raw.direction}° / ${raw.speedKt} kt`;
                            }
                            if (ctx.dataset.label === I18n.t('weather.cloud_cover')) {
                                return ` ${I18n.t('weather.cloud_cover')}: ${raw.cover.toFixed(0)}%`;
                            }
                            return ` ${ctx.dataset.label}: ${ctx.raw} ${heightUnit}`;
                        }
                    }
                }
            }
        }
    });

    meteogramSurfaceInstance = new Chart(surfaceCtx, {
        type: 'line',
        plugins: [verticalLinePlugin, precipPlugin],
        data: {
            labels: timeLabels,
            datasets: [
                { label: I18n.t('weather.temp'), data: surfaceTempData, borderColor: tempColor, backgroundColor: 'transparent', borderWidth: 1.5, pointRadius: 3, tension: 0.1, yAxisID: 'yTempSurface' },
                { label: I18n.t('weather.dew_point'), data: surfaceDewPointData, borderColor: dewPointColor, backgroundColor: 'transparent', borderWidth: 1.5, pointRadius: 3, tension: 0.1, yAxisID: 'yTempSurface' },
                { label: I18n.t('weather.wind'), data: surfaceWindSpeedData, borderColor: surfaceWindColor, backgroundColor: 'transparent', borderWidth: 3, tension: 0.1, yAxisID: 'yWindSurface' },
                { label: I18n.t('weather.gusts'), data: surfaceWindGustData, type: 'scatter', pointStyle: 'triangle', pointRadius: 5, pointBackgroundColor: surfaceGustColor, pointBorderColor: surfaceGustColor, showLine: false, yAxisID: 'yWindSurface' }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            scales: {
                x: {
                    grid: { color: gridColor },
                    ticks: { color: textColor }
                },
                yTempSurface: { position: 'right', title: { display: true, text: I18n.t('weather.temp'), color: textColor }, ticks: { color: textColor }, grid: { color: gridColor } },
                yWindSurface: { position: 'left', title: { display: true, text: I18n.t('weather.wind_speed'), color: textColor }, ticks: { color: textColor }, grid: { color: gridColor }, min: 0 }
            }
        }
    });
}


/**
 * Zerstört die Chart-Instanzen, falls vorhanden, UND leert die Canvas-Elemente.
 * @private
 */
function destroyCharts() {
    [meteogramUpperInstance, meteogramSurfaceInstance].forEach(inst => inst?.destroy());
    meteogramUpperInstance = null; meteogramSurfaceInstance = null;
}

/**
 * Zeigt eine Platzhalternachricht auf einem Canvas an.
 * @param {HTMLCanvasElement} canvas - Das Canvas-Element.
 * @param {string} text - Der anzuzeigende Text.
 * @private
 */
function displayChartPlaceholder(canvas, text) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center'; ctx.fillText(text, canvas.width / 2, canvas.height / 2);
}