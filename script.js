"use strict";

const PROXY_URL =
  "https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/realtime";
const HISTORY_URL =
  "https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/history";
const HEATWAVE_URL =
  "https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/heatwave";
const BOUNDARY_URL =
  "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/9469f09/releaseData/gbOpen/MMR/ADM0/geoBoundaries-MMR-ADM0.geojson";
const REGION_BOUNDARY_URL =
  "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/9469f09/releaseData/gbOpen/MMR/ADM1/geoBoundaries-MMR-ADM1.geojson";
const TILE_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const SERVER_POLL_INTERVAL_MS = 60 * 60 * 1000;
const NEUTRAL_COLOR = "#c7cdd4";
const HEATWAVE_STATUS_COLORS = {
  normal: "#173b4a",
  mild: "#38bdf8",
  elevated: "#facc15",
  warning: "#fb923c",
};

const cities = [
  { id: "yangon", name: "Yangon", lat: 16.8661, lon: 96.1951 },
  { id: "naypyidaw", name: "Naypyidaw", lat: 19.7633, lon: 96.0785 },
  { id: "mandalay", name: "Mandalay", lat: 21.9588, lon: 96.0891 },
  { id: "taunggyi", name: "Taunggyi", lat: 20.7892, lon: 97.0378 },
  { id: "myitkyina", name: "Myitkyina", lat: 25.3833, lon: 97.4 },
  { id: "sittwe", name: "Sittwe", lat: 20.1462, lon: 92.8984 },
  { id: "dawei", name: "Dawei", lat: 14.0823, lon: 98.1943 },
  { id: "mawlamyine", name: "Mawlamyine", lat: 16.4905, lon: 97.6283 },
  { id: "bago", name: "Bago", lat: 17.336, lon: 96.4797 },
  { id: "pathein", name: "Pathein", lat: 16.7792, lon: 94.7321 },
];

const mapElement = document.getElementById("map");
const statusElement = document.getElementById("status");
const statusMessageElement = document.getElementById("status-message");
const statusDismissElement = document.getElementById("status-dismiss");
const dataTimeElement = document.getElementById("data-time");
const historyRange = document.getElementById("history-range");
const historyTimeElement = document.getElementById("history-time");
const mapControls = document.getElementById("map-controls");
const heatwaveLegend = document.querySelector(".legend");
let dismissedStatusMessage = "";

function showStatus(message) {
  if (statusMessageElement.textContent !== message) {
    dismissedStatusMessage = "";
  }
  statusMessageElement.textContent = message;
  statusElement.title = message;
  statusElement.hidden = dismissedStatusMessage === message;
}

function hideStatus() {
  statusElement.hidden = true;
  statusMessageElement.textContent = "";
  statusElement.removeAttribute("title");
  dismissedStatusMessage = "";
}

statusDismissElement.addEventListener("click", () => {
  dismissedStatusMessage = statusMessageElement.textContent;
  statusElement.hidden = true;
});

if (typeof L === "undefined") {
  showStatus("The map library could not be loaded. Check your internet connection.");
  throw new Error("Leaflet did not load.");
}

const mobileControls = window.matchMedia("(max-width: 900px)");
mapControls.open = !mobileControls.matches;
heatwaveLegend.open = !mobileControls.matches;
let wasMobileViewport = mobileControls.matches;
mobileControls.addEventListener("change", (event) => {
  mapControls.open = !event.matches;
  heatwaveLegend.open = !event.matches;
  wasMobileViewport = event.matches;
});
window.addEventListener("resize", () => {
  const isMobileViewport = mobileControls.matches;
  if (isMobileViewport !== wasMobileViewport) {
    mapControls.open = !isMobileViewport;
    heatwaveLegend.open = !isMobileViewport;
    wasMobileViewport = isMobileViewport;
  }
});

const map = L.map(mapElement, {
  zoomControl: true,
  attributionControl: true,
  minZoom: 4,
  maxZoom: 12,
  zoomSnap: 0.25,
  maxBoundsViscosity: 1,
}).setView([21, 96], 4);

const mapPanelElement = document.querySelector(".map-panel");
L.DomEvent.disableClickPropagation(mapPanelElement);
L.DomEvent.disableScrollPropagation(mapPanelElement);
mapPanelElement.addEventListener("pointerdown", (event) => {
  event.stopPropagation();
});

L.tileLayer(TILE_URL, {
  maxZoom: 20,
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · Historical weather <a href="https://open-meteo.com/">Open-Meteo</a>',
}).addTo(map);

const cityReadings = new Map();
const cityHeatwaveData = new Map();
const cityHeatwaveErrors = new Map();
const regionStations = new WeakMap();
let regionLayer;
let regionBoundaryError = "";
let historyError = "";
let latestError = "";
let heatwaveError = "";
let historyRecords = [];
let selectedHistoryTimestamp = "";
let viewingHistory = false;
let refreshSequence = 0;
let historyRequestSequence = 0;

let worker;
try {
  worker = new Worker("./workers.js");
} catch (error) {
  showStatus("Weather processing could not start. Open this site through a local web server.");
  throw error;
}

let refreshState = null;

worker.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || !refreshState || message.refreshId !== refreshState.id) {
    return;
  }

  const city = cities.find((item) => item.id === message.cityId);
  if (!city) {
    return;
  }

  if (message.type === "result") {
    cityReadings.set(city.id, {
      temperature: message.temperature,
      observedAt: parseObservationTime(message.observedAt),
    });
  } else {
    cityReadings.delete(city.id);
    refreshState.errors.push(`${city.name}: ${message.error}`);
  }
  updateDataTime();
  updateRegionStyles();
  finishCityRequest();
});

worker.addEventListener("error", (event) => {
  event.preventDefault();
  showStatus(`Weather worker error: ${event.message || "unknown error"}`);
  if (refreshState) {
    refreshState.errors.push("Weather data processing failed");
    refreshState.completed = cities.length;
    updateRefreshStatus();
  }
  updateRegionStyles();
});

function finishCityRequest() {
  refreshState.completed += 1;
  if (refreshState.completed === cities.length) {
    updateRefreshStatus();
  }
}

function updateRefreshStatus() {
  const unavailableCities = cities.filter((city) => !cityReadings.has(city.id));
  const messages = [
    regionBoundaryError,
    historyError,
    heatwaveError,
    unavailableCities.length > 0 ? latestError : "",
  ].filter(Boolean);

  if (refreshState && unavailableCities.length > 0 && refreshState.errors.length > 0) {
    const reasons = [
      ...new Set(
        refreshState.errors.map((error) => {
          const separator = error.indexOf(": ");
          return separator >= 0 ? error.slice(separator + 2) : error;
        }),
      ),
    ];
    const reasonSummary = reasons.slice(0, 2).join("; ");
    const moreReasons = reasons.length > 2 ? "; more details in status tooltip" : "";
    const cachedCityCount = cities.length - unavailableCities.length;
    messages.push(
      `Weather data unavailable for ${unavailableCities.length} ${unavailableCities.length === 1 ? "city" : "cities"} (${reasonSummary}${moreReasons}); showing ${cachedCityCount} cached readings`,
    );
  }

  if (messages.length === 0) {
    hideStatus();
    return;
  }

  showStatus(messages.join(" · "));
  statusElement.title = [
    ...(regionBoundaryError ? [regionBoundaryError] : []),
    ...(historyError ? [historyError] : []),
    ...(heatwaveError ? [heatwaveError] : []),
    ...(unavailableCities.length > 0 && latestError ? [latestError] : []),
    ...(refreshState && unavailableCities.length > 0 ? refreshState.errors : []),
  ].join("\n");
}

function showRefreshError(message) {
  const cachedReadingsComplete = cities.every((city) => cityReadings.has(city.id));
  const statusMessage = [
    regionBoundaryError,
    historyError,
    heatwaveError,
    cachedReadingsComplete ? "" : message,
  ]
    .filter(Boolean)
    .join(" · ");

  if (statusMessage) {
    showStatus(statusMessage);
  } else {
    hideStatus();
  }
}

function parseObservationTime(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function formatObservationTime(timestamp) {
  const parts = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Yangon",
  }).formatToParts(timestamp);
  const valueFor = (type) => parts.find((part) => part.type === type)?.value || "";
  return `${valueFor("month")} ${valueFor("day")}, ${valueFor("year")}, ${valueFor("hour")}:${valueFor("minute")} ${valueFor("dayPeriod")} Myanmar time`;
}

function formatCelsius(temperature) {
  return `${temperature.toFixed(1)}°C`;
}

function myanmarYearMonth(timestamp = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Yangon",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(timestamp));
  const valueFor = (type) => parts.find((part) => part.type === type)?.value;
  return `${valueFor("year")}-${valueFor("month")}`;
}

function updateDataTime() {
  const readings = [...cityReadings.values()];
  const timestamps = readings
    .map((reading) => reading.observedAt)
    .filter(Number.isFinite)
    .sort((left, right) => left - right);

  if (readings.length === 0) {
    dataTimeElement.hidden = true;
    dataTimeElement.textContent = "";
    return;
  }

  if (timestamps.length === 0) {
    dataTimeElement.textContent = "Weather observation time unavailable";
  } else {
    const oldest = formatObservationTime(timestamps[0]);
    const newest = formatObservationTime(timestamps[timestamps.length - 1]);
    const range = oldest === newest ? newest : `${oldest} – ${newest}`;
    const partialNote =
      timestamps.length < readings.length ? " · some timestamps unavailable" : "";
    dataTimeElement.textContent = `${viewingHistory ? "Historical temperatures from" : "Weather data as of"} ${range}${partialNote}`;
  }
  dataTimeElement.hidden = false;
}

function processCityWeather(city, payload, state) {
  worker.postMessage({
    type: "process-weather",
    refreshId: state.id,
    cityId: city.id,
    responseText: JSON.stringify(payload),
  });
}

async function loadHeatwaveForecast() {
  try {
    const response = await fetch(HEATWAVE_URL, { cache: "no-store" });
    const responseText = await response.text();
    let result;
    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error(`heatwave service returned invalid JSON (HTTP ${response.status})`);
    }
    if (!response.ok) {
      throw new Error(
        `heatwave service returned HTTP ${response.status}: ${result?.error || responseText}`,
      );
    }
    if (!result?.cities || typeof result.cities !== "object") {
      throw new Error("heatwave service returned no regional forecast data");
    }

    cityHeatwaveData.clear();
    cityHeatwaveErrors.clear();
    for (const [cityId, data] of Object.entries(result.cities)) {
      if (data) {
        cityHeatwaveData.set(cityId, data);
      }
    }
    const failedCities = Array.isArray(result.errors) ? result.errors : [];
    for (const failure of failedCities) {
      if (typeof failure.cityId === "string" && typeof failure.message === "string") {
        cityHeatwaveErrors.set(failure.cityId, failure.message);
      }
    }
    heatwaveError =
      failedCities.length > 0
        ? `Forecast or regional normal unavailable: ${failedCities
            .map((failure) => {
              const cityName =
                cities.find((city) => city.id === failure.cityId)?.name || failure.cityId;
              return `${cityName} (${failure.message})`;
            })
            .join("; ")}`
        : "";
  } catch (error) {
    cityHeatwaveData.clear();
    cityHeatwaveErrors.clear();
    heatwaveError = error.message;
  }
  updateRegionStyles();
  updateRefreshStatus();
}

function renderWeather(cityPayloads, errors = [], isHistorical = false) {
  const state = {
    id: ++refreshSequence,
    completed: 0,
    errors: [...errors],
  };
  refreshState = state;
  viewingHistory = isHistorical;
  for (const city of cities) {
    if (cityPayloads?.[city.id]) {
      processCityWeather(city, cityPayloads[city.id], state);
    } else {
      cityReadings.delete(city.id);
      state.errors.push(`${city.name}: no reading for this time`);
      finishCityRequest();
    }
  }
  updateDataTime();
  updateRegionStyles();
}

function renderHistoryOptions() {
  if (historyRecords.length === 0) {
    historyRange.min = "0";
    historyRange.max = "0";
    historyRange.value = "0";
    historyRange.disabled = true;
    historyTimeElement.textContent =
      "No saved history yet; the first record is saved after the next hourly collection.";
    return;
  }

  historyRange.min = String(historyRecords[0].capturedAt);
  historyRange.max = String(historyRecords[historyRecords.length - 1].capturedAt);
  historyRange.disabled = historyRecords.length === 0;
  const selectedIndex = historyRecords.findIndex(
    (record) => String(record.capturedAt) === selectedHistoryTimestamp,
  );
  const selectedRecord =
    selectedIndex >= 0
      ? historyRecords[selectedIndex]
      : historyRecords[historyRecords.length - 1];
  selectedHistoryTimestamp = String(selectedRecord.capturedAt);
  historyRange.value = selectedHistoryTimestamp;
  historyTimeElement.textContent = formatObservationTime(selectedRecord.capturedAt);
}

async function loadHistory() {
  try {
    const response = await fetch(HISTORY_URL, { cache: "no-store" });
    const responseText = await response.text();
    if (!response.ok) {
      let detail = responseText;
      try {
        detail = JSON.parse(responseText).error || responseText;
      } catch {
        detail = responseText;
      }
      throw new Error(`history service returned HTTP ${response.status}: ${detail}`);
    }

    const result = JSON.parse(responseText);
    if (!Array.isArray(result.records)) {
      throw new Error("history service returned an invalid records list");
    }
    let invalidRecordCount = 0;
    historyRecords = result.records.flatMap((record) => {
      const capturedAt = normalizeHistoryTimestamp(record?.capturedAt);
      if (capturedAt === null) {
        invalidRecordCount += 1;
        return [];
      }
      return [{ ...record, capturedAt }];
    });
    historyRecords.sort((left, right) => left.capturedAt - right.capturedAt);
    historyError =
      invalidRecordCount > 0
        ? `History service returned ${invalidRecordCount} invalid ${invalidRecordCount === 1 ? "timestamp" : "timestamps"}; those records were skipped`
        : "";
    const previousSelection = selectedHistoryTimestamp;
    const selectionExpired =
      selectedHistoryTimestamp &&
      !historyRecords.some((record) => String(record.capturedAt) === selectedHistoryTimestamp);
    renderHistoryOptions();
    if (
      historyRecords.length > 0 &&
      (!previousSelection || selectionExpired ||
        previousSelection !== selectedHistoryTimestamp)
    ) {
      historyRequestSequence += 1;
      showHistoryRecord(selectedHistoryTimestamp);
    } else if (historyRecords.length === 0 && previousSelection) {
      selectedHistoryTimestamp = "";
      historyRequestSequence += 1;
      refreshWeather();
    }
  } catch (error) {
    historyError = error.message;
    historyRange.disabled = true;
    historyTimeElement.textContent = "History could not be loaded.";
  }
  updateRefreshStatus();
}

async function showHistoryRecord(timestamp) {
  const normalizedTimestamp = normalizeHistoryTimestamp(timestamp);
  if (normalizedTimestamp === null) {
    historyError = "Cannot load history: selected record has no valid timestamp";
    updateRefreshStatus();
    return;
  }
  timestamp = String(normalizedTimestamp);
  const requestId = ++historyRequestSequence;
  try {
    const url = new URL(HISTORY_URL);
    url.searchParams.set("at", String(normalizedTimestamp));
    const response = await fetch(url, { cache: "no-store" });
    const responseText = await response.text();
    if (!response.ok) {
      let detail = responseText;
      try {
        detail = JSON.parse(responseText).error || responseText;
      } catch {
        detail = responseText;
      }
      throw new Error(`history service returned HTTP ${response.status}: ${detail}`);
    }

    if (selectedHistoryTimestamp !== timestamp || requestId !== historyRequestSequence) {
      return;
    }
    const record = JSON.parse(responseText);
    const cityPayloads = {};
    for (const [cityId, reading] of Object.entries(record.cities || {})) {
      cityPayloads[cityId] = {
        data: {
          time: reading.observedAt,
          values: { temperature: reading.temperature },
        },
      };
    }
    historyError = "";
    renderWeather(cityPayloads, [], true);
  } catch (error) {
    if (selectedHistoryTimestamp === timestamp && requestId === historyRequestSequence) {
      historyError = error.message;
      updateRefreshStatus();
    }
  }
}

historyRange.addEventListener("input", () => {
  const requestedTimestamp = normalizeHistoryTimestamp(historyRange.value);
  if (historyRecords.length === 0 || requestedTimestamp === null) {
    return;
  }

  const record = historyRecords.reduce((nearest, candidate) =>
    Math.abs(candidate.capturedAt - requestedTimestamp) <
    Math.abs(nearest.capturedAt - requestedTimestamp)
      ? candidate
      : nearest,
  );
  const timestamp = String(record.capturedAt);
  historyRange.value = timestamp;
  historyTimeElement.textContent = formatObservationTime(record.capturedAt);
  if (selectedHistoryTimestamp === timestamp) {
    return;
  }

  selectedHistoryTimestamp = timestamp;
  historyError = "";
  showHistoryRecord(selectedHistoryTimestamp);
});

function normalizeHistoryTimestamp(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    return null;
  }
  const timestamp = Number(value);
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : null;
}

async function refreshWeather() {
  try {
    const response = await fetch(PROXY_URL, {
      method: "GET",
      cache: "no-store",
    });

    const responseText = await response.text();
    if (!response.ok) {
      let detail = responseText;
      try {
        detail = JSON.parse(responseText).error || responseText;
      } catch {
        detail = responseText;
      }
      throw new Error(`weather service returned HTTP ${response.status}: ${detail}`);
    }

    const snapshot = JSON.parse(responseText);
    const cityErrors = new Map();
    const errors = [];
    for (const error of snapshot.errors || []) {
      if (typeof error === "string") {
        errors.push(error);
      } else if (error?.cityId) {
        cityErrors.set(error.cityId, error.message);
      }
    }

    for (const city of cities) {
      if (cityErrors.has(city.id)) {
        errors.push(`${city.name}: ${cityErrors.get(city.id)}`);
      }
    }
    latestError = "";
    if (!selectedHistoryTimestamp) {
      renderWeather(snapshot.cities, errors);
    }
  } catch (error) {
    latestError = error.message;
    showRefreshError(error.message);
  }
}

async function loadBoundary() {
  try {
    const response = await fetch(BOUNDARY_URL);
    if (!response.ok) {
      throw new Error(`boundary service returned HTTP ${response.status}`);
    }

    const boundary = await response.json();
    const boundaryLayer = L.geoJSON(boundary, {
      style: {
        color: "#b9cde1",
        weight: 1.5,
        opacity: 0.95,
        fillColor: "#263442",
        fillOpacity: 0.08,
      },
      attribution:
        'Myanmar boundary &copy; <a href="https://www.geoboundaries.org/">geoBoundaries</a> (source: <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>)',
      interactive: false,
    }).addTo(map);

    const bounds = boundaryLayer.getBounds();
    if (!bounds.isValid()) {
      throw new Error("the boundary data did not contain a valid map area");
    }

    map.setMaxBounds(bounds.pad(0.08));
    map.fitBounds(bounds, { padding: [26, 26], maxZoom: 6 });
    addOutsideMask(boundary);
    boundaryLayer.bringToFront();

    try {
      await loadRegionBoundaries();
    } catch (error) {
      regionBoundaryError = `Could not load Myanmar state and region boundaries: ${error.message}`;
      showStatus(regionBoundaryError);
    }

    boundaryLayer.bringToFront();
    if (regionLayer) {
      regionLayer.bringToFront();
    }

    let lastServerRefreshAt = 0;
    const refreshServerData = () => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - lastServerRefreshAt < SERVER_POLL_INTERVAL_MS
      ) {
        return;
      }
      lastServerRefreshAt = Date.now();
      loadHistory();
      loadHeatwaveForecast();
      if (!selectedHistoryTimestamp) {
        refreshWeather();
      }
    };
    refreshServerData();
    window.setInterval(refreshServerData, SERVER_POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        refreshServerData();
      }
    });
  } catch (error) {
    showStatus(`Could not load Myanmar boundary: ${error.message}`);
  }
}

async function loadRegionBoundaries() {
  const response = await fetch(REGION_BOUNDARY_URL);
  if (!response.ok) {
    throw new Error(`boundary service returned HTTP ${response.status}`);
  }

  const regions = await response.json();
  regionLayer = L.geoJSON(regions, {
    style: {
      color: "#e9c99a",
      weight: 1.1,
      opacity: 0.78,
      fillColor: NEUTRAL_COLOR,
      fillOpacity: 0.12,
    },
    className: "region-polygon",
    onEachFeature(feature, layer) {
      regionStations.set(layer, nearestCity(regionAnchor(feature, layer)));
      layer.bindTooltip("", {
        className: "region-tooltip",
        direction: "center",
        maxWidth: 320,
        sticky: true,
        opacity: 1,
      });
    },
    attribution:
      'State and region boundaries &copy; <a href="https://www.geoboundaries.org/">geoBoundaries</a>',
  }).addTo(map);

  if (regionLayer.getLayers().length === 0) {
    throw new Error("the boundary data did not contain any regions");
  }
  const regionLabelLayer = L.layerGroup().addTo(map);
  regionLayer.eachLayer((layer) => {
    const name = regionName(layer.feature);
    const label = document.createElement("span");
    label.className = "region-label-text";
    label.textContent = name;
    L.marker(regionAnchor(layer.feature, layer), {
      icon: L.divIcon({
        className: "region-label-icon",
        html: label,
        iconSize: [150, 20],
        iconAnchor: [75, 10],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 500,
    }).addTo(regionLabelLayer);
  });
  updateRegionStyles();
}

function regionName(feature) {
  return (
    feature.properties?.shapeName ||
    feature.properties?.NAME_1 ||
    "Myanmar region"
  );
}

function regionAnchor(feature, layer) {
  if (regionName(feature) === "Yangon") {
    const yangon = cities.find((city) => city.id === "yangon");
    return L.latLng(yangon.lat, yangon.lon);
  }
  return layer.getBounds().getCenter();
}

function nearestCity(center) {
  return cities.reduce((nearest, city) => {
    const latitudeDelta = city.lat - center.lat;
    const longitudeDelta =
      (city.lon - center.lng) * Math.cos((center.lat * Math.PI) / 180);
    const distance = latitudeDelta ** 2 + longitudeDelta ** 2;
    return distance < nearest.distance ? { city, distance } : nearest;
  }, { city: null, distance: Number.POSITIVE_INFINITY }).city;
}

function heatwaveStatusForForecast(data, errorMessage, departure) {
  if (
    !Number.isFinite(data?.normalMaxC) ||
    !Array.isArray(data.forecast) ||
    data.forecast.length === 0
  ) {
    return {
      key: "unavailable",
      label: errorMessage
        ? `Forecast or regional normal unavailable: ${errorMessage}`
        : "Forecast or regional normal unavailable",
    };
  }

  let maxDeparture = Number.NEGATIVE_INFINITY;
  let consecutiveWarningDays = 0;
  let previousDate = null;
  let warningIssued = false;

  for (const day of data.forecast) {
    if (typeof day.date !== "string" || !Number.isFinite(day.maxC)) {
      consecutiveWarningDays = 0;
      previousDate = null;
      continue;
    }
    const dateTimestamp = Date.parse(`${day.date}T00:00:00Z`);
    if (!Number.isFinite(dateTimestamp)) {
      consecutiveWarningDays = 0;
      previousDate = null;
      continue;
    }

    const departure = day.maxC - data.normalMaxC;
    maxDeparture = Math.max(maxDeparture, departure);
    const isConsecutiveDay =
      previousDate !== null && dateTimestamp - previousDate === 24 * 60 * 60 * 1000;
    consecutiveWarningDays =
      departure >= 5 ? (isConsecutiveDay ? consecutiveWarningDays + 1 : 1) : 0;
    if (consecutiveWarningDays >= 3) {
      warningIssued = true;
    }
    previousDate = dateTimestamp;
  }

  if (maxDeparture === Number.NEGATIVE_INFINITY) {
    return { key: "unavailable", label: "No valid forecast temperatures" };
  }

  if (warningIssued) {
    return {
      key: "warning",
      label: "Warning — forecast 5°C or more above normal for 3 consecutive days",
    };
  }
  if (!Number.isFinite(departure)) {
    return { key: "unavailable", label: "Current temperature anomaly unavailable" };
  }
  if (departure >= 4) {
    return { key: "elevated", label: "Elevated — 4°C or more above normal" };
  }
  if (departure >= 2) {
    return { key: "mild", label: "Mild — 2°C to less than 4°C above normal" };
  }
  return { key: "normal", label: "Normal — less than 2°C above normal" };
}

function updateRegionStyles() {
  if (!regionLayer) {
    return;
  }

  regionLayer.eachLayer((layer) => {
    const feature = layer.feature;
    const name =
      feature.properties?.shapeName ||
      feature.properties?.NAME_1 ||
      "Myanmar region";
    const city = regionStations.get(layer);
    const reading = city && cityReadings.get(city.id);
    const heatwave = city && cityHeatwaveData.get(city.id);
    const selectedMonth = viewingHistory
      ? myanmarYearMonth(Number(selectedHistoryTimestamp))
      : myanmarYearMonth();
    const normalMonth = selectedMonth.slice(-2).replace(/^0/, "");
    const normalTemperature =
      heatwave?.monthlyNormals?.[String(normalMonth)] ??
      (viewingHistory
        ? heatwave?.month === selectedMonth
          ? heatwave.normalMaxC
          : undefined
        : heatwave?.normalMaxC);
    const departure =
      reading && Number.isFinite(normalTemperature)
        ? reading.temperature - normalTemperature
        : null;
    const heatwaveStatus = heatwaveStatusForForecast(
      heatwave,
      city && cityHeatwaveErrors.get(city.id),
      departure,
    );
    const statusKey = heatwaveStatus.key;

    layer.setStyle({
      fillColor: HEATWAVE_STATUS_COLORS[statusKey] || NEUTRAL_COLOR,
      fillOpacity: 0.48,
    });
    const tooltip = document.createElement("div");
    tooltip.className = "region-tooltip-content";

    const title = document.createElement("strong");
    title.className = "region-tooltip-title";
    title.textContent = name;
    tooltip.append(title);

    const rows = [
      {
        label: "Recorded temp:",
        value: reading ? formatCelsius(reading.temperature) : "Unavailable",
      },
      {
        label: "Normal (average max):",
        value: Number.isFinite(normalTemperature)
          ? formatCelsius(normalTemperature)
          : "Unavailable",
      },
      {
        label: "Anomaly:",
        value: Number.isFinite(departure)
          ? `${departure >= 0 ? "+" : ""}${formatCelsius(departure)}`
          : "Unavailable",
        valueClass: Number.isFinite(departure)
          ? departure >= 0
            ? "positive"
            : "negative"
          : "",
      },
    ];

    for (const row of rows) {
      const element = document.createElement("p");
      element.className = "region-tooltip-row";

      const label = document.createElement("span");
      label.className = "region-tooltip-label";
      label.textContent = row.label;

      const value = document.createElement("span");
      value.className = `region-tooltip-value${row.valueClass ? ` ${row.valueClass}` : ""}`;
      value.textContent = row.value;

      element.append(label, value);
      tooltip.append(element);
    }

    layer.setTooltipContent(tooltip);
  });
}

function addOutsideMask(boundary) {
  const worldRing = [
    [-85, -180],
    [-85, 180],
    [85, 180],
    [85, -180],
  ];
  const countryRings = [];

  for (const feature of boundary.features || []) {
    const geometry = feature.geometry;
    if (!geometry) {
      continue;
    }

    const polygons =
      geometry.type === "Polygon"
        ? [geometry.coordinates]
        : geometry.type === "MultiPolygon"
          ? geometry.coordinates
          : [];

    for (const polygon of polygons) {
      for (const ring of polygon) {
        countryRings.push(ring.map(([longitude, latitude]) => [latitude, longitude]));
      }
    }
  }

  if (countryRings.length === 0) {
    throw new Error("the boundary data has no polygon rings to mask");
  }

  L.polygon([worldRing, ...countryRings], {
    stroke: false,
    fillColor: "#111820",
    fillOpacity: 1,
    fillRule: "evenodd",
    interactive: false,
  }).addTo(map);
}

void loadBoundary();
