# heatwave-map-service

Standalone Myanmar heat map deployed as a Cloudflare Worker with static assets.

Set the Tomorrow.io credential as a Worker secret before deployment:

```sh
npx wrangler secret put TOMORROW_API_KEY
npx wrangler deploy
```

The Worker serves the site from the project root and proxies supported city
weather requests through `/api/weather/realtime`. The browser-side data worker
is `workers.js`; `worker.js` is the Cloudflare deployment entry point.
