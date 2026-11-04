# heatwave-map-service

Myanmar heat map frontend hosted on Vercel, with a separate Cloudflare Worker
for weather API requests.

Set the Tomorrow.io credential as a Worker secret, then deploy the API Worker:

```sh
npx wrangler secret put TOMORROW_API_KEY
npx wrangler deploy
```

The Cloudflare Worker is API-only; it does not serve the website. The Vercel
frontend calls
`https://heatwave-map-service.zaylinkhant02.workers.dev/api/weather/realtime`
directly. Keep `PROXY_URL` in `script.js` in sync if the Worker URL changes.
Deploy the Vercel site after frontend changes and deploy the Worker after
server changes. The Worker allows requests from the production Vercel origin.
The browser-side data processor is `workers.js`; `worker.js` is the Cloudflare
server entry point.
