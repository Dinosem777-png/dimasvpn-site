# DimasVPN backend

Cloudflare Worker + D1. The public website remains on GitHub Pages.

## Required Worker secrets
- `ADMIN_SETUP_KEY` — long random setup-only key.
- `H1_PANEL_BASE_URL` — primary German H1 panel API base, ending in `/api`.
- `H1_PANEL_API_TOKEN` — API token from the H1/VLESS panel (not the H1Cloud account key).

Never put these values in GitHub files, HTML, JavaScript shipped to the browser, or chat messages.

## Current routes
- `GET /health` — deployment/binding check.
- `POST /api/admin/h1-check` — private check of `GET /fed/lagg` and `GET /inbounds`, requires `X-Admin-Key`.
- Checkout and payment webhook intentionally return 503 until Paydex's exact API and signature verification requirements are confirmed.

## Setup
1. Create a Cloudflare D1 database named `dimasvpn-db`, preferably location hint WEUR.
2. Replace the placeholder `database_id` in `wrangler.toml`.
3. Apply `schema.sql` to the database.
4. Deploy this Worker from the `backend` directory.
5. Add the three secrets in Worker > Settings > Variables and Secrets as Secret values.
6. Test `/health`, then run the private H1 diagnostic.

The H1 federation is already configured in the primary panel. We will read actual node IDs and inbound IDs from the API rather than guessing them.
