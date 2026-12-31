// =============================================
// Dual PAN fallback — third-party network token + the card number as fallback_source.
// Force a decline on the token and watch the retry on the card, or the switch to 3DS.
// Backend (existing route): POST /standalone/testlab (POST /payments, GET /payments/{id}). See docs/dual-pan.md.
// =============================================
(function () {

    const API = window.APP_CONFIG?.apiBaseUrl || '';
    const { $, esc, money } = window.Common;
    const OTHER_CARD = '4539467987109256';   // same scheme, different BIN

    // Verified on the sandbox: what each token / card pair does.
    const SCENARIOS = [
        { id: 'ok', icon: '✅', title: 'Token is approved', note: 'Nothing to rescue', token: '4242424242424242', card: '4242424242424242', code: '10000' },
        { id: 'timeout', icon: '⏱️', title: 'Token times out', note: '20068 · takes about 30 s', token: '4095254802642505', card: '4095254802640004', code: '20068' },
        { id: 'sca', icon: '🔐', title: 'Token needs 3DS', note: '20154 soft decline', token: '4500622868341387', card: '4500622868300003', code: '20154' },
        { id: 'hard', icon: '⛔', title: 'Hard decline', note: '20051 insufficient funds', token: '4544249167673670', card: '4544249167673670', code: '20051' },
    ];
    const OPTIONS = {
        who: [['cit', 'Customer (CIT)'], ['mit', 'Merchant (MIT)']],
        fb: [['send', 'Send the card'], ['none', 'Leave it out'], ['other', 'A different card']],
    };
    const state = { sc: 'timeout', who: 'cit', fb: 'send' };
    let run = null;
    let busy = false;

    const sc = (id = state.sc) => SCENARIOS.find(s => s.id === id);
    const toast = (m, t) => window.showToast?.(m, t);
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const last4 = (n) => `•• ${String(n).slice(-4)}`;
    const spaced = (n) => n.replace(/(.{4})/g, '$1 ').trim();

    // What should happen. path: none | retry | upgrade ; end: approved | declined
    function expected(s = sc(), who = state.who, fb = state.fb) {
        if (s.id === 'ok') return { path: 'none', end: 'approved', text: 'Approved on the token. The card is never used.' };
        if (s.id === 'hard') return { path: 'none', end: 'declined', text: 'Declined on the token. A hard decline is not retried on the card.' };
        if (fb === 'none') return { path: 'none', end: 'declined', text: `Declined ${s.code} on the token. With no card there is nothing to fall back to.` };
        if (fb === 'other') return { path: 'none', end: 'declined', text: `Declined ${s.code} on the token. A card that doesn’t match the token is ignored.` };
        if (s.id === 'timeout') return { path: 'retry', end: 'approved', text: 'The token times out, Checkout.com retries on the card, and it is approved.' };
        if (who === 'mit') return { path: 'none', end: 'declined', text: 'Declined 20154 on the token. No 3DS switch: a merchant-initiated payment has no customer to challenge.' };
        return { path: 'upgrade', end: 'approved', text: 'The token is soft-declined, Checkout.com switches to 3DS, and the card is approved.' };
    }

    // =====================================================================
    // Request
    // =====================================================================
    const returnUrl = (r) => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}passkey-return.html?r=${r}`;

    function requestBody() {
        const s = sc(), year = new Date().getFullYear() + 4;
        return {
            source: { type: 'network_token', token: s.token, token_type: 'vts', expiry_month: 12, expiry_year: year, cryptogram: 'hv8mUFzPzRZoCAAAAAEQBDMAAAA=', eci: '05' },
            ...(state.fb === 'none' ? {} : { fallback_source: { type: 'card', number: state.fb === 'other' ? OTHER_CARD : s.card, expiry_month: 12, expiry_year: year, cvv: '100' } }),
            amount: 1000, currency: 'GBP', processing_channel_id: window.APP_CONFIG?.processingChannelId,
            reference: `DUALPAN-${Date.now().toString(36).toUpperCase()}`,
            ...(state.who === 'mit'
                ? { merchant_initiated: true, payment_type: 'Recurring' }
                : { '3ds': { enabled: false, allow_upgrade: true }, success_url: returnUrl('success'), failure_url: returnUrl('failure') }),
        };
    }

    async function call(method, path, body, idempotencyKey) {
        try {
            const res = await fetch(`${API}/standalone/testlab`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, path, ...(body ? { body } : {}), ...(idempotencyKey ? { idempotencyKey } : {}) }) });
            return await res.json();
        } catch (e) { return null; }
    }
    function logCko(env, label, req) {
        const [method, url] = env.upstream.split(' ');
        addToApiLog(method, label, env.upstream_status, req || {}, env.data, url);
    }

    // =====================================================================
    // Run
    // =====================================================================
    async function start() {
        if (busy) return;
        stop();
        busy = true; $('dp-run').disabled = true;
        const me = run = { sc: state.sc, who: state.who, fb: state.fb, started: Date.now(), replays: 0, payment: null };
        const body = requestBody();
        const key = `dualpan-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
        me.timer = setInterval(() => { const el = $('dp-clock'); if (el) el.textContent = `${Math.round((Date.now() - me.started) / 1000)} s`; }, 500);
        paint();
        try {
            let env = null;
            // The backend stops waiting at 25 s. Replaying the same key returns the result without paying twice.
            for (let i = 0; i < 8 && run === me; i++) {
                if (i) { me.replays = i; paint(); await sleep(4000); }
                env = await call('POST', '/payments', body, key);
                if (env?.upstream && env.upstream_status !== 429) break;
                if (env?.upstream_status === 0 && /allowlist|sandbox account|not valid/.test(env.data?.error || '')) break;
                env = null;
            }
            if (run !== me) return;
            if (!env?.upstream) throw new Error('No response from Checkout.com — try again.');
            logCko(env, `/payments · dual PAN · key ${key.slice(0, 14)}…`, body);
            const d = env.data || {};
            if (env.upstream_status >= 400 || !d.id) throw new Error((d.error_codes || [d.error_type || 'Request failed']).join(', '));
            me.first = d;
            if (d.status === 'Pending' && d._links?.redirect) { showStage(d._links.redirect.href); watch(me); }
            else { me.payment = d; me.finished = true; }
        } catch (e) {
            if (run === me) me.error = e.message;
            toast(e.message, 'error');
        } finally {
            if (me.finished || me.error) clearInterval(me.timer);
            busy = false; $('dp-run').disabled = false;
            if (run === me) { paint(); if (me.finished) $('dp-flow').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
        }
    }

    function watch(me) {
        let ticks = 0;
        me.poll = setInterval(async () => {
            if (run !== me || ++ticks > 90) return clearInterval(me.poll);
            await finish(me);
        }, 4000);
    }

    // After 3DS: read the payment to see which credential it ended on.
    async function finish(me) {
        if (run !== me || me.finished || me.checking) return;
        me.checking = true;
        const env = await call('GET', `/payments/${me.first.id}`);
        me.checking = false;
        if (run !== me || me.finished || !env?.upstream || env.upstream_status >= 400 || env.data?.status === 'Pending') return;
        logCko(env, '/payments/{id} · after 3DS');
        me.payment = env.data;
        me.finished = true;
        clearInterval(me.poll); clearInterval(me.timer);
        closeStage();
        paint();
        $('dp-flow').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    window.addEventListener('message', (ev) => {
        if (ev.origin !== location.origin || ev.data?.type !== 'cko-passkey-return' || !run?.first) return;
        if (ev.source !== document.querySelector('#dp-frame iframe')?.contentWindow) return;
        closeStage();   // the customer is back: show the outcome, not the return page
        finish(run);
    });

    function showStage(href) {
        $('dp-open').href = href;
        $('dp-stage').style.display = '';
        const frame = document.createElement('iframe');
        frame.title = '3D Secure';
        frame.src = href;
        $('dp-frame').innerHTML = '';
        $('dp-frame').appendChild(frame);
        $('dp-stage').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    function closeStage() { $('dp-stage').style.display = 'none'; $('dp-frame').innerHTML = ''; }
    function stop() {
        clearInterval(run?.timer); clearInterval(run?.poll);
        run = null;
        closeStage();
    }

    // =====================================================================
    // Drawing
    // =====================================================================
    // Two lanes: the token attempt, what Checkout.com did next, the card attempt.
    function flow() {
        const me = run;
        const s = sc(me?.sc), exp = expected(s, me?.who || state.who, me?.fb || state.fb);
        const p = me?.payment, first = me?.first;
        const card = (me?.fb || state.fb) === 'none' ? null : (me?.fb || state.fb) === 'other' ? OTHER_CARD : s.card;
        const usedCard = !!p?.processing?.fallback_source_used;
        const upgraded = !!(p?.['3ds']?.upgrade_reason || first?.['3ds']?.upgrade_reason);

        let t = ['', 'waiting to pay'], link = ['', exp.path === 'retry' ? 'retry' : exp.path === 'upgrade' ? '3DS switch' : '—'], c = card ? ['', 'on standby'] : ['off', 'not sent'];
        if (me && !me.finished && !me.error) {
            if (first?.status === 'Pending') { t = ['bad', 'soft-declined']; link = ['go', 'switched to 3DS']; c = ['wait', 'customer in 3DS']; }
            else { t = ['wait', me.replays ? 'still processing — replaying the same key' : 'processing']; }
        } else if (me?.error) {
            t = ['bad', me.error];
        } else if (p) {
            if (usedCard) {
                t = ['bad', `failed (this test token returns ${s.code})`];
                link = ['go', upgraded ? 'switched to 3DS' : 'retried automatically'];
                c = [p.approved ? 'good' : 'bad', p.approved ? `approved ${p.response_code || ''}` : `declined ${p.response_code || p.status}`];
            } else {
                t = [p.approved ? 'good' : 'bad', p.approved ? `approved ${p.response_code || ''}` : `declined ${p.response_code || ''}`];
                link = ['off', p.approved ? 'no retry needed' : 'no retry'];
                c = card ? ['off', 'not used'] : ['off', 'not sent'];
            }
        }
        const lane = (ico, name, num, [cls, text]) => `<div class="dp-lane ${cls}"><span class="ico">${ico}</span><b>${name}</b><code>${num ? last4(num) : '—'}</code><span>${esc(text)}</span></div>`;
        $('dp-flow').innerHTML = `<div class="dp-flow">
            ${lane('🪙', 'Network token', s.token, t)}
            <div class="dp-link ${link[0]}"><i>➜</i><span>${esc(link[1])}</span>${me && !me.finished && !me.error ? '<em id="dp-clock">0 s</em>' : ''}</div>
            ${lane('💳', 'Card number', card, c)}
        </div>`;
        const clock = $('dp-clock'); if (clock && me) clock.textContent = `${Math.round((Date.now() - me.started) / 1000)} s`;
    }

    function result() {
        const me = run, box = $('dp-result');
        if (!me?.finished) { box.innerHTML = ''; return; }
        const p = me.payment, pr = p.processing || {}, exp = expected(sc(me.sc), me.who, me.fb);
        const usedCard = !!pr.fallback_source_used;
        const matched = !!p.approved === (exp.end === 'approved') && usedCard === (exp.path !== 'none');
        const title = p.approved
            ? `${money(p.amount, p.currency)} approved on the ${usedCard ? 'card number' : 'network token'}`
            : `Declined ${p.response_code || ''} — ${p.response_summary || p.status}`;
        const sub = usedCard ? 'The fallback card saved this payment.' : p.approved ? 'The fallback was not needed.' : 'Nothing was retried on the card.';
        const chips = [['pan_type_processed', pr.pan_type_processed], ['fallback_source_used', pr.fallback_source_used === undefined ? 'not returned' : String(pr.fallback_source_used)], ['upgrade_reason', p['3ds']?.upgrade_reason]].filter(([, x]) => x);
        const rows = [['status', p.status], ['response_code', p.response_code], ['response_summary', p.response_summary], ['3ds.eci', p['3ds']?.eci || p.eci], ['3ds.challenged', p['3ds']?.challenged === undefined ? undefined : String(p['3ds'].challenged)], ['replays of the same key', me.replays || undefined], ['payment', p.id]];
        const compare = me.fb === 'send' && usedCard;
        box.innerHTML = `
            <div class="pk-verdict ${p.approved ? '' : 'bad'}" role="status">
                <span class="ico">${p.approved ? (usedCard ? '🛟' : '✅') : '❌'}</span>
                <div class="txt"><b>${esc(title)}</b><span>${esc(sub)}</span>
                    <div class="pk-chips">${chips.map(([k, x]) => `<em>${esc(k)} <strong>${esc(x)}</strong></em>`).join('')}</div></div>
                <div class="pk-actions">
                    ${compare ? '<button type="button" class="main-button" id="dp-compare">Now try without the card →</button>' : ''}
                    <button type="button" class="copy-btn" id="dp-again">↻ Run again</button>
                </div>
            </div>
            ${matched ? '' : `<p class="dp-mismatch">⚠️ Different from what this screen expected: “${esc(exp.text)}” Sandbox behaviour may have changed.</p>`}
            <details class="pk-request"><summary>All response fields</summary>
                <dl class="pk-rows">${rows.filter(([, x]) => x !== undefined && x !== null && x !== '').map(([k, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join('')}</dl></details>`;
        $('dp-again').addEventListener('click', start);
        $('dp-compare')?.addEventListener('click', () => { state.fb = 'none'; paintChoices(); start(); });
    }

    function paint() { flow(); result(); }
    function paintChoices() {
        $('dp-cards').innerHTML = SCENARIOS.map(s => `<button type="button" class="pk-card${s.id === state.sc ? ' active' : ''}" data-sc="${s.id}" aria-pressed="${s.id === state.sc}">
            <span class="ico">${s.icon}</span><b>${esc(s.title)}</b><span>${esc(s.note)}</span><small>token</small><code>${spaced(s.token)}</code><small>card</small><code>${spaced(s.card)}</code></button>`).join('');
        Object.entries(OPTIONS).forEach(([k, list]) => {
            $(`dp-${k}`).innerHTML = list.map(([v, label]) => `<button type="button" class="${state[k] === v ? 'active' : ''}" data-k="${k}" data-v="${v}" aria-pressed="${state[k] === v}">${esc(label)}</button>`).join('');
        });
        const exp = expected();
        $('dp-expect').innerHTML = `<b>You should see:</b> ${esc(exp.text)}`;
        const b = requestBody();
        b.reference = 'DUALPAN-…';
        $('dp-preview').textContent = `POST /payments\nCko-Idempotency-Key: …\n\n${JSON.stringify(b, null, 2)}`;
    }

    function choose(change) {
        if (busy) return;
        stop();
        Object.assign(state, change);
        paintChoices(); paint();
    }

    function init() {
        if (!$('dp-cards')) return;
        $('dp-cards').addEventListener('click', (e) => { const b = e.target.closest('[data-sc]'); if (b) choose({ sc: b.dataset.sc }); });
        $('dp-options').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) choose({ [b.dataset.k]: b.dataset.v }); });
        $('dp-run').addEventListener('click', start);
        paintChoices(); paint();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
