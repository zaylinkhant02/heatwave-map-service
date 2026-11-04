"use strict";

const WEATHER_ENDPOINT = "/api/weather/realtime";
const ALLOWED_ORIGINS = new Set([
  "https://myanmar-heatwaves-map.vercel.app",
]);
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
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const origin = request.headers.get("Origin");

    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Origin is not allowed" }, 403);
    }

    if (pathname !== WEATHER_ENDPOINT) {
      return withCors(
        jsonResponse({ error: "Not found", endpoint: WEATHER_ENDPOINT }, 404),
        origin,
      );
    }

    if (request.method === "OPTIONS") {
      return withCors(
        new Response(null, {
          status: 204,
          headers: {
            Allow: "GET, HEAD, POST, OPTIONS",
            "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Max-Age": "86400",
          },
        }),
        origin,
      );
    }

    const response = await handleWeatherRequest(request, env);
    return withCors(response, origin);
  },
};

async function handleWeatherRequest(request, env) {
  if (request.method === "GET" || request.method === "HEAD") {
    return jsonResponse(
      {
        service: "Myanmar heat map weather proxy",
        method: "POST",
        endpoint: WEATHER_ENDPOINT,
        body: { location: "latitude,longitude" },
      },
      200,
      { Allow: "GET, HEAD, POST, OPTIONS" },
    );
  }

  if (request.method !== "POST") {
    return jsonResponse(
      { error: "Method not allowed", allowedMethods: ["GET", "HEAD", "POST", "OPTIONS"] },
      405,
      { Allow: "GET, HEAD, POST, OPTIONS" },
    );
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
      method: "GET",
      headers: { Accept: "application/json" },
    });
  } catch {
    return jsonResponse({ error: "Weather provider could not be reached" }, 502);
  }

  const upstreamBody = await upstream.text();
  if (!upstream.ok) {
    return jsonResponse(
      {
        error: "Tomorrow.io rejected the weather request",
        upstreamStatus: upstream.status,
        details: upstreamBody.slice(0, 500),
      },
      502,
    );
  }

  return new Response(upstreamBody, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": upstream.headers.get("content-type") || "application/json",
    },
  });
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
