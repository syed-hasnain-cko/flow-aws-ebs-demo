# Payment Setup tab + API log persistence

> Moved verbatim from CLAUDE.md. Update this page (not CLAUDE.md) when you change this area.

## Session Summary (2026-04-10) — Payment Setup UI + SEPA Fields

### What Was Built / Changed

- Added iDEAL `description` field (string ≤ 35 chars, with live char counter) to `METHOD_REQUIREMENTS`
- Overhauled status banner CSS + rendering: `.status-ready/.status-action/.status-error` now have padding, border-radius, flex layout, and a circular icon badge (✓/!/✕). All 5 `statusArea` assignments replaced with new `setStatus(el, type, text)` helper.
- Fixed overlapping labels in requirements grid: labels now `text-overflow: ellipsis` + `title` tooltip for full path on hover.
- Added full `payment_methods.sepa.*` fields to SEPA in `METHOD_REQUIREMENTS`: account holder (type select → dynamic first/last name or company name), IBAN, country, currency, mandate (id, type select, date_of_signature date picker).
- Added `FORCED_CURRENCY` auto-set: patching with Twint auto-sets CHF, KakaoPay auto-sets KRW before building PATCH body.
- Updated renderer in `payment-setup.js` to support `type: 'select'`, `type: 'date'`, and `showIf` conditional field visibility (toggle + change listener wiring).

### Files Modified

| File | Change |
|---|---|
| `frontend/modules/payment-setup-config.js` | iDEAL `description` field added; SEPA expanded with 10 new `payment_methods.sepa.*` fields (select/date/showIf); METHOD_NOTES updated for twint/kakaopay (auto-currency) + sepa note added |
| `frontend/modules/payment-setup.js` | `setStatus()` helper added; renderer overhauled for select/date/showIf; `FORCED_CURRENCY` auto-set on patch; hidden conditional fields skipped in patch body builder |
| `frontend/style.css` | `.status-ready/.status-action/.status-error` given padding, border-radius, flex layout, circular icon badge via `::after` |

### Key Patterns Established

- **`showIf` conditional fields**: field definition takes `showIf: { id: 'controlling-field-id', value: 'trigger-value' }`. Renderer hides group on load if default doesn't match, then wires a `change` listener on the controlling `<select>`. Patch body builder skips any group with `style.display === 'none'`.
- **`type: 'select'` / `type: 'date'`** in `METHOD_REQUIREMENTS` field definitions: renderer branches on `field.type` — renders `<select class="select-input patch-field">` or `<input type="date">` accordingly. Patch body builder works unchanged since it reads `.value` from all `.patch-field` elements.
- **`FORCED_CURRENCY` pattern**: `{ kakaopay: 'KRW', twint: 'CHF' }` — add any future method here to auto-set the currency dropdown. Now fires on toggle change (immediate UI feedback) AND at patch time (safety net if user overrides manually).
- **Status banner pattern**: always use `setStatus(el, type, text)` (defined at top of `payment-setup.js`) — never set `className + innerText + style.display` inline.

### Resume Here Next Session

Backend is fully deployed and up to date as of 2026-04-10. Frontend pushed to main — Amplify build should be live. Good starting point: end-to-end test SEPA via Payment Setup tab (use `DE89370400440532013000` IBAN, EUR currency, individual account holder) and verify the dynamic first/last name fields toggle correctly. Then test iDEAL with the description field.

---

## Session Summary (2026-04-10) — API Log Persistence + Bug Fixes

### What Was Built / Changed

- **API log now persists across page navigations** — full payment-setup flow (create → patch → confirm) logs survive the redirect to success/failure pages and are restored on load. User-triggered CLEAR still wipes everything.
- **Currency auto-resets to EUR on method toggle change** — switching away from Twint/KakaoPay now immediately resets the currency dropdown to EUR instead of leaving CHF/KRW for the next method.
- **Fixed `confirmPaymentSetup` always logging 422** — missing `await` on `res.json()` made `response` a Promise, so `response.id` was always `undefined` → always hit the 422 branch. Redirect APMs (iDEAL, Bizum) now log green (200).

### Files Modified

| File | Change |
|---|---|
| `frontend/modules/api-log.js` | Rewrote to persist entries to `sessionStorage`; `DOMContentLoaded` restores prior entries; `clearApiLogs` also removes storage key |
| `frontend/modules/payment-setup.js` | Added currency auto-reset at top of `handleToggleChange` — sets FORCED_CURRENCY value or EUR on every method switch |
| `frontend/modules/payment-actions.js` | `confirmPaymentSetup`: added missing `await` on `res.json()`; changed status check to `res.ok ? (response.id ? 201 : 200) : res.status` |

### Key Patterns Established

- **API log sessionStorage key**: `cko-api-log` — stores array of `{ id, method, endpoint, status, request, response }` in insertion order. Restore iterates forward with `prepend` so newest ends up on top.
- **`confirmPaymentSetup` status logic**: use `res.ok` (HTTP 2xx from backend) as the green/red gate — not `response.id`, which is absent on redirect APM confirms.
- **`handleToggleChange` is the right place for currency side-effects** — fires on every method switch before the user can click patch. Patch-time FORCED_CURRENCY remains as a safety net.

### Bugs Fixed

- `confirmPaymentSetup` logging 422 for all APM redirects → `res.json()` missing `await` → `response` was a Promise → `response.id` always `undefined` → always 422 → fixed in `payment-actions.js:confirmPaymentSetup`
- API log empty on success/failure page → in-memory only, cleared on navigation → fixed by sessionStorage persistence in `api-log.js`
- Currency stuck at CHF/KRW after switching methods → FORCED_CURRENCY only applied at patch time → fixed by adding reset to `handleToggleChange` in `payment-setup.js`

### Resume Here Next Session

Frontend pushed to main (`ea62977`) — Amplify build should be live. End-to-end test: run an iDEAL payment via Payment Setup tab and verify (1) confirm step logs green in API sidebar, (2) after redirect back to success page the full log (create/patch/confirm) is visible, (3) switching from Twint to any other method resets currency to EUR immediately.

---

## Session Summary (2026-04-13) — Payment Setup Confirm Flow Config-Driven

### What Was Built / Changed

- Replaced all hardcoded method-name checks in `payment-setup.js` with a `confirmFlow` config property lookup — adding a new redirect APM now requires zero changes to the logic file.
- Added `confirmFlow` to every `METHOD_DISPLAY` entry in `payment-setup-config.js`; added missing `p24` and `alma` entries to `METHOD_DISPLAY`.
- Moved `FORCED_CURRENCY` constant to top-level in `payment-setup-config.js` (was duplicated inline twice in `payment-setup.js`).

### Files Modified

| File | Change |
|---|---|
| `frontend/modules/payment-setup-config.js` | Added `confirmFlow` to all `METHOD_DISPLAY` entries; added `p24` + `alma` entries; moved `FORCED_CURRENCY` to module top-level |
| `frontend/modules/payment-setup.js` | Replaced 4 hardcoded method-name checks with `METHOD_DISPLAY[methodName]?.confirmFlow` lookups; removed 2 inline `FORCED_CURRENCY` definitions |

### Key Patterns Established

- **`confirmFlow` property** in `METHOD_DISPLAY`: `'redirect'` | `'klarna'` | `'paypal'` | `'card'`. All dispatch logic reads this. To add any new redirect APM: add entry to `METHOD_REQUIREMENTS` + `METHOD_DISPLAY` with `confirmFlow: 'redirect'`. Zero changes to `payment-setup.js`.
- **`p24` and `alma` were missing from `METHOD_DISPLAY`** — any new method in `METHOD_REQUIREMENTS` must also have a `METHOD_DISPLAY` entry or `confirmFlow` lookup returns `undefined` (falls back to `'redirect'` via `?? 'redirect'`).

### Resume Here Next Session

Changes pushed to main — Amplify build live. No pending manual steps.

---

## Wallets, Samsung Pay and Instrument (2026-12-31)

The account lists 29 Payment Setup methods. `samsungpay` had no UI, and `googlepay`, `applepay` and `instrument` could not be completed. Now in `frontend/modules/payment-setup-wallets.js`.

| Method | How it is paid |
|---|---|
| `googlepay` | TEST sheet → `POST /tokens` → `payment_methods.googlepay.token.id` → confirm, **or** simulated network token |
| `applepay` | Safari sheet (`/validate-apple-session`) → `/tokens` → `token.id` → confirm, **or** simulated network token |
| `samsungpay` | simulated network token only (the real sheet needs a Samsung service ID and a Samsung Wallet) |
| `instrument` | `payment_methods.instrument.id` (`src_…`; the button creates one via `/tokens` + `/instruments`) → confirm |

- **Simulated network token** = `payment_methods.<wallet>.network_token` + `payment_methods.auto_confirm: "<wallet>"`. The PUT itself takes the payment (`latest_payment` in the response); there is no confirm call. Without `auto_confirm` the method is `invalid` (`<wallet>_network_token_auto_confirm_required`).
- Verified on the sandbox: all four reached `Authorized 10000` (wallets via network token).

### Confirm failures looked into (2026-12-31)
- `alma`: 422 `payment_flow_invalid` with `capture: false`, redirect with `capture: true` (checked at 100, 1000, 10000). The tab forces capture on (`FORCED_CAPTURE`).
- `bizum`: confirm takes ~46 s (`Pending`), past the Lambda's 25 s → 502. The payment still appears as `latest_payment` on the setup ~50 s in; `confirmPaymentSetup` polls for it after a 502/504.
- `octopus`: confirm took ~50 s and returned 422 `apm_service_unavailable` when called directly (sandbox service). The tab shows a failure after waiting. When it works, the redirect is `processing.landing_url`.
- A confirm that creates no payment used to land on the success page; it now shows the error.
