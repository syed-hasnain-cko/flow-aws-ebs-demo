'use strict';
// =============================================================================
// Webhook chaos — deliver webhooks to a merchant's STAGING listener out of order, twice, or not at all.
//   POST   /standalone/chaos/send                     on demand: deliver a list of events at given offsets
//   POST   /standalone/chaos/relay                    create / update a live relay (rules + listener), returns { id }
//   POST   /standalone/chaos/in/:id                   Checkout.com workflow target: apply rules, forward to the listener
//   GET    /standalone/chaos/relay/:id/log            what the relay did
//   POST   /standalone/chaos/relay/:id/release        deliver held events whose trigger never arrived
//   DELETE /standalone/chaos/relay/:id                stop
// The listener URL is chosen by the visitor, so every delivery goes through guard(): https, public addresses only,
// the checked address is pinned for the connection (no DNS rebinding), redirects are not followed.
// The signature key is sealed (AES-256-GCM) before it is stored, and is never returned or logged.
// =============================================================================
const router = require('express').Router();
const crypto = require('crypto');
const dns = require('dns');
const http = require('http');
const https = require('https');
const ipaddr = require('ipaddr.js');
const store = require('../webhook-store');

const MAX_DELIVERIES = 15;
const MAX_OFFSET_MS = 12000;        // offsets + timeout stay under the Lambda's 25 s
const TIMEOUT_MS = 8000;
const MAX_BODY = 24 * 1024;
const RELAY_TTL_SEC = 60 * 60;
const DUP_GAP_MS = 500;

let allowLocal = false;             // tests only

const fail = (status, message) => Object.assign(new Error(message), { status });
const isPublic = (address) => { try { return ipaddr.process(address).range() === 'unicast'; } catch (e) { return false; } };

async function guard(raw) {
    let url;
    try { url = new URL(String(raw || '')); } catch (e) { throw fail(422, 'Listener URL is not a valid URL.'); }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.username || url.password) throw fail(422, 'Put credentials in the Authorization field, not in the URL.');
    if (url.pathname.includes('/standalone/chaos/')) throw fail(422, 'The listener cannot be another relay.');
    if (!allowLocal) {
        if (url.protocol !== 'https:') throw fail(422, 'The listener URL must start with https://');
        if (url.port && !['443', '8443'].includes(url.port)) throw fail(422, 'Only ports 443 and 8443 are allowed.');
    }
    let addresses;
    try { addresses = await dns.promises.lookup(host, { all: true }); } catch (e) { throw fail(422, `Cannot resolve ${host}.`); }
    if (!addresses.length || (!allowLocal && !addresses.every(a => isPublic(a.address)))) throw fail(422, 'The listener must be a public address (localhost and private networks are not reachable — use a tunnel such as ngrok).');
    return { url, pinned: addresses[0] };
}

function target(body = {}) {
    const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const t = { url: text(body.url, 500), secret: text(body.secret, 200), authorization: text(body.authorization, 500) };
    if (/[\r\n]/.test(t.authorization)) throw fail(422, 'Authorization cannot contain line breaks.');
    return t;
}

async function deliver(t, event) {
    const started = Date.now();
    const done = (extra) => ({ sentAt: started, ms: Date.now() - started, ...extra });
    try {
        const { url, pinned } = await guard(t.url);
        const payload = JSON.stringify(event);
        const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), 'User-Agent': 'webhook-chaos-tester' };
        if (t.secret) headers['Cko-Signature'] = crypto.createHmac('sha256', t.secret).update(payload).digest('hex');
        if (t.authorization) headers.Authorization = t.authorization;
        const lookup = (_host, opts, cb) => (opts && opts.all ? cb(null, [pinned]) : cb(null, pinned.address, pinned.family));
        return await new Promise((resolve) => {
            const req = (url.protocol === 'http:' ? http : https).request(url, { method: 'POST', headers, lookup, agent: false }, (res) => {
                resolve(done({ status: res.statusCode }));
                res.destroy();          // the status is the answer; the body is never read back to the caller
            });
            const timer = setTimeout(() => req.destroy(new Error(`no response within ${TIMEOUT_MS / 1000}s`)), TIMEOUT_MS);
            req.on('error', (e) => resolve(done({ status: 0, error: e.message })));
            req.on('close', () => clearTimeout(timer));
            req.end(payload);
        });
    } catch (e) { return done({ status: 0, error: e.message }); }
}

const validEvent = (e) => e && typeof e === 'object' && !Array.isArray(e) && typeof e.type === 'string' && e.type.length < 80 && Buffer.byteLength(JSON.stringify(e)) <= MAX_BODY;
const route = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Unexpected error' }); if (!e.status) console.log('[chaos]', e.message); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

router.post('/send', route(async (req, res) => {
    const t = target(req.body);
    await guard(t.url);
    const list = req.body?.deliveries;
    if (!Array.isArray(list) || !list.length || list.length > MAX_DELIVERIES) throw fail(422, `Send between 1 and ${MAX_DELIVERIES} deliveries.`);
    if (!list.every(d => validEvent(d.event) && Number.isFinite(d.atMs) && d.atMs >= 0 && d.atMs <= MAX_OFFSET_MS)) throw fail(422, `Each delivery needs an event with a type, and atMs between 0 and ${MAX_OFFSET_MS}.`);
    const t0 = Date.now();
    // fired at their offset, without waiting for the previous answer — otherwise a slow listener would undo "500 ms apart"
    const results = await Promise.all(list.map(async (d) => { await sleep(d.atMs); const r = await deliver(t, d.event); return { ...r, sentAt: r.sentAt - t0 }; }));
    res.json({ results });
}));

// ---------- live relay ----------
const sealKey = () => {
    const k = process.env.CONFIG_SEAL_KEY || '';
    if (k.length < 16) throw fail(503, 'The live relay needs CONFIG_SEAL_KEY on the server.');
    return crypto.createHash('sha256').update('webhook-chaos/v1:' + k).digest();
};
function seal(value) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', sealKey(), iv);
    const ct = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
function unseal(token) {
    const b = Buffer.from(token, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', sealKey(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

const types = (v) => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.length < 80).slice(0, 80) : []);
const rulesOf = (r = {}) => ({
    drop: types(r.drop),
    duplicate: types(r.duplicate),
    hold: (Array.isArray(r.hold) ? r.hold : []).filter(h => h && typeof h.type === 'string' && typeof h.until === 'string' && h.type !== h.until).slice(0, 5).map(h => ({ type: h.type, until: h.until })),
});
const RELAY_ID = /^[a-f0-9]{32}$/;

async function relayConfig(id) {
    const row = RELAY_ID.test(id) ? (await store.all('chaos-cfg', id))[0] : null;
    if (!row) throw fail(410, 'This relay is stopped or has expired.');
    return unseal(row.sealed);
}
const log = (id, entry) => store.put(`chaos-log-${id}`, null, { entry }, { ring: true, ttlSec: RELAY_TTL_SEC });   // ring = newest kept

router.post('/relay', route(async (req, res) => {
    const t = target(req.body);
    await guard(t.url);
    let id = String(req.body?.id || '');
    if (id) await relayConfig(id); else id = crypto.randomBytes(16).toString('hex');
    await store.put('chaos-cfg', id, { sealed: seal({ ...t, rules: rulesOf(req.body?.rules) }) }, { slot: true, ttlSec: RELAY_TTL_SEC });
    res.json({ id, expiresInSec: RELAY_TTL_SEC });
}));

const subjectOf = (event) => String(event.data?.payment_id || event.data?.id || 'none').slice(0, 80);

async function forward(id, cfg, event, how) {
    const subject = subjectOf(event), base = { type: event.type, eventId: event.id || '', subject };
    if (cfg.rules.drop.includes(event.type)) await log(id, { ...base, action: 'dropped' });
    else {
        const copies = cfg.rules.duplicate.includes(event.type) ? 2 : 1;
        const results = await Promise.all(Array.from({ length: copies }, async (_, i) => { await sleep(i * DUP_GAP_MS); return deliver(cfg, event); }));
        for (const [i, r] of results.entries()) await log(id, { ...base, action: i ? 'duplicate' : how, status: r.status, ms: r.ms, error: r.error, sentAt: r.sentAt });
    }
    // this type has now happened (sent or dropped) → release whatever was waiting for it
    await store.put('chaos-seen', `${id}|${subject}|${event.type}`, {}, { slot: true, ttlSec: RELAY_TTL_SEC });
    await release(id, cfg, subject, event.type, 'released');
}
async function release(id, cfg, subject, until, how) {
    let row;
    // take() is atomic, so two containers racing for the same held event deliver it once
    while ((row = await store.take('chaos-held', `${id}|${subject}|${until}`, 'oldest'))) await forward(id, cfg, row.event, how);
}

router.post('/in/:id', route(async (req, res) => {
    const id = req.params.id, cfg = await relayConfig(id), event = req.body;
    if (!validEvent(event)) throw fail(422, 'Not a webhook event.');
    const subject = subjectOf(event);
    // Checkout.com retries when it gets no timely answer (a cold start here can cause that). Only the rules may duplicate.
    if (event.id) {
        const key = `${id}|${String(event.id).slice(0, 80)}`;
        if ((await store.all('chaos-got', key)).length) {
            await log(id, { type: event.type, eventId: event.id, subject, action: 'retry ignored' });
            return res.sendStatus(200);
        }
        await store.put('chaos-got', key, {}, { slot: true, ttlSec: RELAY_TTL_SEC });
    }
    const rule = cfg.rules.hold.find(h => h.type === event.type);
    const seen = async () => (await store.all('chaos-seen', `${id}|${subject}|${rule.until}`)).length > 0;
    if (!rule || await seen()) await forward(id, cfg, event, 'forwarded');
    else {
        await store.put('chaos-held', `${id}|${subject}|${rule.until}`, { event }, { ttlSec: RELAY_TTL_SEC });
        await log(id, { type: event.type, eventId: event.id || '', subject, action: 'held', until: rule.until });
        if (await seen()) await release(id, cfg, subject, rule.until, 'released');      // the trigger arrived while we were storing
    }
    res.sendStatus(200);        // always 200, so Checkout.com's own retries don't add deliveries nobody asked for
}));

router.get('/relay/:id/log', route(async (req, res) => {
    await relayConfig(req.params.id);
    res.json({ entries: (await store.recent(`chaos-log-${req.params.id}`, 100)).reverse().map(r => ({ at: r.receivedAt, ...r.entry })) });
}));

router.post('/relay/:id/release', route(async (req, res) => {
    const id = req.params.id, cfg = await relayConfig(id);
    await release(id, cfg, String(req.body?.subject || ''), String(req.body?.until || ''), 'released by you');
    res.json({ ok: true });
}));

router.delete('/relay/:id', route(async (req, res) => {
    if (RELAY_ID.test(req.params.id)) await store.take('chaos-cfg', req.params.id, 'latest');
    res.json({ ok: true });
}));

router._test = { allowLocal: (v) => { allowLocal = v; }, isPublic };
module.exports = router;
