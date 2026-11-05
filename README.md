# heatwave-map-service

Myanmar heat map frontend hosted on Vercel, with a separate Cloudflare Worker
for weather API requests.

Set the Tomorrow.io credential as a Worker secret, then deploy the API Worker:

```sh
npx wrangler secret put TOMORROW_API_KEY
npx wrangler deploy
```

The Cloudflare Worker is API-only; it does not serve the website. It stores one
shared weather snapshot in a Durable Object and refreshes it at most once per
hour. Ten city requests are sent sequentially, at least 1.1 seconds apart;
visitors read the same snapshot without consuming more Tomorrow.io requests.
The first request after deployment or an hourly expiry performs the refresh.
The map displays observation times from Tomorrow.io's `data.time` for the
readings it has; it does not substitute the Worker refresh time for a
measurement time. Failed refreshes retain any previously cached city readings
and keep showing those readings' original times without surfacing an upstream
refresh warning when cached data is available for every city. Missing city
readings continue to show an error.

The Vercel frontend calls
`https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/realtime`
directly. Keep `PROXY_URL` in `script.js` in sync if the Worker URL changes.
Deploy the Vercel site after frontend changes and deploy the Worker after
server changes. The Worker allows requests from the production Vercel origin
and from `localhost:5500` / `127.0.0.1:5500` for local Live Server testing.
The browser-side data processor is `workers.js`; `worker.js` is the Cloudflare
server entry point.
