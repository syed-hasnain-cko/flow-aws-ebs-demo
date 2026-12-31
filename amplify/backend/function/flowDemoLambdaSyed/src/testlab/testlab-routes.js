'use strict';
// Test Lab — one allowlisted, SANDBOX-ONLY Checkout.com call per request, mounted at /standalone/testlab.
//   POST /standalone/testlab { method, path, body, idempotencyKey, encryption: { keyId, properties } }
// `encryption` (POST /payments only) sends the field-level encryption headers; `body` may then be a compact JWE (whole body encrypted).
// Unlike the older routes it forwards Cko-Idempotency-Key (only when the caller sends one) and returns the Cko-Request-Id,
// which an engineer needs when reporting a test card that did not behave as documented.
const router = require('express').Router();
const JWE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){4}$/;
const axios = require('axios');
const config = require('../config');
const accountConfig = require('../account-config');

const PAY = 'pay_[a-z0-9]{20,40}';
const ALLOW = [
    ['POST', /^\/payments$/], ['POST', new RegExp(`^/payments/${PAY}/(captures|voids|refunds|authorizations)$`)],
    ['GET', new RegExp(`^/payments/${PAY}(/actions)?$`)],
    ['POST', /^\/tokens$/], ['POST', /^\/instruments$/], ['PATCH', /^\/instruments\/src_[a-z0-9]{20,40}$/],
    ['POST', /^\/payment-sessions$/],
];

router.post('/', async (req, res) => {
    const { method = 'POST', path, body, idempotencyKey, encryption } = req.body || {};
    const refuse = (status, error) => res.status(status).json({ upstream_status: 0, data: { error } });
    if (!ALLOW.some(([m, re]) => m === method && re.test(String(path || '')))) return refuse(400, 'This call is not on the Test Lab allowlist.');
    if (idempotencyKey !== undefined && !/^[A-Za-z0-9_-]{8,64}$/.test(idempotencyKey)) return refuse(400, 'idempotencyKey is not valid.');

    if (encryption !== undefined) {
        const { keyId, properties } = encryption || {};
        if (method !== 'POST' || path !== '/payments') return refuse(400, 'Encryption headers are only supported on POST /payments.');
        if (keyId !== undefined && !/^[\x21-\x7E]{1,100}$/.test(keyId)) return refuse(400, 'encryption.keyId is not valid.');
        if (properties !== undefined && !/^[a-z_.]{1,40}(,[a-z_.]{1,40}){0,2}$/.test(properties)) return refuse(400, 'encryption.properties is not valid.');
    }
    if (typeof body === 'string' && !(encryption && JWE.test(body))) return refuse(400, 'A string body must be a compact JWE sent with encryption.');

    const base = accountConfig.gwUrl();
    const key = path === '/tokens' ? config.pk : config.sk;
    if (!/sandbox/.test(String(base || '')) || !/^(sk|pk)_sbox_/.test(String(key || ''))) return refuse(403, 'Test Lab only runs against a sandbox account.');

    const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    if (idempotencyKey) headers['Cko-Idempotency-Key'] = idempotencyKey;
    if (encryption?.keyId) headers['Cko-Encryption-Key-Id'] = encryption.keyId;
    if (encryption?.properties) headers['Cko-Encrypted-Properties'] = encryption.properties;
    const t0 = Date.now();
    try {
        const r = await axios({ method, url: `${base}${path}`, data: method === 'GET' ? undefined : typeof body === 'string' ? Buffer.from(body) : body, headers, validateStatus: () => true, timeout: 25000 });
        res.json({ upstream: `${method} ${base}${path}`, upstream_status: r.status, cko_request_id: r.headers['cko-request-id'] || null, duration_ms: Date.now() - t0, data: r.data === '' ? null : r.data });
    } catch (e) {
        res.status(502).json({ upstream_status: 0, data: { error: 'Could not reach Checkout.com: ' + e.message } });
    }
});

module.exports = router;
