# Test Lab (Tools → Test Lab)

Purpose: an IE picks a test card or scenario, runs it against the sandbox, sees where it stopped, and copies a report if it did not behave as the docs say. Two modes: **Test a card** and **Idempotency**.

## Files
- `frontend/modules/test-lab-cards.js` — decline / approval / special cards transcribed from the docs [test cards page](https://www.checkout.com/docs/developer-resources/testing/test-cards) (read 2026-12-30). 3DS, AFT and payout cards are reused from `data.js`. **Update here when the docs change.**
- `frontend/modules/test-lab.js`, `frontend/tabs/test-lab.html`
- `src/testlab/testlab-routes.js` — `POST /standalone/testlab`: sandbox-only, allowlisted operations, forwards `Cko-Idempotency-Key` only when one is sent. Under the `/standalone/{proxy+}` catch-all, so a Lambda deploy is enough.

## Design decisions
- Flags are **copy report only** (nothing stored).
- Verdicts: match / differs ("run again to confirm") / inconclusive (timeout, not enabled on the account, payment still `Pending`). Inconclusive is never reported as a card fault.
- The journey (server → Checkout.com → risk → 3DS → scheme → issuer) is **inferred** from HTTP status and `response_code`; the API does not return hops.
- `processing.pan_preference=fpan` is sent by default on pay / verify / incremental / AFT flows (visible, switchable badge): without it most decline cards approve on the default account.

## Verified sandbox facts (default account, 2026-12-30)
Idempotency:
- Same key → the same payment id comes back. No response header marks a replay.
- No key → a new payment every time. Same key + different amount → silently returns the original.
- A declined payment (201) is cached; a 422 is not (the fixed retry is processed).
- 3 concurrent requests, one key → 1 × 201 and 2 × 409.
- `/tokens` ignores the key. Token, instrument and payment session have no idempotency in the UI (no key generated).
- Docs: key cached only for 2xx, 72h by default.

Cards that did not behave as documented:
- Incremental authorization cards approve the increment (docs: decline).
- 5287286878576972: stored as expired, the first payment returns 10000 (docs 20054).
- 5333170000000008 at 100.00 → 20051 (docs: approved).
- 4532432452900131 (listed as not 3DS enabled) is enrolled: redirect, then 10000 (docs 20150).
- 6011111111111118 → `card_number_invalid`.
- UnionPay → `no_processor_configured`; Mastercard AFT → `aft_processor_not_matched`.
- Payout cards mostly stay `Pending`; FR → `processing_error`, US → `card_not_supported_cross_border_non_money_transfer`.
- Two 20068 (timeout) cards exceeded the route's 25s limit.

Unexplained: in one scripted sweep ~29 Visa/Mastercard decline cards returned 10000; on rerun through the UI they declined as documented. Run a card again before reporting it.
