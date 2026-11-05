# heatwave-map-service

Myanmar heat map frontend hosted on Vercel, with a separate Cloudflare Worker
for weather API requests.

Set the Tomorrow.io credential as a Worker secret, then deploy the API Worker:

```sh
npx wrangler secret put TOMORROW_API_KEY
npx wrangler deploy
```

The Cloudflare Worker is API-only; it does not serve the website. An hourly
Cloudflare Cron Trigger collects temperature and humidity for ten cities on the server,
with requests sent sequentially at least 1.1 seconds apart. Visitors only read
the latest saved snapshot and the saved history; opening the map does not
trigger requests to Tomorrow.io. A snapshot is available after the first
scheduled collection runs. Deployments therefore may take up to an hour to
show the first readings.

The Worker retains up to 90 days of hourly history. Each historical entry
contains readings collected successfully during that run, and the map's
history timeline lets visitors display a saved date and time. The map displays
raw temperature and calculated heat index from each reading, with regional
colors keyed to heat index. It displays observation times from Tomorrow.io's
`data.time`; the history selector shows when the Worker collected them.
Failed city requests retain previous readings in the latest snapshot but are
not copied into a new historical record. The map displays unavailable cities
as an error.

The API exposes `/api/weather/realtime` for the latest snapshot and
`/api/weather/history` for the list of recorded times. Add `?at=<timestamp>` to
that history endpoint to retrieve one saved reading. `/api/weather/historical`
fetches hourly temperature and relative humidity for a city over the previous
five completed calendar years from the Open-Meteo Archive API and caches it in
the Durable Object. The map calculates each city's 90th-percentile heat-index
threshold from those samples. This historical feed does not require Tomorrow.io
Timeline API access. Historical weather is provided by
[Open-Meteo](https://open-meteo.com/); live readings still use Tomorrow.io.
The hourly Cron Trigger is configured in `wrangler.toml`.

The Vercel frontend calls
`https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/realtime`
directly. Keep `PROXY_URL` and `HISTORY_URL` in `script.js` in sync if the
Worker URL changes. Deploy the Vercel site after frontend changes and deploy
the Worker after server changes. The Worker allows requests from the
production Vercel origin and from `localhost:5500` / `127.0.0.1:5500` for
local Live Server testing and `localhost:8765` / `127.0.0.1:8765` for local
preview testing.
The browser-side data processor is `workers.js`; `worker.js` is the Cloudflare
server entry point.
