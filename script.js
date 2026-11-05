"use strict";

const PROXY_URL =
  "https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/realtime";
const HISTORY_URL =
  "https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/history";
const HISTORICAL_URL =
  "https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/historical";
const BOUNDARY_URL =
  "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/9469f09/releaseData/gbOpen/MMR/ADM0/geoBoundaries-MMR-ADM0.geojson";
const REGION_BOUNDARY_URL =
  "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/9469f09/releaseData/gbOpen/MMR/ADM1/geoBoundaries-MMR-ADM1.geojson";
const TILE_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const SERVER_POLL_INTERVAL_MS = 15 * 60 * 1000;
const HISTORICAL_YEARS = 5;
const NEUTRAL_COLOR = "#7b8794";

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
let wasMobileViewport = mobileControls.matches;
mobileControls.addEventListener("change", (event) => {
  mapControls.open = !event.matches;
  wasMobileViewport = event.matches;
});
window.addEventListener("resize", () => {
  const isMobileViewport = mobileControls.matches;
  if (isMobileViewport !== wasMobileViewport) {
    mapControls.open = !isMobileViewport;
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
const cityClimatologies = new Map();
const climatologyErrors = new Map();
const regionStations = new WeakMap();
let regionLayer;
let regionBoundaryError = "";
let historyError = "";
let latestError = "";
let historyRecords = [];
let selectedHistoryTimestamp = "";
let viewingHistory = false;
let refreshSequence = 0;
let historyRequestSequence = 0;
let climatologyRequestSequence = 0;
let activeClimatologyRequestId = 0;
let climatologyPending = 0;
let climatologyFetchComplete = false;
let climatologyLoadComplete = false;
let climatologyWorkerError = "";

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
  if (
    message?.type === "climatology-result" ||
    message?.type === "climatology-error"
  ) {
    if (message.requestId !== activeClimatologyRequestId) {
      return;
    }

    const city = cities.find((item) => item.id === message.cityId);
    if (!city) {
      return;
    }

    climatologyPending = Math.max(0, climatologyPending - 1);
    if (message.type === "climatology-result") {
      cityClimatologies.set(city.id, {
        percentile: message.percentile,
        sampleCount: message.sampleCount,
      });
      climatologyErrors.delete(city.id);
    } else {
      cityClimatologies.set(city.id, { percentile: null });
      climatologyErrors.set(city.id, message.error);
    }
    if (climatologyFetchComplete && climatologyPending === 0) {
      climatologyLoadComplete = true;
    }
    updateRegionStyles();
    updateRefreshStatus();
    return;
  }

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
      humidity: message.humidity,
      heatIndex: message.heatIndex,
      color: message.color,
      alertLevel: message.alertLevel,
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
  climatologyWorkerError = event.message || "Historical weather processing failed";
  climatologyPending = 0;
  climatologyFetchComplete = true;
  climatologyLoadComplete = true;
  for (const city of cities) {
    if (!Number.isFinite(cityClimatologies.get(city.id)?.percentile)) {
      cityClimatologies.set(city.id, { percentile: null });
      climatologyErrors.set(city.id, climatologyWorkerError);
    }
  }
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
  const unavailableBaselines = climatologyLoadComplete
    ? cities.filter(
        (city) => !Number.isFinite(cityClimatologies.get(city.id)?.percentile),
      )
    : [];
  const baselineFailure = unavailableBaselines
    .map((city) => {
      const error = climatologyErrors.get(city.id);
      return error ? `${city.name}: ${error}` : "";
    })
    .find(Boolean);
  const messages = [
    regionBoundaryError,
    historyError,
    unavailableBaselines.length > 0
      ? `90th-percentile heat-index threshold unavailable for ${unavailableBaselines.length} ${unavailableBaselines.length === 1 ? "city" : "cities"}${baselineFailure ? ` · ${baselineFailure}` : ""}`
      : "",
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
    ...unavailableBaselines.map((city) => {
      const error = climatologyErrors.get(city.id);
      return `${city.name}: ${error || "no historical baseline available"}`;
    }),
    ...(unavailableCities.length > 0 && latestError ? [latestError] : []),
    ...(refreshState && unavailableCities.length > 0 ? refreshState.errors : []),
  ].join("\n");
}

function showRefreshError(message) {
  const cachedReadingsComplete = cities.every((city) => cityReadings.has(city.id));
  const statusMessage = [
    regionBoundaryError,
    historyError,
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
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(timestamp);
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

function historicalDateRange() {
  const endYear = new Date().getUTCFullYear();
  return {
    startTime: new Date(Date.UTC(endYear - HISTORICAL_YEARS, 0, 1)).toISOString(),
    endTime: new Date(Date.UTC(endYear, 0, 1)).toISOString(),
  };
}

async function fetchHistoricalWeather(city, startTime, endTime) {
  const url = new URL(HISTORICAL_URL);
  url.searchParams.set("cityId", city.id);
  url.searchParams.set("startTime", startTime);
  url.searchParams.set("endTime", endTime);

  const response = await fetch(url, { cache: "no-store" });
  const responseText = await response.text();
  let result;
  try {
    result = JSON.parse(responseText);
  } catch {
    throw new Error(`historical weather service returned invalid JSON (HTTP ${response.status})`);
  }
  if (!response.ok) {
    throw new Error(
      `historical weather service returned HTTP ${response.status}: ${result?.error || responseText}`,
    );
  }
  if (!Array.isArray(result?.points)) {
    throw new Error("historical weather service returned no data points");
  }
  return result.points;
}

async function loadClimatologies() {
  const requestId = ++climatologyRequestSequence;
  activeClimatologyRequestId = requestId;
  climatologyPending = 0;
  climatologyFetchComplete = false;
  climatologyLoadComplete = false;
  climatologyWorkerError = "";
  cityClimatologies.clear();
  climatologyErrors.clear();

  const { startTime, endTime } = historicalDateRange();
  for (let index = 0; index < cities.length; index += 1) {
    const city = cities[index];
    if (climatologyWorkerError) {
      cityClimatologies.set(city.id, { percentile: null });
      climatologyErrors.set(city.id, climatologyWorkerError);
      continue;
    }
    if (index > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, 1100));
    }

    try {
      const points = await fetchHistoricalWeather(city, startTime, endTime);
      if (climatologyWorkerError) {
        continue;
      }
      climatologyPending += 1;
      worker.postMessage({
        type: "process-climatology",
        requestId,
        cityId: city.id,
        points,
      });
    } catch (error) {
      cityClimatologies.set(city.id, { percentile: null });
      climatologyErrors.set(city.id, error.message);
      updateRegionStyles();
      updateRefreshStatus();
    }
  }

  climatologyFetchComplete = true;
  climatologyLoadComplete = climatologyPending === 0;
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
  historyRange.max = String(historyRecords.length);
  historyRange.disabled = historyRecords.length === 0;
  if (!selectedHistoryTimestamp) {
    historyRange.value = String(historyRecords.length);
    historyTimeElement.textContent =
      historyRecords.length === 0
        ? "No saved history yet; the first record is saved after the next hourly collection."
        : "Latest available";
    return;
  }

  const selectedIndex = historyRecords.findIndex(
    (record) => String(record.capturedAt) === selectedHistoryTimestamp,
  );
  if (selectedIndex < 0) {
    selectedHistoryTimestamp = "";
    historyRange.value = String(historyRecords.length);
    historyTimeElement.textContent = "Latest available";
    return;
  }
  historyRange.value = String(selectedIndex);
  historyTimeElement.textContent = formatObservationTime(historyRecords[selectedIndex].capturedAt);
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
    historyRecords = Array.isArray(result.records) ? result.records : [];
    historyError = "";
    const selectionExpired =
      selectedHistoryTimestamp &&
      !historyRecords.some((record) => String(record.capturedAt) === selectedHistoryTimestamp);
    if (selectionExpired) {
      selectedHistoryTimestamp = "";
    }
    renderHistoryOptions();
    if (selectionExpired) {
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
  const requestId = ++historyRequestSequence;
  try {
    const response = await fetch(`${HISTORY_URL}?at=${encodeURIComponent(timestamp)}`, {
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
          values: { temperature: reading.temperature, humidity: reading.humidity },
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
  const selectedIndex = Number(historyRange.value);
  if (selectedIndex >= historyRecords.length) {
    selectedHistoryTimestamp = "";
    historyRequestSequence += 1;
    historyError = "";
    historyTimeElement.textContent = "Latest available";
    refreshWeather();
    return;
  }

  const record = historyRecords[selectedIndex];
  selectedHistoryTimestamp = String(record.capturedAt);
  historyTimeElement.textContent = formatObservationTime(record.capturedAt);
  showHistoryRecord(selectedHistoryTimestamp);
});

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

    refreshWeather();
    loadHistory();
    window.setInterval(() => {
      loadHistory();
      if (!selectedHistoryTimestamp) {
        refreshWeather();
      }
    }, SERVER_POLL_INTERVAL_MS);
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
    const climatology = city && cityClimatologies.get(city.id);
    const threshold = climatology?.percentile;
    const thresholdText = Number.isFinite(threshold)
      ? `${threshold.toFixed(1)}°F`
      : climatologyLoadComplete
        ? "Unavailable"
        : "Calculating";
    const heatwaveStatus =
      !reading || reading.heatIndex === null
        ? "Unavailable"
        : !climatologyLoadComplete && !Number.isFinite(threshold)
          ? "Calculating"
          : !Number.isFinite(threshold)
            ? "Unavailable"
            : reading.heatIndex >= threshold
              ? "Heatwave threshold exceeded"
              : "Below heatwave threshold";

    layer.setStyle({
      fillColor: reading?.color || NEUTRAL_COLOR,
      fillOpacity: reading ? 0.42 : 0.12,
    });
    const tooltip = document.createElement("div");
    tooltip.className = "region-tooltip-content";

    const title = document.createElement("strong");
    title.className = "region-tooltip-title";
    title.textContent = name;
    tooltip.append(title);

    const station = document.createElement("p");
    station.className = "region-tooltip-station";
    station.textContent = `Nearest station: ${city?.name || "unavailable"}`;
    tooltip.append(station);

    const heatIndex = document.createElement("p");
    heatIndex.className = "region-tooltip-heat-index";
    heatIndex.textContent = `Heat Index: ${reading?.heatIndex === null || !reading ? "Unavailable" : `${reading.heatIndex.toFixed(1)}°F`}`;
    tooltip.append(heatIndex);

    const thresholdRow = document.createElement("p");
    thresholdRow.className = "region-tooltip-threshold";
    thresholdRow.textContent = `90th-percentile Heat Index threshold (Fahrenheit): ${thresholdText}`;
    tooltip.append(thresholdRow);

    const status = document.createElement("p");
    status.className = "region-tooltip-status";
    status.textContent = heatwaveStatus;
    tooltip.append(status);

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

void loadClimatologies();
void loadBoundary();
