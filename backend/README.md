# DimasVPN backend

Cloudflare Worker + D1. The public website remains on GitHub Pages.

## Worker secrets
- `ADMIN_SETUP_KEY` — private key for the H1 diagnostic page.
- `BOT_API_KEY` — a separate long random secret used only by the trusted DimasVPN bot backend. Send it as `X-Bot-Key`; never put it in website JavaScript or GitHub.
- `H1_PANEL_BASE_URL` — primary German H1 panel API base, ending in `/api`.
- `H1_PANEL_API_TOKEN` — API token from the H1/VLESS panel (not the H1Cloud account key).

Never put these values in GitHub files, HTML, JavaScript shipped to the browser, or chat messages.

## Routes
- `GET /health` — deployment/binding check.
- `GET /api/config-check` — reports only whether bindings/secrets are present.
- `POST /api/admin/h1-check` — private H1 diagnostic; requires `X-Admin-Key`. Returns allow-listed fields only.
- `POST /api/bot/activate` — create or renew a customer across the German primary panel and all online federation nodes. Requires `X-Bot-Key`.
- `GET /api/bot/status?telegram_id=...` — reads a customer's subscription state; requires `X-Bot-Key`.
- Checkout and Paydex webhook remain disabled (503) until the exact Paydex API and webhook-signature requirements are implemented.

## Bot activation contract

The bot backend must call `POST https://dimasvpn-site.dinosem777.workers.dev/api/bot/activate` **only after it has independently verified that the payment succeeded**.

Headers:
```
Content-Type: application/json
X-Bot-Key: <BOT_API_KEY>
```

JSON body:
```json
{
  "telegram_id": "123456789",
  "payment_event_id": "unique-provider-payment-or-transaction-id",
  "plan_code": "1m",
  "amount_rub": 300
}
```

Allowed plan codes and fixed prices:
- `3d`: 3 days, 50 RUB
- `7d`: 7 days, 100 RUB
- `1m`: 30 days, 300 RUB
- `3m`: 90 days, 800 RUB
- `1y`: 365 days, 2000 RUB

The Worker creates the same UUID on the primary panel and each federation node, selects enabled VLESS inbounds on each panel, and then reads the combined subscription URL from the primary panel. It stores the subscription and payment-event idempotency record in D1. Replaying the same event returns the original result and does not add days twice. A partial H1 failure returns `activation_incomplete` with `retryable: true`; retry the same request with the same event ID.

Successful response contains `subscription_url` and `expires_at`. Send that subscription URL to the customer in Telegram. Do not expose the bot key to the customer or browser.

`GET /api/bot/status` example:
```
/api/bot/status?telegram_id=123456789
```

## Important safety notes
- This endpoint does not verify a payment provider receipt. The trusted bot backend must call it only after confirming a successful payment. Never let a browser call it.
- Paydex integration is not active yet; the public checkout and Paydex webhook intentionally return 503.
- H1 API credentials stay in Cloudflare Worker secrets. Raw H1 responses, Reality keys and client UUIDs are never returned by the diagnostic route.
- Expired client access is governed by the H1 panel's client expiry. The Worker does not delete customer records.

## H1 API behavior
- The primary panel uses `POST /api/create`, `GET /api/clients/{name}`, and `PATCH /api/clients/{name}`.
- Federation nodes use `POST /api/fed/lproxy/{node_id}/create` and `PATCH /api/fed/lproxy/{node_id}/clients/{name}`.
- Node IDs and local inbound IDs are read dynamically from `GET /api/fed/lagg` and `GET /api/inbounds`; they are not hard-coded.

## Deployment
Workers Builds should use root directory `/backend` and deploy command `npm run deploy`.
The two D1 tables used by bot provisioning are created automatically by the Worker on first bot request. Their definitions are also included in `schema.sql`.


## Unified account foundation

The Worker now creates the following additive D1 tables on the first trusted bot request:
- `accounts` — one DimasVPN account per customer.
- `account_identities` — links provider identities (email and Telegram) to the same account.
- `account_sessions` — hashed session-token storage.
- `email_login_codes` — hashed, expiring email verification codes with attempt counters.
- `telegram_link_codes` — one-time Telegram linking challenges.

This is a schema foundation only. Website email login, session endpoints, Telegram pairing endpoints, and cross-channel subscription display are not enabled yet. They must be implemented and tested before the website is advertised as supporting account login. Existing `vpn_subscriptions`, H1 client names, UUIDs, subscription URLs, and bot payment events are left intact.

Email delivery is not configured. A production email sender must be verified with the chosen provider; do not put provider credentials in the website or repository. The website currently remains on GitHub Pages and the API remains on the Cloudflare Worker.
