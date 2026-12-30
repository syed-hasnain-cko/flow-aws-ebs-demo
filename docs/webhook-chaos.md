# Webhooks → Chaos

Tests how a merchant's staging webhook listener copes with out-of-order, duplicate and missing webhooks. Third view of the Webhooks tab; Manage and Inspector are unchanged (replay to workflows stays in Inspector).

## Files
- `frontend/modules/webhook-chaos.js`, markup in `tabs/webhooks.html` (`#wh-view-chaos`), `.wc-*` in `style.css`
- `src/webhook-chaos/chaos-routes.js`, mounted at `/standalone/chaos` (catch-all: Lambda deploy is enough)

## Two modes
- **Send on demand**: events of a real payment (Workflows API `events/subject/{id}`, up to 15) or mock events → reorder / ×2 (500 ms) / drop → `POST /send`. Deliveries are fired at their offset without waiting for the previous answer. Offsets ≤ 12 s, 8 s timeout (Lambda timeout is 25 s).
- **Live relay**: `POST /relay` returns an id; the page creates a temporary workflow "Chaos relay (temporary)" → `/standalone/chaos/in/<id>`. Rules per event type: ×2, drop, and "hold A until B has gone" (per payment). If B never arrives, A stays held until **Send now**. **Stop** deletes the workflow and the relay. A relay lasts 1 hour; its workflow stays until Stop is pressed.

## Decisions
- The merchant's signature key is never in `localStorage` or logs; for the relay it is AES-GCM sealed (`CONFIG_SEAL_KEY`) in the webhook store with a 1 h TTL.
- `Cko-Signature` = HMAC-SHA256 hex of the exact body sent. The body is re-serialised `{id,type,created_on,data}`, so it is not byte-identical to Checkout.com's original delivery.
- The relay always answers Checkout.com 200 and ignores a repeated event id (logged as "retry ignored"), so CKO retries don't add unplanned deliveries. Replaying an event from the Inspector into a running relay is ignored too.
- Cold start (measured 2026-12-30): at 128 MB a fresh container took 11–12 s to answer its first request. The Lambda was raised to 512 MB the same day (AWS configuration, not in the repo): 3.3–3.5 s. Deploy scripts replace only code, so they keep it.
- Deliveries to the merchant are not written to the API log (CKO exchanges only).
- Drop + polling fallback: for a real payment the screen shows what `GET /payments/{id}` returns. Mock payment ids do not exist in Checkout.com.
- On the default account the relay sees every event of the shared sandbox account.

## Outbound guard (the listener URL is user input)
https only, ports 443/8443, no credentials in the URL, every resolved address must be public unicast, the checked address is pinned for the connection, redirects are not followed, the response body is not returned, a relay URL cannot be a listener. The API is unauthenticated, so anyone who can reach it can POST such a JSON event to a public HTTPS endpoint (≤15 per call).

## Verified locally (2026-12-30, fake listener)
Order, 500 ms duplicate, signature and Authorization, hold/release (also when both arrive at once), drop, manual release, stop → 410, guard rejections. All listed event names exist in `GET /workflows/event-types`.
