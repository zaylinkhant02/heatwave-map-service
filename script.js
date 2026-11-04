"use strict";

const API_KEY = ""; // Deliberately blank: configure the Tomorrow.io key on the proxy server.
// The proxy accepts { location, fields, units } and returns Tomorrow.io realtime JSON.
const PROXY_URL =
  "https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/realtime";
const BOUNDARY_URL =
  "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/9469f09/releaseData/gbOpen/MMR/ADM0/geoBoundaries-MMR-ADM0.geojson";
const TILE_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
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

if (typeof L === "undefined") {
  statusElement.textContent = "The map library could not be loaded. Check your internet connection.";
  throw new Error("Leaflet did not load.");
}

const map = L.map(mapElement, {
  zoomControl: true,
  attributionControl: true,
  minZoom: 5,
  maxZoom: 13,
  maxBoundsViscosity: 1,
}).setView([21, 96], 5);

L.tileLayer(TILE_URL, {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const markers = new Map();
for (const city of cities) {
  const marker = L.circleMarker([city.lat, city.lon], {
    radius: 8,
    color: "#f5f8fb",
    weight: 2,
    fillColor: NEUTRAL_COLOR,
    fillOpacity: 1,
    className: "city-marker",
  }).addTo(map);
  marker.bindTooltip(`${city.name}: waiting for data`, {
    className: "city-tooltip",
    direction: "top",
    offset: [0, -7],
  });
  markers.set(city.id, marker);
}

let worker;
try {
  worker = new Worker("./workers.js");
} catch (error) {
  statusElement.textContent = "Weather processing could not start. Open this site through a local web server.";
  throw error;
}

let refreshState = null;

worker.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || !refreshState || message.refreshId !== refreshState.id) {
    return;
  }

  const marker = markers.get(message.cityId);
  const city = cities.find((item) => item.id === message.cityId);
  if (!marker || !city) {
    return;
  }

  if (message.type === "result") {
    const temperatureText = `${message.temperature.toFixed(1)}°C`;
    marker.setStyle({ fillColor: message.color });
    marker.setTooltipContent(`${city.name}: ${temperatureText}`);
    refreshState.successes += 1;
  } else {
    marker.setStyle({ fillColor: NEUTRAL_COLOR });
    marker.setTooltipContent(`${city.name}: data unavailable`);
    refreshState.errors.push(`${city.name}: ${message.error}`);
  }
  finishCityRequest();
});

worker.addEventListener("error", (event) => {
  event.preventDefault();
  statusElement.textContent = `Weather worker error: ${event.message || "unknown error"}`;
  if (refreshState) {
    refreshState.errors.push("Weather data processing failed");
    refreshState.completed = cities.length;
    updateRefreshStatus();
  }
});

function finishCityRequest() {
  refreshState.completed += 1;
  if (refreshState.completed === cities.length) {
    updateRefreshStatus();
  } else {
    statusElement.textContent = `Loading weather data (${refreshState.completed}/${cities.length})…`;
  }
}

function updateRefreshStatus() {
  if (refreshState.errors.length === 0) {
    statusElement.textContent = `Updated ${refreshState.successes} Myanmar cities.`;
    return;
  }

  const failureText = refreshState.errors.slice(0, 2).join("; ");
  const remaining = refreshState.errors.length - 2;
  const suffix = remaining > 0 ? `; and ${remaining} more error(s)` : "";
  statusElement.textContent =
    `${refreshState.successes}/${cities.length} cities updated. ${failureText}${suffix}`;
}

async function fetchCityWeather(city, state) {
  try {
    // The proxy accepts this payload and forwards it to Tomorrow.io using its server-side key.
    const response = await fetch(PROXY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        location: `${city.lat},${city.lon}`,
        fields: ["temperature", "humidity"],
        units: "metric",
      }),
    });

    const responseText = await response.text();
    if (!response.ok) {
      let detail = responseText;
      try {
        const errorPayload = JSON.parse(responseText);
        if (errorPayload.upstreamStatus) {
          detail = `Tomorrow.io HTTP ${errorPayload.upstreamStatus}`;
        } else {
          detail = errorPayload.error || responseText;
        }
      } catch {
        detail = responseText;
      }
      throw new Error(`proxy returned HTTP ${response.status}: ${detail}`);
    }

    worker.postMessage({
      type: "process-weather",
      refreshId: state.id,
      cityId: city.id,
      responseText,
    });
  } catch (error) {
    if (refreshState !== state) {
      return;
    }

    const marker = markers.get(city.id);
    marker.setStyle({ fillColor: NEUTRAL_COLOR });
    marker.setTooltipContent(`${city.name}: data unavailable`);
    state.errors.push(`${city.name}: ${error.message}`);
    finishCityRequest();
  }
}

function refreshWeather() {
  const state = {
    id: Date.now(),
    completed: 0,
    successes: 0,
    errors: [],
  };
  refreshState = state;
  statusElement.textContent = `Loading weather data (0/${cities.length})…`;

  for (const city of cities) {
    void fetchCityWeather(city, state);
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

    map.setMaxBounds(bounds);
    map.fitBounds(bounds, { padding: [18, 18] });
    addOutsideMask(boundary);
    boundaryLayer.bringToFront();
    for (const marker of markers.values()) {
      marker.bringToFront();
    }

    statusElement.textContent = "Myanmar boundary loaded. Connecting to weather service…";
    refreshWeather();
    window.setInterval(refreshWeather, REFRESH_INTERVAL_MS);
  } catch (error) {
    statusElement.textContent = `Could not load Myanmar boundary: ${error.message}`;
  }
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
