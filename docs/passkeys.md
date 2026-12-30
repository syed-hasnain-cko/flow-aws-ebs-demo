# Passkeys tab (Visa scheme passkeys)

Nav: **Standalone → 👆 Passkeys** (`frontend/tabs/passkeys.html`, `frontend/modules/passkeys.js`, `frontend/passkey-return.html`).
For an SE / IE to demo scheme passkeys. Public docs: https://www.checkout.com/docs/payments/authenticate-payments/scheme-passkeys

**Frontend only** — it uses existing routes: `POST /standalone/sessions`, `GET /standalone/session`, `POST /standalone/testlab`.

## What is on screen
1. Customer moment: create a passkey · pay with the passkey · frictionless (one test card each).
2. Integration: hosted 3DS session (`POST /sessions`, `completion.type: hosted`, then `POST /payments` with `3ds.authentication_id`) or Payments API (`3ds.enabled` + `authentication.preferred_experiences`).
3. `preferred_experiences`: `["passkey","3ds"]` · `["3ds"]` · omitted (recommended for production).
4. Hosted page embedded in an iframe (with or without the `allow` attribute, to show the failure) or in a new tab.
5. Result: once the redirect returns, the frame closes and a verdict card shows the outcome and next step (authorise → pay with the passkey); raw fields are folded under "All response fields".

`success_url` / `failure_url` point to `passkey-return.html`, which `postMessage`s the tab (same origin checked, source must be the iframe or the popup). The tab also polls every 4 s; only the create call and the final read go to the API log.

## Sandbox test cards (passkey is mocked — there is no Visa sandbox for it)
Confirmed by the Authentication team (Nov 2026); they are not in the public docs.

| Card | Behaviour |
|---|---|
| `4124 8200 0000 0012` | Password challenge (`Checkout1!`), then "Create a passkey" |
| `4124 8200 0000 0020` | "Verify with passkey" (needs the passkey created by the card above on this device; the page also offers "Simulate instead" after a failure) |
| `4556 8800 0000 0005` | Frictionless passkey. **On the demo account it reports `passkey: unavailable, experience_disabled`** and runs as frictionless 3DS |

The simulator creates a real passkey on the device under `sessions-ext.cko-sbox.ckotech.co` and does not verify it. Delete it in the browser's / OS password manager if unwanted.

## Verified on the sandbox (2026-12-30)
- No account change was needed: `preferred_experiences: ["passkey","3ds"]` is enough.
- A session returns `preferred_experiences: { "3ds": {status}, "passkey": {status, reason[]} }` — the only API signal about passkey eligibility. The Payments API returns nothing about it.
- After a passkey enrolment or verification, `experience` still reads `3ds`. The API never says a passkey was used; the Dashboard does.
- **The session turns `approved` before the customer leaves the page** (the "Create a passkey" offer comes after the challenge). The tab keeps "Customer" pending until the redirect returns.
- The session response's redirect link is `_links.redirect_url` (the docs page shows `_links.redirect`). The Payments API uses `_links.redirect`.
- The hosted page sends no `X-Frame-Options` / `frame-ancestors`, so it can be embedded. It delegates the WebAuthn permissions to its own challenge iframe; the embedding page must add `allow="payment *; publickey-credentials-get *; publickey-credentials-create *"`.
- Full journey (embedded: enrol → verify → redirect back → authorise `10000`) driven with a virtual authenticator.

## Limits
- Visa only, browser only (no in-app WebViews), eligible issuers only in production.
- Production needs passkeys enabled for the client id by Checkout.com and by Visa.
- Flow is not covered here (Flow takes no `preferred_experiences`; it needs the shopper email).

## Testing this tab locally
On `localhost`, Chrome may block the hosted page from redirecting its iframe back to `localhost` (local network access). Use the deployed site, or the new-tab view.
Headless testing: each new cross-origin frame gets its own empty virtual authenticator — capture the credential on `WebAuthn.credentialAdded` and add it to the next frame.
