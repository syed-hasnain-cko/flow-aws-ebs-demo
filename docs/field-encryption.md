# Field Encryption tab (field-level encryption)

Nav: **Standalone → 🔏 Field Encryption** (`frontend/tabs/encryption.html`, `frontend/modules/encryption.js`).
Public docs: https://www.checkout.com/docs/payments/manage-payments/encrypt-sensitive-fields-in-your-payment-requests

## Where the key goes
`frontend/frontend-config.js` → `fieldEncryption: { keyId, publicKey }` (PEM between backticks). Both come from Checkout.com.
A **public** key is safe to publish; the private key stays with Checkout.com and must never be put anywhere in this repo.
It belongs to the default account only: it is ignored when a visitor uses their own account, who can paste theirs in the tab (kept in `localStorage`).
Rotation: replace both values together and release.

## How it works
- The page builds the compact JWE with WebCrypto (RSA-OAEP-256 + A256GCM, `kid` in the protected header). The value is JSON-encoded first.
  In a merchant integration this normally runs on their server.
- Backend: `POST /standalone/testlab` takes `encryption: { keyId, properties }` (POST /payments only) and sends `Cko-Encryption-Key-Id` /
  `Cko-Encrypted-Properties`. A whole-body JWE is passed as a string and sent as a Buffer (axios would otherwise quote it).
- No key configured → a practice key pair is generated in the browser, so encryption can be explored (and decrypted locally). Checkout.com rejects it.

## Verified on the sandbox (2026-12-31)
- With an unknown key ID the answer is `invalid_encryption_key` (so encryption appears enabled on the default client); without headers, `card_number_invalid`.
- Card payouts from the default currency account work in **EUR** (`Pending`); GBP and USD return `processing_error`, encrypted or not.
