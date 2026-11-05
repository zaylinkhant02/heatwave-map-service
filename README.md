# heatwave-map-service

Myanmar heat map frontend hosted on Vercel, with a separate Cloudflare Worker
for weather API requests.

Set the Tomorrow.io credential as a Worker secret, then deploy the API Worker:

```sh
npx wrangler secret put TOMORROW_API_KEY
npx wrangler deploy
```

The Cloudflare Worker is API-only; it does not serve the website. An hourly
Cloudflare Cron Trigger collects temperature for ten cities on the server,
with requests sent sequentially at least 1.1 seconds apart. Visitors only read
the latest saved snapshot and the saved history; opening the map does not
trigger requests to Tomorrow.io. A snapshot is available after the first
scheduled collection runs. Deployments therefore may take up to an hour to
show the first readings. The map refreshes saved weather, history, and forecast
data hourly while visible and suspends periodic polling in background tabs.

The Worker retains up to 90 days of hourly history. Each historical entry
contains readings collected successfully during that run, and the map's
history timeline lets visitors display a saved date and time. The map colors
regions by the latest temperature anomaly, except that a qualifying forecast
heatwave warning takes precedence. Tooltips show the current or selected
recorded temperature, regional normal, and anomaly. It displays
observation times from Tomorrow.io's `data.time`; the history selector shows
when the Worker collected them. Failed city requests retain previous readings
in the latest snapshot but are not copied into a new historical record.

The API exposes `/api/weather/realtime` for the latest snapshot and
`/api/weather/history` for the list of recorded times. Add `?at=<timestamp>` to
that history endpoint to retrieve one saved reading. `/api/weather/heatwave`
provides a seven-day forecast of daily maximum temperatures and monthly
regional normals for all calendar months. Each normal is the average of daily
maximum temperatures for that month over the previous five complete years,
calculated from Open-Meteo Archive data. The map uses the selected history
record's month when displaying historical anomalies. Forecasts and normals are
fetched from [Open-Meteo](https://open-meteo.com/); observed temperatures still
use Tomorrow.io. Region colors below Orange reflect the latest temperature's
anomaly from normal: Normal below 2°C, Mild from 2°C to below 4°C, and Elevated
from 4°C or more above normal. These are relative comparisons, not official
heatwave warnings. An Orange Warning requires a forecast maximum at least 5°C
above normal for three consecutive forecast days; this is the site's calculated
monitoring threshold, not an official government threshold.

This is a prototype estimate based on gridded weather data, not an official
Department of Meteorology and Hydrology (DMH) warning. A heat-index-based
Impact-Based Forecasting (IBF) system is under development. The hourly Cron
Trigger is configured in `wrangler.toml`.

The Vercel frontend calls
`https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/realtime`
directly. Keep `PROXY_URL`, `HISTORY_URL`, and `HEATWAVE_URL` in `script.js` in
sync if the Worker URL changes. Deploy the Vercel site after frontend changes
and deploy the Worker after server changes. The Worker allows requests from the
production Vercel origin and from `localhost:5500` / `127.0.0.1:5500` for
local Live Server testing and `localhost:8765` / `127.0.0.1:8765` for local
preview testing.
The browser-side data processor is `workers.js`; `worker.js` is the Cloudflare
server entry point.
