# WhatsApp Cloudflare Webhook to Google Sheets

Cloudflare Worker (Wrangler) that receives WhatsApp Cloud API webhooks, logs them to Cloudflare logs, and appends each event as a row in Google Sheets using a Google Service Account.

## Prerequisites

- Node.js 18+
- Cloudflare Wrangler CLI (`npm i -D wrangler` already added)
- A Google Cloud service account with the Sheets API enabled and a JSON key
- The target Google Sheet shared with the service account email (Editor access)

## Local Development

1. Copy `.dev.vars.example` to `.dev.vars` and fill values:

   - `GOOGLE_CLIENT_EMAIL`
   - `GOOGLE_PRIVATE_KEY` (PKCS8 PEM; single-line with `\n` is fine)
   - `GOOGLE_SPREADSHEET_ID`
   - `GOOGLE_SHEET_NAME`

2. Run the worker locally:

   ```bash
   npm run dev
   ```

3. Send a test POST:

   ```bash
   curl -X POST http://127.0.0.1:8787/ \
     -H 'content-type: application/json' \
     -d '{"hello":"world"}'
   ```

   You should see logs in the Wrangler console and a new row in the sheet with timestamp and the raw JSON payload.

## Deploy

Set secrets in Cloudflare (once per environment):

```bash
wrangler secret put GOOGLE_CLIENT_EMAIL
wrangler secret put GOOGLE_PRIVATE_KEY
wrangler secret put GOOGLE_SPREADSHEET_ID
wrangler secret put GOOGLE_SHEET_NAME
```

Deploy:

```bash
npm run deploy
```

## Notes

- The worker appends rows as `[ISO timestamp, JSON payload]` to the sheet named by `GOOGLE_SHEET_NAME` in the spreadsheet `GOOGLE_SPREADSHEET_ID`.
- Private key newlines are normalized automatically if stored with literal `\n` sequences in env vars.
- WhatsApp webhook verification supported: send a GET with `hub.mode=subscribe`, `hub.challenge`, and `hub.verify_token`. The worker validates `hub.verify_token` against `WHATSAPP_VERIFY_TOKEN` and echoes `hub.challenge`.

## Verification Setup

1. Set `WHATSAPP_VERIFY_TOKEN` in `.dev.vars` (and as a Cloudflare secret for deploy):

   ```bash
   wrangler secret put WHATSAPP_VERIFY_TOKEN
   ```

2. In Meta App Dashboard, configure your webhook endpoint URL (e.g., `https://<your-worker>.<subdomain>.workers.dev/`) and use the SAME verify token string.
3. Meta will send a verification GET like:

   ```text
   GET /?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=your-token
   ```

   If the token matches, the worker responds with the `hub.challenge` value and HTTP 200.
