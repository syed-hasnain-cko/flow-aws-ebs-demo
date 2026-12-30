// =============================================
// Webhooks → Chaos view: send a payment's webhooks to a merchant's staging listener out of order, twice, or not at all.
// On demand = the browser builds the delivery list and POST /standalone/chaos/send fires it.
// Live relay = a temporary workflow points Checkout.com at /standalone/chaos/in/<id>, which applies the rules and forwards.
// The signature key stays in this page's memory (never localStorage). Deliveries to the merchant are not Checkout.com
// exchanges, so they are not written to the API log.
// =============================================
(function () {
    const { $, esc } = window.Common;
    const API = () => window.APP_CONFIG?.apiBaseUrl || '';
    const cko = (m, p, b) => window.CkoProxy.call(m, p, b);
    const toast = (m, t) => window.showToast && window.showToast(m, t);
    const RELAY_KEY = 'cko-chaos-relay';
    const TYPES = ['payment_approved', 'payment_captured', 'payment_declined', 'payment_pending', 'payment_capture_declined', 'payment_voided',
        'payment_refunded', 'payment_refund_declined', 'payment_canceled', 'payment_expired', 'payment_authorization_incremented', 'dispute_received'];
    const MAX_OFFSET = 12000;

    const st = { mode: 'send', queue: [], source: '', paymentId: '', results: null, sending: false, types: TYPES.slice(), sourceOf: {}, mock: new Set(['payment_approved', 'payment_captured']), rules: {}, holds: [], relay: null, timer: null, log: [] };

    async function api(method, path, body) {
        try {
            const res = await fetch(`${API()}/standalone/chaos${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
            const data = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, data, error: data.error || (res.ok ? '' : `HTTP ${res.status}`) };
        } catch (e) { return { ok: false, status: 0, data: {}, error: 'Could not reach the server' }; }
    }
    const listener = () => ({ url: $('wc-url').value.trim(), secret: $('wc-secret').value, authorization: $('wc-auth').value.trim() });
    const hue = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 11);
    const chip = (type) => `<span class="wc-type" style="--h:${hue(type)}">${esc(type)}</span>`;
    const httpBadge = (status, error) => `<b class="${status >= 200 && status < 300 ? 'ok' : 'bad'}">${status ? 'HTTP ' + status : esc(error || 'no answer')}</b>`;

    // ---------- events ----------
    const rand = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('');
    function mockEvents() {
        const id = 'pay_' + rand(26), start = Date.now();
        return TYPES.concat(st.types.filter(t => !TYPES.includes(t))).filter(t => st.mock.has(t)).map((type, i) => ({
            id: 'evt_' + rand(26), type, created_on: new Date(start + i * 1000).toISOString(),
            data: { id, action_id: 'act_' + rand(26), amount: 1000, currency: 'GBP', reference: 'chaos-mock', response_code: /declined/.test(type) ? '20005' : '10000' },
        }));
    }
    async function loadReal() {
        const id = $('wc-pay').value.trim();
        if (!/^pay_[a-z0-9]{10,40}$/.test(id)) return toast('Enter a payment id (pay_…).', 'error');
        const r = await cko('GET', `/workflows/events/subject/${id}`);
        const rows = r.ok ? (r.data?.data || r.data?.events || r.data || []) : [];
        if (!rows.length) return toast(r.ok ? 'No events for this payment yet (they need a workflow on the account, and can take a minute).' : window.CkoProxy.errText(r), 'error');
        const events = [];
        for (const row of rows.slice(0, MAX_DELIVERIES_UI)) {
            const d = await cko('GET', `/workflows/events/${row.id}`);
            if (d.ok) events.push({ id: d.data.id, type: d.data.type, created_on: d.data.timestamp || d.data.created_on, data: d.data.data });
        }
        events.sort((a, b) => String(a.created_on).localeCompare(String(b.created_on)));
        setQueue(events, 'real', id);
    }
    const MAX_DELIVERIES_UI = 15;

    // ---------- on-demand queue ----------
    function setQueue(events, source, paymentId) {
        st.queue = events.map((event, i) => ({ event, natural: i, drop: false, twice: false }));
        st.source = source; st.paymentId = paymentId || events[0]?.data?.id || ''; st.results = null;
        renderQueue();
    }
    // send order → delivery list: 1 s between events, a duplicate 500 ms after its original
    function plan() {
        const out = [];
        let at = 0;
        const step = Math.min(1000, Math.floor((MAX_OFFSET - 500) / Math.max(1, st.queue.length)));
        st.queue.forEach((q, i) => {
            if (q.drop) return;
            out.push({ i, atMs: at, event: q.event });
            if (q.twice) out.push({ i, atMs: at + 500, event: q.event });
            at += step;
        });
        return out;
    }
    function preset(name) {
        const q = st.queue;
        if (!q.length) return toast('Load or build some events first.', 'error');
        q.sort((a, b) => a.natural - b.natural);
        q.forEach(x => { x.drop = false; x.twice = false; });
        if (name === 'capture-first') {
            const a = q.findIndex(x => x.event.type === 'payment_approved'), c = q.findIndex(x => x.event.type === 'payment_captured');
            if (a < 0 || c < 0) return toast('Needs both payment_approved and payment_captured.', 'error');
            q.splice(a, 0, ...q.splice(c, 1));
        }
        if (name === 'reverse') q.reverse();
        if (name === 'shuffle') for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; }
        if (name === 'duplicate') q.forEach(x => { x.twice = true; });
        if (name === 'drop') q[q.length - 1].drop = true;
        st.results = null; renderQueue();
    }
    function renderQueue() {
        const box = $('wc-queue'), deliveries = plan();
        box.innerHTML = st.queue.map((q, i) => {
            const mine = deliveries.map((d, n) => ({ d, r: st.results?.[n] })).filter(x => x.d.i === i);
            const moved = q.natural !== i;
            return `<div class="wc-card ${q.drop ? 'dropped' : ''}">
                <div class="wc-card-top"><span>#${i + 1}${moved ? ` <em>was #${q.natural + 1}</em>` : ''}</span><span>${q.drop ? '🚫' : '+' + (mine[0]?.d.atMs / 1000).toFixed(1) + 's'}</span></div>
                ${chip(q.event.type)}
                <div class="wc-card-btns">
                    <button type="button" data-q="left" data-i="${i}" ${i ? '' : 'disabled'} title="Send earlier">◀</button>
                    <button type="button" data-q="right" data-i="${i}" ${i < st.queue.length - 1 ? '' : 'disabled'} title="Send later">▶</button>
                    <button type="button" data-q="twice" data-i="${i}" class="${q.twice ? 'on' : ''}" title="Send again 500 ms later">×2</button>
                    <button type="button" data-q="drop" data-i="${i}" class="${q.drop ? 'on' : ''}" title="Never send it">Drop</button>
                </div>
                ${q.drop ? '<div class="wc-res">never sent</div>' : mine.map(x => x.r ? `<div class="wc-res">${x.d.atMs !== mine[0].d.atMs ? '↳ copy ' : ''}${httpBadge(x.r.status, x.r.error)} <small>${x.r.ms} ms</small></div>` : (st.sending ? '<div class="wc-res">…</div>' : '')).join('')}
            </div>`;
        }).join('');
        $('wc-send').disabled = st.sending || !deliveries.length;
        $('wc-send').textContent = st.sending ? 'Sending…' : `▶ Send ${deliveries.length} deliver${deliveries.length === 1 ? 'y' : 'ies'}`;
        const dropped = st.queue.filter(q => q.drop).map(q => q.event.type);
        $('wc-poll').innerHTML = !dropped.length || !st.queue.length ? '' : st.source === 'real'
            ? `<span>Your listener never gets ${dropped.map(chip).join(' ')} — its polling fallback should call <code>GET /payments/${esc(st.paymentId)}</code></span> <button type="button" class="wh-btn" id="wc-poll-go">What should polling find?</button><span id="wc-poll-out"></span>`
            : '<span>⚠️ Mock payments do not exist in Checkout.com — to test a polling fallback, load a real payment.</span>';
    }
    async function send() {
        const deliveries = plan();
        if (deliveries.length > MAX_DELIVERIES_UI) return toast(`At most ${MAX_DELIVERIES_UI} deliveries per send.`, 'error');
        st.sending = true; st.results = null; renderQueue();
        const r = await api('POST', '/send', { ...listener(), deliveries: deliveries.map(({ atMs, event }) => ({ atMs, event })) });
        st.sending = false;
        if (!r.ok) toast(r.error, 'error'); else st.results = r.data.results;
        renderQueue();
    }
    async function pollTruth() {
        const res = await fetch(`${API()}/standalone/testlab`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'GET', path: `/payments/${st.paymentId}` }) });
        const env = await res.json().catch(() => ({}));
        if (env.upstream_status) window.addToApiLog?.('GET', `/payments/${st.paymentId}`, env.upstream_status, {}, env.data, `https://api.sandbox.checkout.com/payments/${st.paymentId}`);
        $('wc-poll-out').innerHTML = env.upstream_status === 200 ? ` → status <b>${esc(env.data.status)}</b>` : ` → ${esc(env.upstream_status || env.error || 'no answer')}`;
    }

    // ---------- live relay ----------
    const rulesPayload = () => ({
        drop: st.types.filter(t => st.rules[t]?.drop), duplicate: st.types.filter(t => st.rules[t]?.twice),
        hold: st.holds.filter(h => h.type !== h.until),
    });
    function renderRules() {
        $('wc-rules').innerHTML = st.types.map(t => `<div class="wc-rule">${chip(t)}
            <button type="button" data-rule="twice" data-t="${esc(t)}" class="${st.rules[t]?.twice ? 'on' : ''}">×2</button>
            <button type="button" data-rule="drop" data-t="${esc(t)}" class="${st.rules[t]?.drop ? 'on' : ''}">Drop</button></div>`).join('');
        const opts = (sel) => st.types.map(t => `<option ${t === sel ? 'selected' : ''}>${esc(t)}</option>`).join('');
        $('wc-holds').innerHTML = st.holds.map((h, i) => `<div class="wc-hold">Hold <select class="text-input" data-hold="type" data-i="${i}">${opts(h.type)}</select> until
            <select class="text-input" data-hold="until" data-i="${i}">${opts(h.until)}</select> has gone <button type="button" class="copy-btn" data-unhold="${i}">✕</button></div>`).join('');
    }
    async function myEventTypes() {
        const list = await cko('GET', '/workflows');
        if (!list.ok) return toast(window.CkoProxy.errText(list), 'error');
        const found = new Set();
        for (const w of (list.data?.data || list.data?.workflows || list.data || [])) {
            const d = await cko('GET', `/workflows/${w.id}`);
            if (!d.ok || (d.data.actions || []).some(a => String(a.url).includes('/standalone/chaos/'))) continue;
            const enabled = (d.data.conditions || []).find(c => c.type === 'event')?.events || {};
            ['gateway', 'dispute'].forEach(src => (enabled[src] || []).forEach(e => { found.add(e); st.sourceOf[e] = src; }));   // payments and disputes only
        }
        if (!found.size) return toast('Your workflows enable no payment or dispute events.', 'error');
        st.types = [...found].sort((a, b) => (TYPES.indexOf(a) + 1 || 99) - (TYPES.indexOf(b) + 1 || 99));
        st.mock = new Set([...st.mock].filter(t => found.has(t)));
        st.holds = st.holds.filter(h => found.has(h.type) && found.has(h.until));
        renderRules(); renderMock();
        toast(`${found.size} event types from your workflows`);
    }
    const saveRelay = () => st.relay ? localStorage.setItem(RELAY_KEY, JSON.stringify(st.relay)) : localStorage.removeItem(RELAY_KEY);
    const relayUrl = () => `${API()}/standalone/chaos/in/${st.relay.id}`;

    async function startRelay() {
        const r = await api('POST', '/relay', { ...listener(), id: st.relay?.id, rules: rulesPayload() });
        if (!r.ok) {
            if (r.status === 410) { await stopRelay(); return toast('The relay had expired — start it again.', 'error'); }
            return toast(r.error, 'error');
        }
        if (st.relay) { toast('Rules updated'); return renderRelay(); }
        st.relay = { id: r.data.id, until: Date.now() + r.data.expiresInSec * 1000 };
        saveRelay();
        // one temporary workflow that points Checkout.com at the relay; existing workflows are left alone
        const events = {};
        st.types.forEach(t => (events[st.sourceOf[t] || (t.startsWith('dispute_') ? 'dispute' : 'gateway')] ||= []).push(t));
        const w = await cko('POST', '/workflows', { name: 'Chaos relay (temporary)', active: true, conditions: [{ type: 'event', events }], actions: [{ type: 'webhook', url: relayUrl() }] });
        if (w.ok) { st.relay.workflowId = w.data.id; saveRelay(); toast('Relay is live — make a payment'); }
        else toast('Relay created, but the workflow was not: ' + window.CkoProxy.errText(w), 'error');
        renderRelay(); watch();
    }
    async function stopRelay() {
        if (!st.relay) return;
        if (st.relay.workflowId) {
            const d = await cko('DELETE', `/workflows/${st.relay.workflowId}`);
            if (!d.ok && d.status !== 404) return toast('Could not delete the relay workflow — try again, or delete it under Manage workflows.', 'error');
        }
        await api('DELETE', `/relay/${st.relay.id}`);
        st.relay = null; st.log = []; saveRelay(); clearInterval(st.timer); renderRelay();
    }
    async function readLog() {
        if (!st.relay) return;
        const r = await api('GET', `/relay/${st.relay.id}/log`);
        if (r.status === 410) { clearInterval(st.timer); st.relay.expired = true; return renderRelay(); }
        if (r.ok) { st.log = r.data.entries; renderLog(); }
    }
    const visible = () => st.mode === 'relay' && $('wc-relay-pane')?.offsetParent !== null && !document.hidden;
    function watch() { clearInterval(st.timer); st.timer = setInterval(() => visible() && readLog(), 3000); readLog(); }
    function renderRelay() {
        const on = !!st.relay;
        $('wc-start').textContent = on ? 'Apply changes' : '▶ Start relay';
        $('wc-start').style.display = st.relay?.expired ? 'none' : '';
        $('wc-stop').style.display = on ? '' : 'none';
        $('wc-state').innerHTML = !on ? '' : st.relay.expired ? '⌛ Expired — press Stop to remove its workflow'
            : `🟢 Live until ${new Date(st.relay.until).toLocaleTimeString()} · Checkout.com → <code>…/chaos/in/${esc(st.relay.id.slice(0, 8))}…</code> → your listener`;
        renderLog();
    }
    function renderLog() {
        const released = new Set(st.log.filter(e => /released|forwarded|dropped/.test(e.action)).map(e => e.eventId));
        const rows = [...st.log].sort((a, b) => (a.sentAt || a.at) - (b.sentAt || b.at));
        $('wc-log').innerHTML = !st.relay ? '' : !rows.length ? '<div class="settings-sub">Waiting for the first webhook…</div>' : rows.map((e, n) => `<div class="wc-row ${e.action === 'dropped' ? 'dropped' : ''} ${e.action === 'held' ? 'held' : ''}">
            <span>${n + 1}</span><span>${new Date(e.sentAt || e.at).toLocaleTimeString()}</span>${chip(e.type)}<code>${esc(e.subject.slice(0, 14))}…</code>
            <span>${e.action === 'held' ? `⏸ held until ${esc(e.until)}` : e.action === 'dropped' ? '🚫 dropped' : esc(e.action)}</span>
            <span>${e.status !== undefined ? httpBadge(e.status, e.error) : ''}</span>
            <span>${e.action === 'held' && !released.has(e.eventId) ? `<button type="button" class="copy-btn" data-release="${esc(e.subject)}" data-until="${esc(e.until)}">Send now</button>` : ''}</span></div>`).join('');
    }

    function renderMock() {
        $('wc-mock').innerHTML = st.types.map(t => `<button type="button" class="wc-pick ${st.mock.has(t) ? 'on' : ''}" data-mock="${esc(t)}">${esc(t)}</button>`).join('');
    }
    function setMode(mode) {
        st.mode = mode;
        document.querySelectorAll('#wc-modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
        $('wc-send-pane').style.display = mode === 'send' ? '' : 'none';
        $('wc-relay-pane').style.display = mode === 'relay' ? '' : 'none';
        if (mode === 'relay' && st.relay) readLog();
    }

    let busy = false;
    const once = (fn) => async (...a) => { if (busy) return; busy = true; try { await fn(...a); } finally { busy = false; } };

    function init() {
        if (!$('wh-view-chaos')) return;
        try { st.relay = JSON.parse(localStorage.getItem(RELAY_KEY) || 'null'); } catch (e) { st.relay = null; }
        $('wh-view-chaos').addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            const i = Number(b.dataset.i);
            if (b.dataset.mode) setMode(b.dataset.mode);
            else if (b.dataset.preset) preset(b.dataset.preset);
            else if (b.dataset.mock) { st.mock.has(b.dataset.mock) ? st.mock.delete(b.dataset.mock) : st.mock.add(b.dataset.mock); renderMock(); }
            else if (b.dataset.q && !st.sending) {
                const q = st.queue;
                if (b.dataset.q === 'left') [q[i - 1], q[i]] = [q[i], q[i - 1]];
                else if (b.dataset.q === 'right') [q[i + 1], q[i]] = [q[i], q[i + 1]];
                else q[i][b.dataset.q] = !q[i][b.dataset.q];
                st.results = null; renderQueue();
            }
            else if (b.dataset.rule) { const r = (st.rules[b.dataset.t] ||= {}); r[b.dataset.rule] = !r[b.dataset.rule]; renderRules(); }
            else if (b.dataset.unhold !== undefined) { st.holds.splice(Number(b.dataset.unhold), 1); renderRules(); }
            else if (b.dataset.release) once(async () => { await api('POST', `/relay/${st.relay.id}/release`, { subject: b.dataset.release, until: b.dataset.until }); await readLog(); })();
            else if (b.id === 'wc-load') once(loadReal)();
            else if (b.id === 'wc-build') st.mock.size ? setQueue(mockEvents(), 'mock') : toast('Pick at least one event.', 'error');
            else if (b.id === 'wc-send') once(send)();
            else if (b.id === 'wc-poll-go') once(pollTruth)();
            else if (b.id === 'wc-mine') once(myEventTypes)();
            else if (b.id === 'wc-add-hold') { st.holds.push({ type: 'payment_approved', until: 'payment_captured' }); renderRules(); }
            else if (b.id === 'wc-start') once(startRelay)();
            else if (b.id === 'wc-stop') once(stopRelay)();
        });
        $('wh-view-chaos').addEventListener('change', (e) => {
            const s = e.target.closest('[data-hold]');
            if (s) st.holds[Number(s.dataset.i)][s.dataset.hold] = s.value;
        });
        renderMock(); renderRules(); renderQueue(); renderRelay(); setMode('send');
        if (st.relay) watch();
    }
    if (document.readyState === 'complete') init(); else window.addEventListener('load', init);
})();
