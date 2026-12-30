// =============================================
// Passkeys — demo Visa scheme passkeys: enrol, verify, fallback, on the hosted 3DS session or the Payments API.
// Backend (existing routes): POST /standalone/sessions, GET /standalone/session, POST /standalone/testlab.
// Sandbox passkey is mocked and triggered by specific card numbers. See docs/passkeys.md.
// =============================================
(function () {

    const API = window.APP_CONFIG?.apiBaseUrl || '';
    const { $, val, esc, money } = window.Common;
    const ALLOW = 'payment *; publickey-credentials-get *; publickey-credentials-create *';
    const DONE_KEY = 'cko-passkey-enrolled';

    const CARDS = [
        { id: 'enrol', pan: '4124820000000012', icon: '🆕', title: 'First time: create a passkey', steps: 'Password challenge → “Create a passkey”', hint: 'Password on the page: Checkout1!' },
        { id: 'verify', pan: '4124820000000020', icon: '👆', title: 'Returning: pay with passkey', steps: 'Fingerprint / face instead of a password', hint: 'Run “First time” on this device before this one' },
        { id: 'frictionless', pan: '4556880000000005', icon: '⚡', title: 'Frictionless', steps: 'No challenge at all', hint: 'This demo account reports passkey “experience_disabled” for this card' },
    ];
    const OPTIONS = {
        path: [['session', 'Hosted 3DS session'], ['payment', 'Payments API']],
        pref: [['passkey', '["passkey","3ds"]'], ['3ds', '["3ds"]'], ['omit', 'omit']],
        view: [['embed', 'Embedded here'], ['tab', 'New tab']],
        allow: [['yes', 'Yes'], ['no', 'No (see it fail)']],
    };
    const state = { card: 'enrol', path: 'session', pref: 'passkey', view: 'embed', allow: 'yes' };
    let run = null;      // { id, path, card, data, payment, returned, timer, popup }
    let busy = false;

    const card = () => CARDS.find(c => c.id === state.card);
    const toast = (m, t) => window.showToast?.(m, t);
    const prefArray = () => state.pref === 'omit' ? undefined : state.pref === '3ds' ? ['3ds'] : ['passkey', '3ds'];
    const enrolled = () => { try { return localStorage.getItem(DONE_KEY) === '1'; } catch (e) { return false; } };

    // =====================================================================
    // Requests
    // =====================================================================
    const returnUrl = (r) => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}passkey-return.html?r=${r}`;

    function requestBody() {
        const amount = Number(val('pk-amount')) || 1000, currency = val('pk-currency'), email = val('pk-email').trim();
        const channel = window.APP_CONFIG?.processingChannelId;
        const source = { type: 'card', number: card().pan, expiry_month: 12, expiry_year: new Date().getFullYear() + 4 };
        if (state.path === 'session') {
            return {
                source: { ...source, email }, amount, currency, processing_channel_id: channel,
                authentication_type: 'regular', authentication_category: 'payment', challenge_indicator: 'no_preference',
                transaction_type: 'goods_service', reference: `PASSKEY-${Date.now().toString(36).toUpperCase()}`,
                completion: { type: 'hosted', success_url: returnUrl('success'), failure_url: returnUrl('failure') },
                ...(prefArray() ? { preferred_experiences: prefArray() } : {}),
            };
        }
        return {
            source: { ...source, cvv: '100' }, amount, currency, processing_channel_id: channel,
            reference: `PASSKEY-${Date.now().toString(36).toUpperCase()}`, customer: { email },
            '3ds': { enabled: true }, ...(prefArray() ? { authentication: { preferred_experiences: prefArray() } } : {}),
            success_url: returnUrl('success'), failure_url: returnUrl('failure'),
        };
    }

    async function envelope(url, init) {
        let env = null;
        try { env = await (await fetch(url, init)).json(); } catch (e) { /* handled below */ }
        if (!env || env.upstream_status === undefined) throw new Error('The backend is not reachable.');
        if (!env.upstream) throw new Error(env.data?.error || 'Request refused');
        return env;
    }
    const logCko = (env, label, req) => {
        const [method, url] = env.upstream.split(' ');
        addToApiLog(method, label, env.upstream_status, req || {}, env.data, url);
    };
    const post = (path, body) => envelope(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const gateway = (method, path, body) => post('/standalone/testlab', { method, path, ...(body ? { body } : {}) });
    const getSession = (id) => envelope(`${API}/standalone/session?id=${encodeURIComponent(id)}`);

    const failText = (d) => (d?.error_codes || [d?.error_type || d?.error || 'Request failed']).join(', ');

    // =====================================================================
    // Run
    // =====================================================================
    async function start() {
        if (busy) return;
        if (state.path === 'session' && !val('pk-email').trim()) return toast('Enter a customer email — passkeys need it', 'error');
        stop();
        busy = true; $('pk-run').disabled = true;
        const me = run = { path: state.path, card: state.card, data: null, payment: null, returned: null, view: state.view };
        // opened inside the click so the browser doesn't block it
        if (me.view === 'tab') me.popup = window.open('', 'cko-passkey');
        paint();
        try {
            const body = requestBody();
            const env = me.path === 'session' ? await post('/standalone/sessions', body) : await gateway('POST', '/payments', body);
            logCko(env, me.path === 'session' ? '/sessions · passkey' : '/payments · passkey', body);
            if (run !== me) return;
            const d = env.data || {};
            me.id = d.id; me.data = d;
            if (env.upstream_status >= 400 || !d.id) { me.error = failText(d); me.popup?.close(); return paint(); }
            const href = (d._links?.redirect_url || d._links?.redirect)?.href;
            if (me.path === 'session') await refresh(me, { log: false });
            if (run !== me) return;
            if (!href) { me.popup?.close(); return await finish(me); }   // frictionless: nothing for the customer to do
            me.href = href;
            showStage(me, href);
            watch(me);
        } catch (e) {
            if (run === me) { me.error = e.message; me.popup?.close(); }
            toast(e.message, 'error');
        } finally {
            busy = false; $('pk-run').disabled = false;
            paint();
        }
    }

    // Reads the session or payment; logs it only when asked (the poll would otherwise flood the log).
    async function refresh(me, { log }) {
        const env = me.path === 'session' ? await getSession(me.id) : await gateway('GET', `/payments/${me.id}`);
        if (env.upstream_status >= 400 || !env.data) return;
        if (log) logCko(env, me.path === 'session' ? '/sessions/{id} · passkey result' : '/payments/{id} · passkey result');
        if (me.path === 'session') me.data = { ...me.data, ...env.data };
        else me.payment = env.data;
    }

    const isFinal = (me) => me.path === 'session'
        ? ['approved', 'declined', 'attempted', 'rejected', 'unavailable', 'expired'].includes(me.data?.status)
        : !!me.payment && me.payment.status !== 'Pending';

    function watch(me) {
        let ticks = 0;
        me.timer = setInterval(async () => {
            if (run !== me || ++ticks > 180) return clearInterval(me.timer);
            if (me.checking) return;
            me.checking = true;
            try { await refresh(me, { log: false }); if (run === me && isFinal(me)) await finish(me); }
            catch (e) { /* next tick */ }
            me.checking = false;
        }, 4000);
    }

    async function finish(me) {
        clearInterval(me.timer);
        if (me.finished || run !== me) return;
        me.finished = true;
        await refresh(me, { log: true }).catch(() => { me.finished = false; });
        if (run !== me) return;
        markEnrolled(me);
        paint();
    }
    const succeeded = (me) => me.path === 'session' ? me.data?.status === 'approved' : !!me.payment?.approved;
    // the customer is finished only once the page has redirected back (or there was no page at all)
    const customerDone = (me) => !!me.returned || !me.href || me.data?.flow_type === 'frictionless';
    function markEnrolled(me) {
        if (me.card !== 'enrol' || state.pref === '3ds' || !succeeded(me) || !customerDone(me)) return;
        try { localStorage.setItem(DONE_KEY, '1'); } catch (e) { /* ignore */ }
        paintCards();
    }

    window.addEventListener('message', (ev) => {
        if (ev.origin !== location.origin || ev.data?.type !== 'cko-passkey-return' || !run?.id) return;
        const frame = document.querySelector('#pk-frame iframe');
        if (ev.source !== frame?.contentWindow && ev.source !== run.popup) return;
        const me = run;
        me.returned = ev.data.result === 'success' ? 'success_url' : 'failure_url';
        if (ev.source === me.popup) me.popup.close();
        if (me.finished) { markEnrolled(me); paint(); } else finish(me);
    });

    async function authorise() {
        const me = run;
        if (!me || me.path !== 'session' || me.data?.status !== 'approved' || me.authorising || me.auth) return;
        me.authorising = true; paint();
        const body = {
            source: { type: 'card', number: CARDS.find(c => c.id === me.card).pan, expiry_month: 12, expiry_year: new Date().getFullYear() + 4 },
            amount: me.data.amount, currency: me.data.currency, processing_channel_id: window.APP_CONFIG?.processingChannelId,
            reference: me.data.reference, '3ds': { enabled: true, authentication_id: me.id },
        };
        try {
            const env = await gateway('POST', '/payments', body);
            logCko(env, '/payments · authorise passkey session', body);
            me.auth = env.data || {};
        } catch (e) { toast(e.message, 'error'); }
        me.authorising = false;
        paint();
    }

    // =====================================================================
    // Customer page
    // =====================================================================
    function showStage(me, href) {
        $('pk-open').href = href;
        $('pk-stage').style.display = '';
        const box = $('pk-frame');
        box.innerHTML = '';
        if (me.view === 'tab') {
            $('pk-allow-code').textContent = 'Full-page redirect — no iframe permissions needed';
            if (me.popup && !me.popup.closed) me.popup.location = href;
            else box.innerHTML = '<p class="pk-blocked">Your browser blocked the new tab — use the link above.</p>';
            return;
        }
        const frame = document.createElement('iframe');
        frame.title = 'Checkout.com hosted authentication';
        if (state.allow === 'yes') frame.setAttribute('allow', ALLOW);   // must be set before src
        frame.src = href;
        box.appendChild(frame);
        $('pk-stage').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        $('pk-allow-code').textContent = state.allow === 'yes' ? `<iframe allow="${ALLOW}">` : '<iframe> without allow — the passkey prompt is blocked';
    }

    function stop() {
        if (run?.timer) clearInterval(run.timer);
        run?.popup?.close?.();
        run = null;
        $('pk-stage').style.display = 'none';
        $('pk-frame').innerHTML = '';
    }

    // =====================================================================
    // Drawing
    // =====================================================================
    // passkey availability: sessions report it as data.preferred_experiences.passkey; the Payments API does not report it
    const passkeyInfo = (me) => me?.path === 'session' ? me.data?.preferred_experiences?.passkey : undefined;

    function journey() {
        const me = run, d = me?.data || {}, p = me?.payment || {};
        const pk = passkeyInfo(me);
        const created = !!me?.id, done = !!me?.finished;
        const ok = me?.path === 'session' ? d.status === 'approved' : !!p.approved;
        const nodes = [
            ['🧾', state.path === 'session' ? 'Create session' : 'Request payment', me?.error ? ['stop', me.error] : created ? ['pass', me.path === 'session' ? '202 · ' + me.id.slice(0, 12) + '…' : d.status] : me ? ['wait', 'sending…'] : ['', '']],
            ['🔑', 'Passkey offered?', !created ? ['', ''] : me.path === 'payment' ? ['skip', 'not reported by this API'] : !pk ? ['skip', state.pref === 'omit' ? 'left to Checkout.com' : 'not requested'] : pk.status === 'unavailable' ? ['stop', (pk.reason || []).join(', ') || 'unavailable'] : ['pass', pk.status]],
            ['🧑', 'Customer', !created ? ['', ''] : done && customerDone(me) ? ['pass', !me.href || d.flow_type === 'frictionless' ? 'nothing to do' : 'redirected back'] : ['wait', done ? 'still on the hosted page' : 'on the hosted page']],
            ['🏁', 'Authentication', !done ? ['', ''] : ok ? ['pass', me.path === 'session' ? `approved · ECI ${d.eci || '—'}` : `${p.status}`] : ['stop', me.path === 'session' ? d.status : `${p.status} ${p.actions?.[0]?.response_code || ''}`]],
            ['💳', 'Authorise', me?.auth ? (me.auth.approved ? ['pass', `${me.auth.response_code} ${me.auth.status}`] : ['stop', me.auth.response_code || failText(me.auth)]) : done && ok ? (me.path === 'payment' ? ['pass', 'same request'] : ['wait', 'your next call']) : ['', '']],
        ];
        $('pk-journey').innerHTML = nodes.map(([ico, name, [cls, sub]]) => `<div class="pk-node ${cls}"><div class="dot">${ico}</div><b>${esc(name)}</b><span>${esc(sub || '')}</span></div>`).join('');
    }

    // The verdict in plain words: what happened, then what to do next; raw fields stay folded away.
    function verdict(me) {
        const d = me.data || {}, p = me.payment || {};
        if (!succeeded(me)) return { tone: 'bad', icon: '❌', title: `Authentication ${String(me.path === 'session' ? d.status : p.status).toLowerCase()}`, sub: 'Do not authorise. Ask the customer to try again or use another payment method.' };
        if (!customerDone(me)) return { tone: 'wait', icon: '⏳', title: 'Approved — but the customer is still on the page', sub: 'Finish the step above (for example “Create a passkey”).' };
        const back = me.returned ? `The customer is back on your ${me.returned}.` : 'No customer step was needed.';
        if (me.path === 'payment') return { tone: 'good', icon: '✅', title: `Paid ${money(p.amount, p.currency)}`, sub: `${back} Authentication and payment happened in the same request.` };
        if (me.auth?.approved) return { tone: 'good', icon: '🎉', title: `Payment authorised — ${money(d.amount, d.currency)}`, sub: `${me.auth.response_code} ${me.auth.status} · ${me.auth.id}` };
        if (me.auth) return { tone: 'bad', icon: '❌', title: 'Authorisation declined', sub: `${me.auth.response_code || failText(me.auth)} ${me.auth.response_summary || ''}` };
        return { tone: 'good', icon: '✅', title: 'Customer authenticated', sub: `${back} No money has moved yet — authorise next.` };
    }

    function result() {
        const me = run, box = $('pk-result');
        if (!me?.finished) { box.innerHTML = ''; return; }
        const d = me.data || {}, p = me.payment || {}, v = verdict(me), pk = passkeyInfo(me);
        const chips = (me.path === 'session'
            ? [['ECI', d.eci], ['Flow', d.flow_type], ['Passkey offered', pk ? (pk.status === 'unavailable' ? 'no' : 'yes') : null]]
            : [['ECI', p.eci || p['3ds']?.eci], ['3DS', p['3ds']?.version], ['Status', p.status]]).filter(([, x]) => x);
        const rows = me.path === 'session'
            ? [['status', d.status], ['experience', d.experience], ['flow_type', d.flow_type], ['eci', d.eci], ['cryptogram', d.cryptogram], ['passkey', pk ? [pk.status, ...(pk.reason || [])].join(' · ') : state.pref === 'omit' ? 'left to Checkout.com' : 'not requested'], ['returned to', me.returned], ['session', me.id]]
            : [['status', p.status], ['approved', String(!!p.approved)], ['amount', money(p.amount, p.currency)], ['eci', p.eci || p['3ds']?.eci], ['3ds.version', p['3ds']?.version], ['returned to', me.returned], ['payment', me.id]];
        const canAuthorise = me.path === 'session' && d.status === 'approved' && !me.auth;
        const next = me.card === 'enrol' && succeeded(me) && customerDone(me);
        const passkeyCard = me.card !== 'frictionless' && state.pref !== '3ds' && succeeded(me);
        const open = box.querySelector('details')?.open;
        box.innerHTML = `
            <div class="pk-verdict ${v.tone}" role="status">
                <span class="ico">${v.icon}</span>
                <div class="txt"><b>${esc(v.title)}</b><span>${esc(v.sub)}</span>
                    <div class="pk-chips">${chips.map(([k, x]) => `<em>${esc(k)} <strong>${esc(x)}</strong></em>`).join('')}</div></div>
                <div class="pk-actions">
                    ${canAuthorise ? `<button type="button" class="main-button" id="pk-auth" ${me.authorising ? 'disabled' : ''}>${me.authorising ? 'Authorising…' : 'Authorise payment'}</button>` : ''}
                    ${next ? `<button type="button" class="${canAuthorise ? 'copy-btn' : 'main-button'}" id="pk-next">Next: pay with the passkey →</button>` : ''}
                    <button type="button" class="copy-btn" id="pk-again">↻ Run again</button>
                </div>
            </div>
            ${passkeyCard ? `<p class="pk-hint">ℹ️ Was the passkey used? The API does not say${me.path === 'session' ? ' (<code>experience</code> still reads <code>3ds</code>)' : ''} — check the payment in the Dashboard.</p>` : ''}
            <details class="pk-request"${open ? ' open' : ''}><summary>All response fields</summary>
                <dl class="pk-rows">${rows.filter(([, x]) => x !== undefined && x !== null && x !== '').map(([k, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join('')}</dl></details>`;
        $('pk-auth')?.addEventListener('click', authorise);
        $('pk-again')?.addEventListener('click', start);
        $('pk-next')?.addEventListener('click', () => { stop(); state.card = 'verify'; paintAll(); $('pk-cards').scrollIntoView({ behavior: 'smooth' }); });
    }

    // Once the customer is back, the hosted page has done its job: close it and bring the outcome into view (once).
    function closeStage() {
        const me = run;
        if (!me?.finished || !customerDone(me) || me.closed) return;
        me.closed = true;
        $('pk-stage').style.display = 'none';
        $('pk-frame').innerHTML = '';
        $('pk-journey').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function preview() {
        const b = requestBody();
        b.reference = 'PASSKEY-…';
        $('pk-preview').textContent = `POST ${state.path === 'session' ? '/sessions' : '/payments'}\n\n${JSON.stringify(b, null, 2)}`;
    }
    function paint() { journey(); result(); closeStage(); }
    function paintCards() {
        $('pk-cards').innerHTML = CARDS.map(c => `<button type="button" class="pk-card${c.id === state.card ? ' active' : ''}" data-card="${c.id}" aria-pressed="${c.id === state.card}">
            <span class="ico">${c.icon}</span><b>${esc(c.title)}${c.id === 'enrol' && enrolled() ? ' <i title="Done on this device">✓</i>' : ''}</b>
            <span>${esc(c.steps)}</span><code>${c.pan.replace(/(.{4})/g, '$1 ').trim()}</code><small>${esc(c.hint)}</small></button>`).join('');
    }
    function paintOptions() {
        Object.entries(OPTIONS).forEach(([key, list]) => {
            $(`pk-${key}`).innerHTML = list.map(([v, label]) => `<button type="button" class="${state[key] === v ? 'active' : ''}" data-k="${key}" data-v="${v}" aria-pressed="${state[key] === v}">${esc(label)}</button>`).join('');
        });
        $('pk-allow-box').style.display = state.view === 'embed' ? '' : 'none';
    }
    function paintAll() { paintCards(); paintOptions(); preview(); paint(); }

    function init() {
        if (!$('pk-cards')) return;
        $('pk-cards').addEventListener('click', (e) => { const b = e.target.closest('[data-card]'); if (b && !busy) { stop(); state.card = b.dataset.card; paintAll(); } });
        document.querySelector('#passkeys-tab .pk-options').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b && !busy) { stop(); state[b.dataset.k] = b.dataset.v; paintAll(); } });
        ['pk-email', 'pk-amount', 'pk-currency'].forEach(id => $(id).addEventListener('input', preview));
        $('pk-run').addEventListener('click', start);
        $('pk-reset').addEventListener('click', () => { stop(); try { localStorage.removeItem(DONE_KEY); } catch (e) { /* ignore */ } paintAll(); });
        paintAll();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
