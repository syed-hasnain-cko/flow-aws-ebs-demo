# Dual PAN fallback tab (`fallback_source`)

Nav: **Standalone → 🔀 Dual PAN** (`frontend/tabs/dual-pan.html`, `frontend/modules/dual-pan.js`; shares the `.pk-*` styles and `passkey-return.html`).
Public docs: https://www.checkout.com/docs/payments/accept-payments/accept-a-payment-using-the-payments-api#Request_a_payment_with_a_fallback_card

**Frontend only** — `POST /standalone/testlab` (`POST /payments`, `GET /payments/{id}`) already passes the body through unchanged.

## Test pairs (network_token `vts` + fallback card)
| Scenario | Token | Fallback card |
|---|---|---|
| Approved | `4242424242424242` | same |
| Timeout `20068` → retry on card | `4095254802642505` | `4095254802640004` |
| Soft decline `20154` → 3DS | `4500622868341387` | `4500622868300003` |
| Hard decline `20051` | `4544249167673670` | same |

"A different card" uses `4539467987109256`.

## Verified on the sandbox (2026-12-31)
| Scenario | CIT | MIT |
|---|---|---|
| Approved | dpan, `fallback_source_used: false` | same |
| `20068` | fpan, `true`, approved | fpan, `true`, approved |
| `20154` | 202 redirect, `3ds.upgrade_reason: sca_retry`, frictionless, approved on fpan, `true` | declined `20154` on dpan |
| `20051` | declined on dpan, `false` | same |

- Without `fallback_source`, or with a non-matching card, `20068` and `20154` decline on the token.
- **The `20154` switch needs `3ds: { enabled: false, allow_upgrade: true }`** (plus success/failure URLs). Without it the payment simply declines, so the example in the docs' "Test the fallback mechanism" section does not retry on this account.
- `20003` and `20030` (documented retry codes) did not retry here, using the decline test cards as tokens.
- **The `20068` retry takes 21–33 s**, longer than the Lambda's 25 s. The call comes back as an error while the payment carries on; the tab replays the same `Cko-Idempotency-Key` until it gets the result (no double payment).
- The response never carries the first attempt's decline code, only the final result.
