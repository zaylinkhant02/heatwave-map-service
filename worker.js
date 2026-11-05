"use strict";

const WEATHER_ENDPOINT = "/api/weather/realtime";
const HISTORY_ENDPOINT = "/api/weather/history";
const HEATWAVE_ENDPOINT = "/api/weather/heatwave";
const WEATHER_SNAPSHOT_NAME = "myanmar-weather";
const ALLOWED_ORIGINS = new Set([
  "https://myanmar-heatwaves-map.vercel.app",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
  "http://localhost:8765",
  "http://127.0.0.1:8765",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const origin = request.headers.get("Origin");

    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Origin is not allowed" }, 403);
    }

    if (
      pathname !== WEATHER_ENDPOINT &&
      pathname !== HISTORY_ENDPOINT &&
      pathname !== HEATWAVE_ENDPOINT
    ) {
      return withCors(
        jsonResponse(
          {
            error: "Not found",
            endpoints: [
              WEATHER_ENDPOINT,
              HISTORY_ENDPOINT,
              HEATWAVE_ENDPOINT,
            ],
          },
          404,
        ),
        origin,
      );
    }

    if (request.method === "OPTIONS") {
      return withCors(
        new Response(null, {
          status: 204,
          headers: {
            Allow: "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Max-Age": "86400",
          },
        }),
        origin,
      );
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return withCors(
        jsonResponse(
          { error: "Method not allowed", allowedMethods: ["GET", "HEAD", "OPTIONS"] },
          405,
          { Allow: "GET, HEAD, OPTIONS" },
        ),
        origin,
      );
    }

    const cacheId = env.WEATHER_CACHE.idFromName(WEATHER_SNAPSHOT_NAME);
    const cache = env.WEATHER_CACHE.get(cacheId);
    const resource =
      pathname === HISTORY_ENDPOINT
        ? "history"
        : pathname === HEATWAVE_ENDPOINT
          ? "heatwave"
          : "snapshot";
    const response = await cache.fetch(`https://weather-cache/${resource}${url.search}`);
    return withCors(response, origin);
  },

  async scheduled(_event, env, ctx) {
    const cacheId = env.WEATHER_CACHE.idFromName(WEATHER_SNAPSHOT_NAME);
    const cache = env.WEATHER_CACHE.get(cacheId);
    ctx.waitUntil(
      cache.fetch("https://weather-cache/refresh", { method: "POST" }),
    );
  },
};

export class WeatherCache {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.refreshPromise = null;
    this.heatwavePromise = null;
  }

  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/heatwave") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
      }

      const { month } = currentMyanmarMonth();
      const cacheKey = "heatwave:snapshot:v3";
      const cached = await this.ctx.storage.get(cacheKey);
      const cacheTtl =
        cached?.errors?.length > 0
          ? HEATWAVE_ERROR_CACHE_TTL_MS
          : HEATWAVE_CACHE_TTL_MS;
      if (
        cached?.month === month &&
        Date.now() - cached.fetchedAt < cacheTtl
      ) {
        return jsonResponse(cached, 200);
      }

      if (!this.heatwavePromise) {
        this.heatwavePromise = fetchHeatwaveSnapshot(this.ctx.storage)
          .then(async (snapshot) => {
            await this.ctx.storage.put(cacheKey, snapshot);
            return snapshot;
          })
          .finally(() => {
            this.heatwavePromise = null;
          });
      }

      try {
        return jsonResponse(await this.heatwavePromise, 200);
      } catch (error) {
        return jsonResponse(
          { error: `Could not load forecast and regional normals: ${error.message}` },
          502,
        );
      }
    }

    if (pathname === "/history") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
      }
      const selectedTimestamp = new URL(request.url).searchParams.get("at");
      if (selectedTimestamp !== null) {
        const timestamp = normalizeHistoryTimestamp(selectedTimestamp);
        if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
          return jsonResponse({ error: "Invalid history timestamp" }, 400);
        }
        const record = await this.ctx.storage.get(`history:${timestamp}`);
        return record
          ? jsonResponse({ ...record, capturedAt: timestamp }, 200)
          : jsonResponse({ error: "Historical reading not found" }, 404);
      }

      const history = await listHistory(this.ctx.storage);
      const sortedHistory = [...history.entries()]
        .flatMap(([key, record]) => {
          const keyTimestamp = Number(key.slice("history:".length));
          const capturedAt = normalizeHistoryTimestamp(record?.capturedAt) ?? keyTimestamp;
          return Number.isSafeInteger(capturedAt) && capturedAt > 0
            ? [{ ...record, capturedAt }]
            : [];
        })
        .sort((left, right) => left.capturedAt - right.capturedAt);
      return jsonResponse(
        { records: sortedHistory.map((record) => ({ capturedAt: record.capturedAt })) },
        200,
      );
    }

    if (pathname === "/refresh") {
      if (request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
      }

      const [snapshot, lastAttemptAt] = await Promise.all([
        this.ctx.storage.get("snapshot"),
        this.ctx.storage.get("lastAttemptAt"),
      ]);
      if (this.refreshPromise) {
        return jsonResponse(await this.refreshPromise, 200);
      }
      if (Date.now() - (lastAttemptAt || 0) < REFRESH_INTERVAL_MS - 60_000) {
        return snapshot
          ? jsonResponse(snapshot, 200)
          : jsonResponse(
              { error: "Weather snapshot is being prepared; try again shortly" },
              503,
              { "Retry-After": "30" },
            );
      }

      return jsonResponse(await this.refresh(snapshot), 200);
    }

    if (pathname !== "/snapshot") {
      return jsonResponse({ error: "Not found" }, 404);
    }

    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
    }

    const snapshot = await this.ctx.storage.get("snapshot");

    if (snapshot) {
      return jsonResponse(snapshot, 200);
    }

    if (this.refreshPromise) {
      return jsonResponse(await this.refreshPromise, 200);
    }

    return jsonResponse(
      { error: "No weather snapshot is available yet; the next scheduled collection will populate it" },
      503,
      { "Retry-After": "3600" },
    );
  }

  refresh(previousSnapshot) {
    if (!this.refreshPromise) {
      this.refreshPromise = this.fetchSnapshot(previousSnapshot).finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  async fetchSnapshot(previousSnapshot) {
    const lastAttemptAt = Date.now();
    await this.ctx.storage.put("lastAttemptAt", lastAttemptAt);

    const cities = previousSnapshot?.cities ? { ...previousSnapshot.cities } : {};
    const errors = [];
    const freshReadings = {};

    if (!this.env.TOMORROW_API_KEY) {
      return this.saveSnapshot({
        updatedAt: latestObservationTime(cities),
        attemptedAt: lastAttemptAt,
        cities,
        errors: ["Weather service is not configured on the Cloudflare Worker."],
      });
    }

    for (let index = 0; index < WEATHER_CITIES.length; index += 1) {
      if (index > 0) {
        await delay(1100);
      }

      const city = WEATHER_CITIES[index];
      try {
        const upstream = await fetchWeather(city, this.env.TOMORROW_API_KEY);
        const body = await upstream.text();

        if (!upstream.ok) {
          throw new Error(
            describeUpstreamError(upstream.status, body, this.env.TOMORROW_API_KEY),
          );
        }

        const payload = JSON.parse(body);
        const values = payload?.data?.values;
        const rawTemperature = values?.temperature;
        const temperature = Number(rawTemperature);
        if (
          (typeof rawTemperature !== "number" && typeof rawTemperature !== "string") ||
          String(rawTemperature).trim() === "" ||
          !Number.isFinite(temperature)
        ) {
          throw new Error("Tomorrow.io response did not contain a valid temperature");
        }

        cities[city.id] = payload;
        freshReadings[city.id] = {
          temperature,
          observedAt: payload?.data?.time || null,
        };
      } catch (error) {
        errors.push({ cityId: city.id, message: error.message });
      }
    }

    const snapshot = {
      updatedAt: latestObservationTime(cities),
      attemptedAt: lastAttemptAt,
      cities,
      errors,
    };
    await this.saveSnapshot(snapshot);

    if (Object.keys(freshReadings).length > 0) {
      const history = await listHistory(this.ctx.storage);
      const earliestRetainedAt = lastAttemptAt - HISTORY_RETENTION_MS;
      await this.ctx.storage.put(`history:${lastAttemptAt}`, {
        capturedAt: lastAttemptAt,
        cities: freshReadings,
      });

      const currentHistory = [...history.entries()];
      const retainedHistory = [
        ...currentHistory
          .filter(([, record]) => record.capturedAt >= earliestRetainedAt)
          .sort((left, right) => left[1].capturedAt - right[1].capturedAt),
        [`history:${lastAttemptAt}`, { capturedAt: lastAttemptAt }],
      ];
      const expiredKeys = currentHistory
        .filter(([, record]) => record.capturedAt < earliestRetainedAt)
        .map(([key]) => key);
      const excessKeys = retainedHistory
        .slice(0, -MAX_HISTORY_RECORDS)
        .map(([key]) => key);
      await this.ctx.storage.delete([...expiredKeys, ...excessKeys]);
    }

    return snapshot;
  }

  async saveSnapshot(snapshot) {
    await this.ctx.storage.put("snapshot", snapshot);
    return snapshot;
  }
}

async function listHistory(storage) {
  const entries = [];
  let startAfter;
  while (true) {
    const options = { prefix: "history:", limit: 1000 };
    if (startAfter) {
      options.startAfter = startAfter;
    }
    const page = await storage.list(options);
    entries.push(...page.entries());
    if (page.size < 1000) {
      return new Map(entries);
    }
    startAfter = entries[entries.length - 1][0];
  }
}

function describeUpstreamError(status, body, apiKey) {
  let detail = "";
  try {
    const payload = JSON.parse(body);
    const error = payload?.error;
    detail =
      (typeof error === "string" && error) ||
      error?.message ||
      payload?.message ||
      payload?.detail ||
      "";
    const code = error?.code || payload?.code;
    if (code && detail) {
      detail = `${code}: ${detail}`;
    } else if (code) {
      detail = String(code);
    }
  } catch {
    detail = body.trim();
  }

  if (apiKey) {
    detail = detail.replaceAll(apiKey, "[redacted]");
  }
  detail = detail.replace(/([?&]apikey=)[^&\s]+/gi, "$1[redacted]").slice(0, 240);

  if (status === 403) {
    const advice =
      "Check the Worker TOMORROW_API_KEY and Tomorrow.io realtime API access.";
    return `Tomorrow.io HTTP 403${detail ? `: ${detail}` : ""}. ${advice}`;
  }
  return `Tomorrow.io HTTP ${status}${detail ? `: ${detail}` : ""}`;
}

function latestObservationTime(cities) {
  return Object.values(cities).reduce((latest, payload) => {
    const observedAt = Date.parse(payload?.data?.time || "");
    return Number.isFinite(observedAt) ? Math.max(latest, observedAt) : latest;
  }, 0) || null;
}

function normalizeHistoryTimestamp(value) {
  const timestamp =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : null;
}

const REFRESH_INTERVAL_MS = 60 * 60 * 1000;
const HISTORY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_RECORDS = 90 * 24;
const HISTORICAL_YEARS = 5;
const HEATWAVE_CACHE_TTL_MS = 60 * 60 * 1000;
const HEATWAVE_ERROR_CACHE_TTL_MS = 30 * 60 * 1000;
const MONTHLY_NORMAL_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const WEATHER_CITIES = [
  { id: "yangon", lat: 16.8661, lon: 96.1951 },
  { id: "naypyidaw", lat: 19.7633, lon: 96.0785 },
  { id: "mandalay", lat: 21.9588, lon: 96.0891 },
  { id: "taunggyi", lat: 20.7892, lon: 97.0378 },
  { id: "myitkyina", lat: 25.3833, lon: 97.4 },
  { id: "sittwe", lat: 20.1462, lon: 92.8984 },
  { id: "dawei", lat: 14.0823, lon: 98.1943 },
  { id: "mawlamyine", lat: 16.4905, lon: 97.6283 },
  { id: "bago", lat: 17.336, lon: 96.4797 },
  { id: "pathein", lat: 16.7792, lon: 94.7321 },
];

async function fetchWeather(city, apiKey) {
  const url = new URL("https://api.tomorrow.io/v4/weather/realtime");
  url.searchParams.set("location", `${city.lat},${city.lon}`);
  url.searchParams.set("units", "metric");
  url.searchParams.set("fields", "temperature");
  url.searchParams.set("apikey", apiKey);

  return fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
}

function currentMyanmarMonth() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Yangon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const valueFor = (type) => parts.find((part) => part.type === type)?.value;
  const year = Number(valueFor("year"));
  const monthNumber = Number(valueFor("month"));
  return {
    year,
    monthNumber,
    month: `${year}-${String(monthNumber).padStart(2, "0")}`,
  };
}

async function fetchHeatwaveSnapshot(storage) {
  const { year, monthNumber, month } = currentMyanmarMonth();
  const [forecastResult, normalResult] = await Promise.all([
    fetchDailyForecasts(WEATHER_CITIES),
    fetchMonthlyNormals(WEATHER_CITIES, year, storage),
  ]);
  const errors = [];
  const cityEntries = WEATHER_CITIES.map((city) => {
    const forecast = forecastResult.values.get(city.id);
    const normals = normalResult.values.get(city.id);
    const error =
      forecastResult.errors.get(city.id) || normalResult.errors.get(city.id);
    const normalMaxC = normals?.monthlyNormals[String(monthNumber)];
    if (error || !forecast || !Number.isFinite(normalMaxC)) {
      errors.push({
        cityId: city.id,
        message:
          error ||
          "Open-Meteo archive returned no valid temperatures for this month",
      });
      return [city.id, null];
    }
    return [
      city.id,
      { forecast, normalMaxC, monthlyNormals: normals.monthlyNormals },
    ];
  });
  return {
    month,
    fetchedAt: Date.now(),
    referenceYears: { start: year - HISTORICAL_YEARS, end: year - 1 },
    cities: Object.fromEntries(cityEntries),
    errors,
  };
}

async function fetchDailyForecasts(cities) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", cities.map((city) => city.lat).join(","));
  url.searchParams.set("longitude", cities.map((city) => city.lon).join(","));
  url.searchParams.set("daily", "temperature_2m_max");
  url.searchParams.set("temperature_unit", "celsius");
  url.searchParams.set("forecast_days", "7");
  url.searchParams.set("timezone", "Asia/Yangon");

  let payloads;
  try {
    const payload = await fetchOpenMeteoJson(url, "forecast");
    payloads = locationPayloads(payload, cities.length, "forecast");
  } catch (error) {
    return {
      values: new Map(),
      errors: new Map(cities.map((city) => [city.id, error.message])),
    };
  }

  const values = new Map();
  const errors = new Map();
  cities.forEach((city, index) => {
    try {
      values.set(city.id, parseDailyForecast(payloads[index]));
    } catch (error) {
      errors.set(city.id, error.message);
    }
  });
  return { values, errors };
}

function locationPayloads(payload, expectedCount, source) {
  const payloads =
    expectedCount === 1 && !Array.isArray(payload) ? [payload] : payload;
  if (!Array.isArray(payloads) || payloads.length !== expectedCount) {
    throw new Error(
      `Open-Meteo ${source} did not return data for every requested location`,
    );
  }
  return payloads;
}

function parseDailyForecast(payload) {
  const daily = payload?.daily;
  if (
    !Array.isArray(daily?.time) ||
    !Array.isArray(daily?.temperature_2m_max) ||
    daily.time.length !== daily.temperature_2m_max.length
  ) {
    throw new Error("Open-Meteo forecast did not include daily maximum temperatures");
  }

  const forecast = daily.time.flatMap((date, index) => {
    const maxC = daily.temperature_2m_max[index];
    return typeof date === "string" && Number.isFinite(maxC) ? [{ date, maxC }] : [];
  });
  if (forecast.length === 0) {
    throw new Error("Open-Meteo returned no valid daily maximum forecasts");
  }
  return forecast;
}

async function fetchMonthlyNormals(cities, year, storage) {
  const cacheEntries = await Promise.all(
    cities.map(async (city) => [
      city,
      await storage.get(`heatwave-normals:${city.id}:${year}`),
    ]),
  );
  const values = new Map();
  const errors = new Map();
  const missingCities = [];

  for (const [city, cached] of cacheEntries) {
    const hasCompleteNormals =
      cached?.monthlyNormals &&
      Array.from({ length: 12 }, (_, index) =>
        Number.isFinite(cached.monthlyNormals[String(index + 1)]),
      ).every(Boolean);
    if (
      hasCompleteNormals &&
      Date.now() - cached.fetchedAt < MONTHLY_NORMAL_CACHE_TTL_MS
    ) {
      values.set(city.id, cached);
      continue;
    }
    missingCities.push({ city, cached });
  }

  if (missingCities.length === 0) {
    return { values, errors };
  }

  const startYear = year - HISTORICAL_YEARS;
  const endYear = year - 1;
  const url = new URL("https://archive-api.open-meteo.com/v1/archive");
  url.searchParams.set(
    "latitude",
    missingCities.map(({ city }) => city.lat).join(","),
  );
  url.searchParams.set(
    "longitude",
    missingCities.map(({ city }) => city.lon).join(","),
  );
  url.searchParams.set("start_date", `${startYear}-01-01`);
  url.searchParams.set("end_date", `${endYear}-12-31`);
  url.searchParams.set("daily", "temperature_2m_max");
  url.searchParams.set("temperature_unit", "celsius");
  url.searchParams.set("timezone", "Asia/Yangon");

  let payloads;
  try {
    const payload = await fetchOpenMeteoJson(url, "archive");
    payloads = locationPayloads(payload, missingCities.length, "archive");
  } catch (error) {
    for (const { city, cached } of missingCities) {
      if (cached?.monthlyNormals) {
        values.set(city.id, cached);
      } else {
        errors.set(city.id, error.message);
      }
    }
    return { values, errors };
  }

  await Promise.all(
    missingCities.map(async ({ city, cached }, index) => {
      try {
        const normals = parseMonthlyNormals(payloads[index]);
        const result = { monthlyNormals: normals, fetchedAt: Date.now() };
        await storage.put(`heatwave-normals:${city.id}:${year}`, result);
        values.set(city.id, result);
      } catch (error) {
        if (cached?.monthlyNormals) {
          values.set(city.id, cached);
        } else {
          errors.set(city.id, error.message);
        }
      }
    }),
  );
  return { values, errors };
}

function parseMonthlyNormals(payload) {
  const daily = payload?.daily;
  if (
    !Array.isArray(daily?.time) ||
    !Array.isArray(daily?.temperature_2m_max) ||
    daily.time.length !== daily.temperature_2m_max.length
  ) {
    throw new Error("Open-Meteo archive did not include daily maximum temperatures");
  }

  const monthlyTotals = Array(12).fill(0);
  const monthlySampleCounts = Array(12).fill(0);
  daily.temperature_2m_max.forEach((maxC, index) => {
    const date = daily.time[index];
    const monthNumber = typeof date === "string" ? Number(date.slice(5, 7)) : NaN;
    if (
      Number.isInteger(monthNumber) &&
      monthNumber >= 1 &&
      monthNumber <= 12 &&
      Number.isFinite(maxC)
    ) {
      monthlyTotals[monthNumber - 1] += maxC;
      monthlySampleCounts[monthNumber - 1] += 1;
    }
  });

  const monthlyNormals = {};
  for (let monthNumber = 1; monthNumber <= 12; monthNumber += 1) {
    const sampleCount = monthlySampleCounts[monthNumber - 1];
    if (sampleCount > 0) {
      monthlyNormals[String(monthNumber)] =
        monthlyTotals[monthNumber - 1] / sampleCount;
    }
  }
  if (
    !Array.from({ length: 12 }, (_, index) =>
      Number.isFinite(monthlyNormals[String(index + 1)]),
    ).every(Boolean)
  ) {
    throw new Error("Open-Meteo archive returned incomplete monthly temperatures");
  }
  return monthlyNormals;
}

async function fetchOpenMeteoJson(url, source) {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const body = await response.text();
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        const error = new Error(
          `Open-Meteo returned invalid ${source} data (HTTP ${response.status})`,
        );
        error.retryable = false;
        throw error;
      }
      if (response.ok) {
        return payload;
      }

      const detail = payload?.reason || payload?.error || body.trim();
      const error = new Error(
        `Open-Meteo ${source} HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      );
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    } catch (error) {
      if (error.retryable === false || attempt === maxAttempts) {
        throw new Error(`Open-Meteo ${source} request failed: ${error.message}`);
      }
      await delay(attempt * 500);
    }
  }
  throw new Error(`Open-Meteo ${source} request failed after ${maxAttempts} attempts`);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function withCors(response, origin) {
  if (!origin) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.append("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(body, status, additionalHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      ...additionalHeaders,
    },
  });
}
