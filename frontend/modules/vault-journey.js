// =============================================
// Vault — reusable token journey (Standalone Suite → Vault)
// One stored card (src_…) carried through: authenticate (3DS Sessions) → authorize → capture → later merchant-initiated
// charge. No step asks the customer for the CVV again.
// Two starting points: a single-use tok_ (POST /tokens or Flow) or a stored src_. A tok_ is consumed by the 3DS session
// (paying with it afterwards returns 422 token_used), so payments use the session's card.instrument_id instead.
// Existing routes only: /standalone/sessions, /standalone/session, /payments, /capture-payment, /standalone/instruments.
// Needs window.SuiteVault (modules/vault.js) for the saved cards and the logged request helper.
// =============================================

(function () {

    const API_BASE = window.APP_CONFIG?.apiBaseUrl || '';
    const CKO_BASE = 'https://api.sandbox.checkout.com';
    // Mastercard frictionless test card: authenticates without a challenge (this sandbox declines Visa customer-initiated payments with 43102 on some accounts).
    const DEMO_CARD = { number: '5588686116426417', expiry_month: 12, expiry_year: 2030 };
    const STEPS = ['token', 'auth', 'pay', 'capture', 'mit'];

    const { $, val, esc, money } = window.Common;
    let run = {};            // results of the current journey
    let busy = false, wait = null, generation = 0;
    const spent = new Set();   // tok_ ids already used by a 3DS session

    const channel = () => window.APP_CONFIG?.processingChannelId;
    const amount = () => parseInt(val('vj-amount'), 10) || 1000;
    const currency = () => val('vj-currency') || 'EUR';
    const isTok = () => val('vj-mode') === 'token';
    const started = () => isTok() ? val('vj-tok').trim() : val('vj-src');          // what step 2 authenticates
    const cardId = () => isTok() ? run.auth?.card?.instrument_id : val('vj-src');  // what every payment charges
    const authOk = () => ['approved', 'attempted'].includes(run.auth?.status);
    const errText = (d) => d?.error_codes?.join(', ') || d?.error || d?.error_type || 'Request failed';

    function browserData() {
        return {
            channel: 'browser',
            accept_header: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            java_enabled: false, javascript_enabled: true,
            language: navigator.language || 'en-GB',
            color_depth: String(screen.colorDepth || 24),
            screen_height: String(screen.height || 1080), screen_width: String(screen.width || 1920),
            timezone: String(new Date().getTimezoneOffset()),
            user_agent: navigator.userAgent,
            ip_address: '203.0.113.10',            // documentation IP — a real integration sends the shopper's
            three_ds_method_completion: 'U',
            iframe_payment_allowed: true,
        };
    }

    // ----- HTTP for the raw app routes (logs only the Checkout.com exchange) -----
    async function ckoCall(url, body, { endpoint, ckoPath, logBody, unwrap }) {
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const json = await res.json().catch(() => null);
        if (!json) throw new Error(`Non-JSON response (HTTP ${res.status})`);
        const data = (unwrap && json[unwrap]) || json;
        addToApiLog('POST', endpoint, res.status, logBody, data, CKO_BASE + ckoPath);
        if (!res.ok) throw new Error(errText(data.error || data));
        return data;
    }
    const pay = (body, endpoint) => ckoCall(`${API_BASE}/payments`, body,
        { endpoint, ckoPath: '/payments', logBody: { ...body, source: { type: 'id', ...body.source } }, unwrap: 'payment' });

    // ----- Steps -----
    function useToken(token) {
        reset();
        $('vj-tok').value = token;
        render();
    }

    // Test card sent straight to Checkout.com with the public key, CVV included — what a checkout page does.
    async function requestTestToken() {
        const body = { type: 'card', ...DEMO_CARD, cvv: '100' };
        const res = await fetch(`${CKO_BASE}/tokens`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: window.APP_CONFIG.publicKey }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        addToApiLog('POST', '/tokens (journey)', res.status, body, data, `${CKO_BASE}/tokens`);
        if (!data.token) throw new Error(errText(data));
        useToken(data.token);
    }

    async function tokenizeFlowCard() {
        useToken(await window.SuiteVault.tokenizeCard());
    }

    async function createToken() {
        if (isTok()) return requestTestToken();
        const email = `journey.${Date.now()}@example.com`;
        const body = { type: 'card', ...DEMO_CARD, processing_channel_id: channel(), customer: { email, name: 'Journey Customer' } };
        const id = await window.SuiteVault.addInstrument(body);
        if (id) { reset(); populate(id); }
    }

    async function authenticate() {
        const body = {
            source: isTok() ? { type: 'token', token: started() } : { type: 'id', id: started() },
            amount: amount(), currency: currency(), processing_channel_id: channel(),
            authentication_type: 'regular', authentication_category: 'payment',
            challenge_indicator: 'no_preference', transaction_type: 'goods_service',
            reference: `journey-auth-${Date.now()}`,
            channel_data: browserData(),
            completion: { type: 'hosted', success_url: `${location.origin}/success.html`, failure_url: `${location.origin}/failure.html` },
        };
        const env = await window.SuiteVault.request(`${API_BASE}/standalone/sessions`, 'POST', body, { method: 'POST', path: '/sessions', body });
        if (!env.ok || !env.data?.id) throw new Error(errText(env.data));
        run = { auth: env.data };
        if (isTok()) spent.add(started());
        if (env.data.status === 'challenged' || env.data.status === 'pending') watch(env.data.id);
    }

    // A challenge card: the cardholder finishes on the hosted page (new tab) while this one polls the session.
    function watch(sid) {
        const mine = generation;
        wait = window.Common.waitFor({
            name: 'vault-journey-session-poll',
            intervalMs: 3000,
            timeoutMs: 5 * 60 * 1000,
            async check() {
                const res = await fetch(`${API_BASE}/standalone/session?id=${encodeURIComponent(sid)}`);
                const env = await res.json();
                const s = env?.data;
                if (mine !== generation || !s?.id || ['pending', 'challenged', 'processing'].includes(s.status)) return null;
                addToApiLog('GET', `/sessions/${sid} (status → ${s.status})`, env.upstream_status, {}, s, `${CKO_BASE}/sessions/${sid}`);
                run.auth = s;
                render();
                return s;
            },
        });
    }

    async function authorize() {
        const cvv = val('vj-cvv').trim();
        if (!cardId()) throw new Error('The session returned no card.instrument_id to pay with');
        run.pay = await pay({
            source: { id: cardId(), ...(cvv ? { cvv } : {}) },
            amount: amount(), currency: currency(), capture: false,
            reference: `journey-pay-${Date.now()}`, processing_channel_id: channel(),
            '3ds': { enabled: true, authentication_id: run.auth.id },
        }, '/payments (journey: authorize)');
        run.payCvv = !!cvv;
        $('vj-cvv').value = '';                    // a CVV is used once and never kept
    }

    async function capture() {
        run.capture = await ckoCall(`${API_BASE}/capture-payment?paymentId=${encodeURIComponent(run.pay.id)}`, {},
            { endpoint: '/payments/{id}/captures (journey)', ckoPath: `/payments/${run.pay.id}/captures`, logBody: {} });
    }

    async function chargeAgain() {
        run.mit = await pay({
            source: { id: cardId() },
            amount: amount(), currency: currency(), capture: true,
            payment_type: 'Unscheduled', merchant_initiated: true, previous_payment_id: run.pay.id,
            reference: `journey-mit-${Date.now()}`, processing_channel_id: channel(),
        }, '/payments (journey: merchant-initiated)');
    }

    // ----- Rendering -----
    function populate(pick) {
        const sel = $('vj-src');
        if (!sel || !window.SuiteVault) return;
        const cards = window.SuiteVault.cards();
        const prev = pick || sel.value;
        sel.innerHTML = cards.length
            ? cards.map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('')
            : '<option value="">No saved cards yet — create a test token</option>';
        if (cards.some(c => c.id === prev)) sel.value = prev;
        render();
    }

    const paymentLine = (p) => `<code>${esc(p.id)}</code> · ${esc(p.status || (p.approved ? 'Authorized' : 'Declined'))}${p.response_code ? ` · ${esc(p.response_code)} ${esc(p.response_summary || '')}` : ''}`;

    function render() {
        if (!$('va-journey')) return;
        const a = run.auth;
        const out = {
            token: started() ? `<code>${esc(started())}</code> ${isTok() ? (a ? '· used by the 3DS session' : '· single use, expires in 15 minutes') : 'on file'}` : '',
            auth: a ? `<code>${esc(a.id)}</code> · ${esc(a.status)}${a.flow_type ? ` (${esc(a.flow_type)})` : ''}${a.eci ? ` · eci ${esc(a.eci)}` : ''}${isTok() && a.card?.instrument_id ? ` · card is now <code>${esc(a.card.instrument_id)}</code>` : ''}` : '',
            pay: run.pay ? `${paymentLine(run.pay)}${run.pay.approved ? ` · ${esc(money(amount(), currency()))} held` : ''}` : '',
            capture: run.capture ? `Capture accepted · <code>${esc(run.capture.action_id)}</code>` : '',
            mit: run.mit ? paymentLine(run.mit) : '',
        };
        const done = { token: !!started(), auth: authOk(), pay: !!run.pay?.approved, capture: !!run.capture, mit: !!run.mit?.approved };
        const ready = { token: true, auth: done.token && !run.pay && !(isTok() && a), pay: authOk() && !run.pay, capture: done.pay && !run.capture, mit: done.pay && !run.mit };
        const failed = { auth: a && !authOk() && !['pending', 'challenged', 'processing'].includes(a.status), pay: run.pay && !run.pay.approved, mit: run.mit && !run.mit.approved };
        document.querySelectorAll('#va-journey [data-vj]').forEach(el => { el.style.display = el.dataset.vj === val('vj-mode') ? '' : 'none'; });
        $('vj-flow-tok').disabled = busy;
        STEPS.forEach(s => {
            const li = $('vj-step-' + s);
            li.classList.toggle('done', done[s]);
            li.classList.toggle('failed', !!failed[s]);
            $('vj-out-' + s).innerHTML = out[s];
            const btn = li.querySelector(':scope > button');
            if (btn) btn.disabled = busy || !ready[s];
        });
        const link = a?.status === 'challenged' || a?.status === 'pending' ? (a._links?.redirect_url?.href || a._links?.redirect?.href) : '';
        if (link) $('vj-out-auth').innerHTML += ` · <a href="${esc(link)}" target="_blank" rel="noopener">Complete the challenge ↗</a> (password <code>Checkout1!</code>)`;
        const paid = [run.pay, run.mit].filter(p => p?.approved).length;
        $('vj-score').innerHTML = paid
            ? `<strong>${paid} payment${paid > 1 ? 's' : ''} approved</strong> from one card entry. CVV re-entered by the customer: <strong>${run.payCvv ? 'once, by choice (optional field)' : 'never'}</strong>.`
            : '';
    }

    function reset() {
        generation++;
        wait?.cancel(); wait = null;
        if (spent.has(val('vj-tok').trim())) $('vj-tok').value = '';
        run = {};
        render();
    }

    async function step(btn, fn) {
        if (busy) return;
        busy = true;
        const label = btn.textContent;
        btn.textContent = 'Working…';
        render();
        try { await fn(); }
        catch (err) { console.error('[vault-journey]', err); showToast(err.message || 'Request failed', 'error'); }
        finally { busy = false; btn.textContent = label; render(); }
    }

    function init() {
        if (!$('va-journey')) return;
        const actions = { token: createToken, auth: authenticate, pay: authorize, capture, mit: chargeAgain };
        STEPS.forEach(s => {
            const btn = $('vj-step-' + s).querySelector(':scope > button');
            btn.addEventListener('click', () => step(btn, actions[s]));
        });
        $('vj-reset').addEventListener('click', reset);
        $('vj-flow-tok').addEventListener('click', () => step($('vj-flow-tok'), tokenizeFlowCard));
        $('vj-tok').addEventListener('input', () => { run = {}; render(); });      // a pasted token starts a new journey
        $('vj-mode').addEventListener('change', reset);
        ['vj-src', 'vj-amount', 'vj-currency'].forEach(id => $(id).addEventListener('change', reset));   // results belong to one token + amount
        document.addEventListener('vault:changed', () => { if (!busy) populate(); });
        populate();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

})();
