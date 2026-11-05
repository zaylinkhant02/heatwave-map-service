"use strict";

const WEATHER_ENDPOINT = "/api/weather/realtime";
const HISTORY_ENDPOINT = "/api/weather/history";
const WEATHER_SNAPSHOT_NAME = "myanmar-weather";
const ALLOWED_ORIGINS = new Set([
  "https://myanmar-heatwaves-map.vercel.app",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const origin = request.headers.get("Origin");

    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Origin is not allowed" }, 403);
    }

    if (pathname !== WEATHER_ENDPOINT && pathname !== HISTORY_ENDPOINT) {
      return withCors(
        jsonResponse({ error: "Not found", endpoints: [WEATHER_ENDPOINT, HISTORY_ENDPOINT] }, 404),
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
    const resource = pathname === HISTORY_ENDPOINT ? "history" : "snapshot";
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
  }

  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/history") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
      }
      const selectedTimestamp = new URL(request.url).searchParams.get("at");
      if (selectedTimestamp !== null) {
        const timestamp = Number(selectedTimestamp);
        if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
          return jsonResponse({ error: "Invalid history timestamp" }, 400);
        }
        const record = await this.ctx.storage.get(`history:${timestamp}`);
        return record
          ? jsonResponse(record, 200)
          : jsonResponse({ error: "Historical reading not found" }, 404);
      }

      const history = await listHistory(this.ctx.storage);
      const sortedHistory = [...history.values()].sort(
        (left, right) => left.capturedAt - right.capturedAt,
      );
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
        const temperature = Number(payload?.data?.values?.temperature);
        if (!Number.isFinite(temperature)) {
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
      "Check the Worker TOMORROW_API_KEY and Tomorrow.io account/API access.";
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

const REFRESH_INTERVAL_MS = 60 * 60 * 1000;
const HISTORY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_RECORDS = 90 * 24;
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
  url.searchParams.set("fields", "temperature,humidity");
  url.searchParams.set("apikey", apiKey);

  return fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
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
