"use strict";

const ALLOWED_LOCATIONS = new Set([
  "16.8661,96.1951",
  "19.7633,96.0785",
  "21.9588,96.0891",
  "20.7892,97.0378",
  "25.3833,97.4",
  "20.1462,92.8984",
  "14.0823,98.1943",
  "16.4905,97.6283",
  "17.336,96.4797",
  "16.7792,94.7321",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/weather/realtime") {
      return handleWeatherRequest(request, env);
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleWeatherRequest(request, env) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
  }

  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 2048) {
    return jsonResponse({ error: "Request body is too large" }, 413);
  }

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return jsonResponse({ error: "Content-Type must be application/json" }, 415);
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON" }, 400);
  }

  if (
    typeof payload?.location !== "string" ||
    !ALLOWED_LOCATIONS.has(payload.location)
  ) {
    return jsonResponse({ error: "Location is not a supported Myanmar city" }, 400);
  }

  if (!env.TOMORROW_API_KEY) {
    return jsonResponse({ error: "Weather service is not configured" }, 503);
  }

  const upstreamUrl = new URL("https://api.tomorrow.io/v4/weather/realtime");
  upstreamUrl.searchParams.set("location", payload.location);
  upstreamUrl.searchParams.set("units", "metric");
  upstreamUrl.searchParams.set("fields", "temperature,humidity");
  upstreamUrl.searchParams.set("apikey", env.TOMORROW_API_KEY);

  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      headers: { Accept: "application/json" },
    });
  } catch {
    return jsonResponse({ error: "Weather provider could not be reached" }, 502);
  }

  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": upstream.headers.get("content-type") || "application/json",
    },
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
