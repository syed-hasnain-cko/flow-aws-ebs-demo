// =============================================
// Test Lab — pick a documented test card, watch where the payment stops, flag it if it differs from the docs;
// and see exactly when Cko-Idempotency-Key replays a response.
// Backend: POST /standalone/testlab (testlab-routes.js); 3DS uses /standalone/sessions. Catalog: test-lab-cards.js + data.js.
// =============================================
(function () {

    const API = window.APP_CONFIG?.apiBaseUrl || '';
    const { $, esc, money } = window.Common;
    const channel = () => window.APP_CONFIG?.processingChannelId;
    const CODES = () => window.TestLabCards.CODES;

    // =====================================================================
    // Catalog
    // =====================================================================
    const CATS = [['declines', '⛔ Declines'], ['approvals', '✅ Approvals'], ['threeds', '🔐 3DS'], ['aft', '💱 AFT'], ['payouts', '💸 Payouts'], ['special', '🧩 Scenarios']];
    const EURO = 'AD AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK'.split(' ');
    const BRAND = { visa: '#1a47b8', mastercard: '#e8590c', amex: '#0891b2', discover: '#d97706', diners: '#475569', jcb: '#15803d', unionpay: '#be123c', cartes: '#6d28d9' };
    const brandKey = (s) => /^CB|Cartes/i.test(s) ? 'cartes' : s.split(/[ (]/)[0].toLowerCase();
    const flag = (c) => c ? String.fromCodePoint(...[...c].map(ch => 127397 + ch.charCodeAt(0))) : '🌐';
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    const country = (c) => c ? names.of(c) : 'Country not listed';

    function catalog() {
        const T = window.TestLabCards;
        const list = [];
        const add = (cat, c) => list.push({ flow: 'pay', type: '', ...c, cat, i: list.length, label: c.label || CODES()[c.code] || c.code });
        T.declines.forEach(c => add('declines', c.aft ? { ...c, flow: 'aft' } : c));
        T.approvals.forEach(c => add('approvals', c));
        T.special.forEach(c => add('special', { ...c, label: c.group }));
        SUITE_3DS_GROUPS.forEach(g => g.cards.forEach(c => add('threeds', { ...c, flow: '3ds', group: g.flow, code: g.likelyStatus.replace(' (challenged)', ''), label: `${g.flow === 'challenge' ? 'Challenge' : 'Frictionless'} · ${g.result}` })));
        SUITE_NON_3DS_CARDS.cards.forEach(c => add('threeds', { ...c, flow: 'non3ds', group: 'not enabled', code: '20150' }));
        AFT_TEST_CARDS.forEach(c => { const code = /20057/.test(c.expect) ? '20057' : /20154/.test(c.expect) ? '20154' : '10000'; add('aft', { scheme: c.scheme, number: c.number, country: c.country, type: c.type, flow: 'aft', code }); });
        Object.entries(PAYOUT_TEST_CARDS).forEach(([s, groups]) => groups.forEach(g => g.cards.forEach(c =>
            add('payouts', { scheme: s === 'visa' ? 'Visa' : 'Mastercard', number: c.number, country: c.country, type: 'Debit', flow: 'payout', code: g.responseCode }))));
        return list;
    }

    // =====================================================================
    // HTTP — one Checkout.com call; the API log shows only that exchange
    // =====================================================================
    async function cko(path, body, { method = 'POST', key } = {}) {
        let env;
        try {
            const res = await fetch(`${API}/standalone/testlab`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, path, ...(body ? { body } : {}), ...(key ? { idempotencyKey: key } : {}) }) });
            env = await res.json();
        } catch (e) { env = null; }
        if (!env || env.upstream_status === undefined) throw new Error('Test Lab backend is not reachable — has the Lambda with /standalone/testlab been deployed?');
        if (!env.upstream) throw new Error(env.data?.error || 'Request refused');
        addToApiLog(method, `${path}${key ? ` · key ${key.slice(0, 8)}…` : ''}`, env.upstream_status, body || {}, env.data, env.upstream.split(' ')[1], { duration_ms: env.duration_ms, request_id: env.cko_request_id });
        return env;
    }

    // =====================================================================
    // Journey drawing
    // =====================================================================
    const NODES = (card) => [['you', '🧑‍💻', 'Your server'], ['cko', '🛂', 'Checkout.com'], ['risk', '🛡️', 'Risk & rules'], ['tds', '🔐', '3DS'],
        ['scheme', '🌐', card.scheme], ['issuer', '🏦', `${flag(card.country)} Issuing bank`], ['result', '🏁', 'Result']];

    // Where did it stop? Read from the HTTP status and response code — Checkout.com does not report the hops themselves.
    function stopAt(env) {
        const d = env.data || {}, code = d.response_code;
        if (env.upstream_status >= 400 || d.error_codes) return { at: 'cko', text: (d.error_codes || [d.error_type || env.upstream_status]).join(', ') };
        if (d.status === 'Pending' && d._links?.redirect) return { at: 'tds', wait: true, text: 'waiting for the cardholder' };
        if (/^4/.test(code || '')) return { at: 'risk', text: `${code} ${d.response_summary || ''}` };
        if (code === '20150') return { at: 'tds', text: `${code} ${d.response_summary || ''}` };
        if (d.approved === false || (code && code !== '10000')) return { at: 'issuer', text: `${code || d.status} ${d.response_summary || ''}` };
        return { at: null, text: `${code || d.status || env.upstream_status} ${d.response_summary || ''}` };
    }
    function journeyHtml(card, stop, { tds = false } = {}) {
        const nodes = NODES(card);
        const stopIdx = stop.at ? nodes.findIndex(n => n[0] === stop.at) : 99;
        return `<div class="tl-journey">${nodes.map(([id, ico, name], i) => {
            let state = i < stopIdx ? 'pass' : i === stopIdx ? (stop.wait ? 'wait' : 'stop') : 'skip';
            if (id === 'tds' && !tds && stop.at !== 'tds' && state === 'pass') state = 'skip';
            if (id === 'result') state = stop.wait ? 'skip' : stop.at ? 'stop' : 'pass';
            const sub = i === stopIdx || (id === 'result' && !stop.wait) ? stop.text : id === 'tds' && state === 'skip' ? 'not requested' : '';
            return `<div class="tl-node ${state}"><div class="dot">${ico}</div><b>${esc(name)}</b><span>${esc(sub)}</span></div>`;
        }).join('')}</div>`;
    }

    // =====================================================================
    // Test a card
    // =====================================================================
    let cards = [], filt = { cat: 'declines', scheme: '', country: '', q: '' }, sel = null, running = false, lastRun = null, waitRun = null;

    function filtered(skip) {
        const q = filt.q.trim().toLowerCase();
        return cards.filter(c => c.cat === filt.cat
            && (skip === 'scheme' || !filt.scheme || brandKey(c.scheme) === filt.scheme)
            && (skip === 'country' || !filt.country || c.country === filt.country)
            && (!q || `${c.code} ${c.label} ${c.number} ${c.scheme}`.toLowerCase().includes(q)));
    }
    const isOk = (code) => code === '10000' || /^(approved|attempted)/.test(code);

    function renderPicker() {
        $('tl-cats').innerHTML = CATS.map(([id, label]) => `<button type="button" class="tl-chip ${filt.cat === id ? 'active' : ''}" data-cat="${id}">${label}<small>${cards.filter(c => c.cat === id).length}</small></button>`).join('');
        const schemes = [...new Set(filtered('scheme').map(c => brandKey(c.scheme)))];
        $('tl-schemes').innerHTML = ['', ...schemes].map(s => `<button type="button" class="tl-chip ${filt.scheme === s ? 'active' : ''}" data-scheme="${s}">${s ? (s === 'cartes' ? 'Cartes Bancaires' : s[0].toUpperCase() + s.slice(1)) : 'All schemes'}</button>`).join('');
        const countries = [...new Set(filtered('country').map(c => c.country))].sort((a, b) => country(a).localeCompare(country(b)));
        $('tl-country').innerHTML = '<option value="">🌍 All issuing countries</option>' + countries.filter(Boolean).map(c => `<option value="${c}" ${filt.country === c ? 'selected' : ''}>${flag(c)} ${esc(country(c))}</option>`).join('');
        const rows = filtered();
        $('tl-grid').innerHTML = rows.length ? rows.map(c => `<button type="button" class="tl-card ${sel === c ? 'sel' : ''}" data-card="${c.i}" style="--tl-brand:${BRAND[brandKey(c.scheme)] || '#64748b'}">
            <div class="tl-row"><span class="tl-scheme">${esc(c.scheme)}${c.type ? ' · ' + esc(c.type) : ''}</span><span title="${esc(country(c.country))}">${flag(c.country)} ${esc(c.country || '—')}</span></div>
            <div class="tl-pan">•••• ${esc(c.number.slice(-4))}</div>
            <span class="tl-code ${isOk(c.code) ? 'ok' : ''}">${esc(c.code)}</span>
            <div class="tl-reason">${esc(c.label)}${c.note ? ' · ' + esc(c.note) : ''}</div></button>`).join('') : '<div class="tl-reason">No card matches these filters.</div>';
    }

    const defaults = (c) => ({
        amount: c.amount ?? (c.flow === 'payout' ? 100 : 1000),
        currency: c.flow === 'payout' ? 'EUR' : EURO.includes(c.country) ? 'EUR' : c.country === 'US' ? 'USD' : 'GBP',
    });

    function renderBench() {
        const c = sel;
        if (!c) { $('tl-bench').innerHTML = ''; return; }
        const d = defaults(c), amex = brandKey(c.scheme) === 'amex';
        const cvv = c.cvv || (amex ? '1000' : '100');
        const tweaks = ['pay', 'verify', 'incremental', 'aft'].includes(c.flow);
        const route = c.flow === 'aft' || c.flow === 'payout' ? `<div class="tl-route"><span>${flag(c.country)} card issued in ${esc(country(c.country))}</span> → <label>${c.flow === 'aft' ? 'funds go to' : 'recipient in'}
            <select id="tl-dest" class="select-input">${[...new Set([c.country, 'GB', 'FR', 'DE', 'US', 'SG', 'AE', 'IN'])].filter(Boolean).map(x => `<option value="${x}">${flag(x)} ${esc(country(x))}</option>`).join('')}</select></label> <span class="tl-code ok" id="tl-border">Domestic</span></div>` : '';
        $('tl-bench').innerHTML = `<div class="tl-bench" style="--tl-brand:${BRAND[brandKey(c.scheme)] || '#64748b'}">
            <div class="tl-plastic"><div class="r"><span>${esc(c.scheme)}${c.type ? ' · ' + esc(c.type) : ''}</span><span class="tl-flag">${flag(c.country)}</span></div>
                <div class="n" data-copy="${c.number}" title="Click to copy">${esc(c.number.replace(/(.{4})/g, '$1 ').trim())}</div>
                <div class="r"><span>${esc(country(c.country))}</span><span>12/30 · CVV ${esc(cvv)}</span></div></div>
            <div class="tl-controls">
                <div class="tl-route">Docs say: <span class="tl-code ${isOk(c.code) ? 'ok' : ''}">${esc(c.code)}</span> ${esc(c.label)}${c.note ? ' · ' + esc(c.note) : ''}</div>
                ${route}
                <div class="tl-fields">
                    <div><label for="tl-amount">amount (minor units)</label><input type="number" id="tl-amount" class="text-input" value="${d.amount}" min="0"></div>
                    <div><label for="tl-currency">currency</label><select id="tl-currency" class="select-input">${['GBP', 'EUR', 'USD'].map(x => `<option ${x === d.currency ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
                </div>
                ${tweaks ? `<label class="tl-toggle" title="processing.pan_preference=fpan. Without it this account swaps in a network token and most decline cards are approved."><input type="checkbox" id="tl-fpan" checked> ⚠ Account tweak: send fpan</label>` : ''}
                <div class="tl-bar"><button type="button" class="main-button" id="tl-run">▶ Run this card</button></div>
            </div></div>
            <div id="tl-out"></div>`;
        syncBorder();
    }
    function syncBorder() {
        const b = $('tl-border');
        if (b) b.textContent = $('tl-dest').value === sel.country ? 'Domestic' : 'Cross-border';
    }

    // ----- request bodies -----
    const read = () => ({ amount: parseInt($('tl-amount').value, 10) || 0, currency: $('tl-currency').value, fpan: !!$('tl-fpan')?.checked, dest: $('tl-dest')?.value });
    const source = (c) => ({ type: 'card', number: c.number, expiry_month: 12, expiry_year: 2030, cvv: c.cvv || (brandKey(c.scheme) === 'amex' ? '1000' : '100') });
    function payment(c, o, extra = {}) {
        return { source: source(c), amount: o.amount, currency: o.currency, processing_channel_id: channel(), reference: `lab-${Date.now()}`,
            ...(o.fpan ? { processing: { pan_preference: 'fpan' } } : {}), ...extra };
    }
    function aftBody(c, o) {
        const person = (first, last, cc) => ({ first_name: first, last_name: last, address: { address_line1: '1 Test Street', city: 'Test City', state: cc === 'US' ? 'NY' : 'NA', zip: '10001', country: cc } });
        const b = payment(c, o);
        b.processing = { ...(b.processing || {}), aft: true };
        b.sender = { type: 'individual', date_of_birth: '1990-01-01', reference: 'lab-sender', ...person('John', 'Smith', c.country || 'GB') };
        b.recipient = { account_number: '1234567890', ...person('Jane', 'Jones', o.dest) };
        b.instruction = { purpose: 'family_support' };
        return b;
    }

    // Results that say nothing about the card: the sandbox has not finished, or this account cannot run it.
    function inconclusive(got, env) {
        if (env.upstream_status === 0 || got === '502') return '⏱ No answer in time — check the payment before retrying';
        if (/no_processor_configured|scheme_not_configured|processor_not_matched/.test(got)) return '⚙️ Not enabled on this account';
        if (got === 'Pending') return '⏳ Accepted, not final yet — the outcome arrives by webhook';
        return '';
    }
    // Each flow pushes { title, env, expect, got, ok, skip, tds }
    const step = (title, env, expect, extra = {}) => {
        const d = env.data || {};
        const got = d.response_code || d.error_codes?.[0] || d.status || (env.upstream_status ? String(env.upstream_status) : 'timeout');
        const wait = d.status === 'Pending' && !!d._links?.redirect;
        return { title, env, expect, got, ok: got === expect, skip: got === expect ? '' : inconclusive(got, env), wait, link: wait ? d._links.redirect.href : '', ...extra };
    };
    const FLOWS = {
        async pay(c, o, push) { push(step('Payment', await cko('/payments', payment(c, o)), c.code)); },
        async non3ds(c, o, push) {
            const env = await cko('/payments', payment(c, o, { '3ds': { enabled: true }, success_url: `${location.origin}/success.html`, failure_url: `${location.origin}/failure.html` }));
            const first = step('Payment with 3DS requested', env, c.code, { tds: true });
            push(first);
            if (first.wait) watchPayment(c, env.data.id);
        },
        async aft(c, o, push) { push(step('Account Funding Transaction', await cko('/payments', aftBody(c, o)), c.code)); },
        async verify(c, o, push) {
            push(step('1 · Verify the card (amount 0)', await cko('/payments', payment(c, { ...o, amount: 0 })), '10000'));
            push(step('2 · Authorize', await cko('/payments', payment(c, o)), c.code));
        },
        async expired(c, o, push) {
            const inst = await cko('/instruments', { type: 'card', number: c.number, expiry_month: 1, expiry_year: 2020, processing_channel_id: channel() });
            const id = inst.data?.id;
            if (!id) return push(step('1 · Store the card with a past expiry', inst, '201'));
            const pay = () => ({ source: { type: 'id', id }, amount: o.amount, currency: o.currency, processing_channel_id: channel(), reference: `lab-${Date.now()}`, ...(o.fpan ? { processing: { pan_preference: 'fpan' } } : {}) });
            push(step(`1 · Pay with stored card ${id.slice(0, 12)}… (expired)`, await cko('/payments', pay()), '20054'));
            await cko(`/instruments/${id}`, { type: 'card', expiry_month: 12, expiry_year: 2030 }, { method: 'PATCH' });
            push(step('2 · Update the expiry, pay again', await cko('/payments', pay()), '10000'));
        },
        async incremental(c, o, push) {
            const first = await cko('/payments', payment(c, o, { authorization_type: 'Estimated', capture: false }));
            push(step('1 · Estimated authorization', first, '10000'));
            if (!first.data?.approved) return;
            push(step('2 · Increase the amount', await cko(`/payments/${first.data.id}/authorizations`, { amount: 500, reference: 'lab-increment' }), c.code));
        },
        async payout(c, o, push) {
            const src = source(c); delete src.cvv;
            const tok = await cko('/tokens', src);
            if (!tok.data?.token) return push(step('1 · Tokenize the destination card', tok, c.code));
            push(step('Payout to the card', await cko('/payments', {
                source: { type: 'currency_account', id: window.APP_CONFIG.currencyAccountId },
                destination: { type: 'token', token: tok.data.token, account_holder: { type: 'individual', first_name: 'Jane', last_name: 'Jones', billing_address: { country: o.dest } } },
                amount: o.amount, currency: o.currency, reference: `lab-${Date.now()}`, processing_channel_id: channel(),
                instruction: { funds_transfer_type: c.scheme === 'Visa' ? 'FD' : 'C55' },
            }), c.code));
        },
        async '3ds'(c, o, push) {
            const body = { source: { type: 'card', number: c.number, expiry_month: 12, expiry_year: 2030 }, amount: o.amount, currency: o.currency, processing_channel_id: channel(),
                authentication_type: 'regular', authentication_category: 'payment', challenge_indicator: 'no_preference', transaction_type: 'goods_service', reference: `lab-${Date.now()}`,
                channel_data: { channel: 'browser', accept_header: 'text/html', java_enabled: false, javascript_enabled: true, language: navigator.language || 'en-GB', color_depth: String(screen.colorDepth || 24),
                    screen_height: String(screen.height || 1080), screen_width: String(screen.width || 1920), timezone: String(new Date().getTimezoneOffset()), user_agent: navigator.userAgent, ip_address: '203.0.113.10', three_ds_method_completion: 'U', iframe_payment_allowed: true },
                completion: { type: 'hosted', success_url: `${location.origin}/success.html`, failure_url: `${location.origin}/failure.html` } };
            const res = await fetch(`${API}/standalone/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const env = await res.json();
            addToApiLog('POST', '/sessions', env.upstream_status, body, env.data, 'https://api.sandbox.checkout.com/sessions', { request_id: env.cko_request_id });
            push(sessionStep(c, env));
            if (['pending', 'challenged'].includes(env.data?.status)) watch(c, env.data.id);
        },
    };
    function sessionStep(c, env) {
        const d = env.data || {};
        const got = d.status || d.error_codes?.[0] || String(env.upstream_status);
        const expect = c.code;
        const ok = expect.includes('card_not_enrolled') ? got === 'card_not_enrolled' : expect.startsWith('error') ? !['approved', 'attempted'].includes(got) && !['pending', 'challenged'].includes(got) : got === expect;
        const wait = ['pending', 'challenged'].includes(d.status);
        return { title: '3DS authentication', env, expect, got, ok, wait, skip: ok || wait ? '' : inconclusive(got, env), tds: true, link: wait ? (d._links?.redirect_url?.href || d._links?.redirect?.href) : '' };
    }
    function watch(c, sid) {
        const run = lastRun;
        waitRun = window.Common.waitFor({
            name: 'testlab-3ds', intervalMs: 3000, timeoutMs: 5 * 60 * 1000,
            async check() {
                const env = await (await fetch(`${API}/standalone/session?id=${encodeURIComponent(sid)}`)).json();
                if (run !== lastRun || !env.data?.status || ['pending', 'challenged', 'processing'].includes(env.data.status)) return null;
                addToApiLog('GET', `/sessions/${sid}`, env.upstream_status, {}, env.data, `https://api.sandbox.checkout.com/sessions/${sid}`);
                run.steps = [sessionStep(c, env)];
                renderResult();
                return env.data;
            },
        });
    }

    // The final answer of a redirected payment is only known after the cardholder page has run.
    function watchPayment(c, id) {
        const run = lastRun;
        waitRun = window.Common.waitFor({
            name: 'testlab-3ds-payment', intervalMs: 3000, timeoutMs: 5 * 60 * 1000,
            async check() {
                const env = await cko(`/payments/${id}`, null, { method: 'GET' });
                if (run !== lastRun || !env.data?.status || env.data.status === 'Pending') return null;
                const a = await cko(`/payments/${id}/actions`, null, { method: 'GET' });
                const code = (a.data?.find?.(x => x.type === 'Authorization') || a.data?.[0])?.response_code;
                run.steps = [step('Payment with 3DS requested', { ...env, data: { ...env.data, response_code: code, approved: env.data.approved } }, c.code, { tds: true })];
                renderResult();
                return env.data;
            },
        });
    }

    function renderResult() {
        const { card: c, steps, error } = lastRun;
        const out = $('tl-out');
        if (!out) return;
        const stopFor = (s) => c.flow !== '3ds' ? stopAt(s.env)
            : s.wait ? { at: 'tds', wait: true, text: 'waiting for the cardholder' }
            : ['approved', 'attempted'].includes(s.got) ? { at: null, text: s.got }
            : { at: s.env.upstream_status >= 400 ? 'cko' : 'issuer', text: s.got };
        let html = steps.map(s => `${steps.length > 1 ? `<div class="tl-label">${esc(s.title)}</div>` : ''}${journeyHtml(c, stopFor(s), s)}
            ${s.link ? `<div class="tl-bar"><a class="main-button" href="${esc(s.link)}" target="_blank" rel="noopener">Open the 3DS page ↗</a> <span class="tl-reason">password <code>Checkout1!</code></span></div>` : ''}`).join('');
        if (lastRun.actions?.length) html += `<div class="tl-actions-line">${lastRun.actions.map(a => `<span>${a.approved === false ? '❌' : '✔'} ${esc(a.type)} · ${esc(a.response_code || '')}</span>`).join('')}</div>`;
        if (lastRun.done && steps.length && !steps.some(s => s.wait)) {
            const ok = !error && steps.every(s => s.ok);
            const skip = !ok && !error && steps.filter(s => !s.ok).every(s => s.skip) ? steps.find(s => !s.ok).skip : '';
            html += `<div class="tl-verdict ${ok ? 'match' : skip ? 'skip' : 'diff'}"><span class="big">${ok ? '✅ Matches the docs' : skip ? esc(skip) : '❌ Differs from the docs — run again to confirm'}</span>
                <span class="col">docs say<b>${esc(steps.map(s => s.expect).join(' → '))}</b></span><span class="col">sandbox returned<b>${esc(steps.map(s => s.got).join(' → '))}</b></span>
                <button type="button" class="copy-btn" id="tl-flag" style="margin-left:auto">🚩 Flag this card</button></div><div id="tl-report"></div>`;
        }
        html += steps.map(s => `<details class="tl-json"><summary>${esc(s.title)} — HTTP ${s.env.upstream_status}${s.env.cko_request_id ? ' · ' + esc(s.env.cko_request_id) : ''}</summary><pre>${esc(JSON.stringify(s.env.data, null, 2))}</pre></details>`).join('');
        if (error) html += `<div class="tl-verdict diff">${esc(error)}</div>`;
        out.innerHTML = html;
    }

    async function runCard() {
        if (running || !sel) return;
        running = true;
        waitRun?.cancel();
        const c = sel, o = read(), btn = $('tl-run');
        btn.disabled = true; btn.textContent = 'Running…';
        lastRun = { card: c, opts: o, steps: [], at: new Date().toISOString() };
        const run = lastRun;
        $('tl-out').innerHTML = `<div class="tl-journey">${NODES(c).map(([, i, n], k) => `<div class="tl-node ${k < 2 ? 'wait' : ''}"><div class="dot">${i}</div><b>${esc(n)}</b></div>`).join('')}</div>`;
        try {
            await FLOWS[c.flow](c, o, (s) => { run.steps.push(s); renderResult(); });
            const id = run.steps.map(s => s.env.data?.id).filter(x => /^pay_/.test(x || '')).pop();
            if (id) { const a = await cko(`/payments/${id}/actions`, null, { method: 'GET' }); if (Array.isArray(a.data)) run.actions = a.data.slice().reverse(); }
        } catch (e) { run.error = e.message; showToast(e.message, 'error'); }
        finally { run.done = true; running = false; if (run === lastRun) renderResult(); btn.disabled = false; btn.textContent = '▶ Run this card'; }
    }

    function report() {
        const { card: c, opts: o, steps, at } = lastRun;
        return [
            `*Test card not behaving as documented*  (flagged from Test Lab)`,
            `Card: ${c.number} · ${c.scheme}${c.type ? ' ' + c.type : ''} · issuer ${c.country || 'not listed'}`,
            `Docs: https://www.checkout.com/docs/developer-resources/testing/test-cards`,
            `Scenario: ${c.label}${c.note ? ' (' + c.note + ')' : ''}`,
            `Sent: ${money(o.amount, o.currency)} (${o.amount} ${o.currency})${o.fpan ? ', processing.pan_preference=fpan' : ''}${o.dest ? `, destination ${o.dest}` : ''}`,
            `Processing channel: ${channel()} · sandbox · ${at}`,
            ...steps.map(s => `- ${s.title}: expected ${s.expect}, got ${s.got} (HTTP ${s.env.upstream_status}) · payment/session ${s.env.data?.id || '—'} · Cko-Request-Id ${s.env.cko_request_id || '—'}`),
            `Notes: `,
        ].join('\n');
    }

    const copy = (text) => navigator.clipboard.writeText(text).then(() => showToast('Copied', 'success'), () => showToast('Could not copy — select the text instead', 'error'));

    // =====================================================================
    // Idempotency
    // =====================================================================
    const OPS = {
        payment: { label: 'Payment', key: true, path: '/payments' }, capture: { label: 'Capture', key: true }, refund: { label: 'Refund', key: true }, void: { label: 'Void', key: true },
        token: { label: 'Token', key: false, path: '/tokens' }, instrument: { label: 'Instrument', key: false, path: '/instruments' }, session: { label: 'Payment session', key: false, path: '/payment-sessions' },
    };
    const SCENARIOS = {
        retry: ['Retry, same key', ['payment', 'capture', 'refund', 'void']], changed: ['Changed amount, same key', ['payment', 'capture', 'refund']],
        declined: ['Declined, then retry', ['payment']], fixed: ['Failed with 422, then fixed', ['payment']], parallel: ['3 at the same time', ['payment']],
        newkey: ['New key each time', ['payment', 'capture', 'refund', 'void']], nokey: ['No key at all', ['payment', 'capture', 'refund', 'void']],
        twice: ['Send the same request twice', ['token', 'instrument', 'session']],
    };
    let op = 'payment', scenario = 'retry', attempts = [], idemBusy = false;

    function renderIdemPicker() {
        $('tl-ops').innerHTML = Object.entries(OPS).map(([id, o]) => `<button type="button" class="tl-chip ${op === id ? 'active' : ''}" data-op="${id}">${o.key ? '🔑' : '🚫'} ${o.label}<small>${o.key ? 'key supported' : 'no idempotency'}</small></button>`).join('');
        $('tl-scenarios').innerHTML = Object.entries(SCENARIOS).map(([id, [label, ops]]) => `<button type="button" class="tl-chip ${scenario === id ? 'active' : ''}" data-sc="${id}" ${ops.includes(op) ? '' : 'disabled'}>${label}</button>`).join('');
        $('tl-idem-run').disabled = idemBusy;
        $('tl-idem-replay').disabled = idemBusy || !attempts.length;
        $('tl-idem-newkey').disabled = idemBusy || !attempts.length || !OPS[op].key;
    }

    const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`);
    const hue = (s) => [...String(s)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
    const resultId = (d) => d?.id || d?.action_id || d?.token || '';
    const basePayment = (extra = {}) => ({ source: { type: 'card', number: '4242424242424242', expiry_month: 12, expiry_year: 2030, cvv: '100' }, amount: 1000, currency: 'GBP', processing_channel_id: channel(), reference: `lab-idem-${Date.now()}`, ...extra });

    function renderLanes() {
        const seen = [];
        $('tl-lanes').innerHTML = attempts.map((a, i) => {
            const d = a.env?.data || {}, status = a.env?.upstream_status, id = resultId(d);
            const failed = !a.env || status >= 400;
            const original = !failed && seen.find(s => s.id === id);
            if (!failed) seen.push({ id, key: a.key, n: i + 1, amount: a.body?.amount });
            const stamp = !a.env ? 'Sending…'
                : status === 409 ? '⏳ 409 — same key still in progress'
                : failed ? `✖ Rejected — ${esc((d.error_codes || [d.error_type]).join(', '))}${a.key ? '<div class="tl-reason">Error responses are not stored under the key</div>' : ''}`
                : original ? `↩ Replayed from attempt ${original.n}<div class="tl-reason">Nothing new happened${a.body?.amount !== undefined && a.body.amount !== original.amount ? ` — you sent ${a.body.amount}, the stored ${original.amount} answer came back` : ''}</div>`
                : `✚ Processed as new`;
            return `<div class="tl-lane ${original ? 'replay' : failed && a.env ? 'error' : ''}"><div class="tl-row"><span>Attempt ${i + 1}</span><span>${status ? 'HTTP ' + status : ''}</span></div>
                ${a.key ? `<span class="tl-key" style="background:hsl(${hue(a.key)} 65% 42%)" title="${esc(a.key)}">🔑 ${esc(a.key.slice(0, 8))}…</span>` : '<span class="tl-key none">no key sent</span>'}
                <div class="tl-reason">POST ${esc(a.path.replace(/pay_\w+/, '{id}'))}${a.body?.amount !== undefined ? ` · amount ${a.body.amount}` : ''}</div>
                ${id && !failed ? `<div class="tl-id" style="border-color:hsl(${hue(id)} 70% 50%)">${esc(id)}</div>` : ''}
                ${d.response_code ? `<div class="tl-reason">${esc(d.response_code)} ${esc(d.response_summary || '')}</div>` : ''}
                <div class="tl-stamp">${stamp}</div></div>`;
        }).join('');
        const done = attempts.filter(a => a.env), made = new Set(done.filter(a => a.env.upstream_status < 400).map(a => resultId(a.env.data)));
        const ok = done.filter(a => a.env.upstream_status < 400).length;
        $('tl-idem-sum').textContent = done.length ? `${done.length} request${done.length > 1 ? 's' : ''} → ${made.size} ${made.size === 1 ? 'result' : 'separate results'}${ok > made.size ? ` · idempotency kicked in ${ok - made.size}×` : ''}` : '';
    }

    async function send(path, body, key) {
        const a = { path, body, key };
        attempts.push(a);
        renderLanes();
        a.env = await cko(path, body, { key });
        renderLanes();
        return a.env;
    }

    async function idemRun() {
        attempts = [];
        renderLanes();
        const o = OPS[op];
        let path = o.path, body;
        if (op === 'payment') body = basePayment(scenario === 'declined' ? { source: { type: 'card', number: '4544249167673670', expiry_month: 12, expiry_year: 2030, cvv: '100' }, processing: { pan_preference: 'fpan' } } : {});
        else if (op === 'token') body = { type: 'card', number: '4242424242424242', expiry_month: 12, expiry_year: 2030 };
        else if (op === 'instrument') body = { type: 'card', number: '4242424242424242', expiry_month: 12, expiry_year: 2030, processing_channel_id: channel() };
        else if (op === 'session') body = { amount: 1000, currency: 'GBP', processing_channel_id: channel(), billing: { address: { country: 'GB' } }, success_url: `${location.origin}/success.html`, failure_url: `${location.origin}/failure.html` };
        else {                                                          // capture / refund / void need a payment first
            $('tl-idem-sum').textContent = 'Preparing a payment…';
            const setup = await cko('/payments', basePayment({ capture: op === 'refund' }));
            if (!setup.data?.approved) throw new Error('Could not create the payment to work on');
            if (op === 'refund') await new Promise(r => setTimeout(r, 2500));       // let the capture settle
            path = `/payments/${setup.data.id}/${op}s`;
            body = op === 'void' ? { reference: 'lab-void' } : { amount: 400, reference: `lab-${op}` };
        }
        const k = o.key && scenario !== 'nokey' ? newKey() : undefined;
        if (scenario === 'parallel') { await Promise.all([send(path, body, k), send(path, body, k), send(path, body, k)]); return; }
        if (scenario === 'fixed') { await send(path, { ...body, currency: 'XXX' }, k); await send(path, body, k); return; }
        await send(path, body, k);
        await send(path, scenario === 'changed' ? { ...body, amount: body.amount === 400 ? 300 : 2222 } : body, scenario === 'newkey' ? newKey() : k);
    }

    async function idem(fn) {
        if (idemBusy) return;
        idemBusy = true; renderIdemPicker();
        try { await fn(); }
        catch (e) { attempts = attempts.filter(a => a.env); renderLanes(); showToast(e.message, 'error'); }
        finally { idemBusy = false; renderIdemPicker(); }
    }

    // =====================================================================
    // Events
    // =====================================================================
    function onClick(ev) {
        const b = ev.target.closest('button, [data-copy]');
        if (!b) return;
        const d = b.dataset;
        if (d.tlMode) {
            document.querySelectorAll('.tl-mode').forEach(x => x.classList.toggle('active', x === b));
            $('tl-cards').style.display = d.tlMode === 'cards' ? '' : 'none';
            $('tl-idem').style.display = d.tlMode === 'idem' ? '' : 'none';
        } else if (d.cat) { filt = { cat: d.cat, scheme: '', country: '', q: filt.q }; sel = null; waitRun?.cancel(); renderPicker(); renderBench(); }
        else if (d.scheme !== undefined) { filt.scheme = d.scheme; renderPicker(); }
        else if (d.card !== undefined) { if (running) return; sel = cards[+d.card]; waitRun?.cancel(); lastRun = null; renderPicker(); renderBench(); $('tl-bench').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
        else if (d.copy) copy(d.copy);
        else if (b.id === 'tl-run') runCard();
        else if (b.id === 'tl-flag') {
            $('tl-report').innerHTML = `<textarea class="tl-report" id="tl-report-text">${esc(report())}</textarea><div class="tl-bar"><button type="button" class="main-button" id="tl-report-copy">Copy report for Slack / Jira</button></div>`;
        } else if (b.id === 'tl-report-copy') copy($('tl-report-text').value);
        else if (d.op) { op = d.op; if (!SCENARIOS[scenario][1].includes(op)) scenario = OPS[op].key ? 'retry' : 'twice'; attempts = []; renderIdemPicker(); renderLanes(); }
        else if (d.sc) { scenario = d.sc; attempts = []; renderIdemPicker(); renderLanes(); }
        else if (b.id === 'tl-idem-run') idem(idemRun);
        else if (b.id === 'tl-idem-replay') idem(() => { const l = attempts[attempts.length - 1]; return send(l.path, l.body, l.key); });
        else if (b.id === 'tl-idem-newkey') idem(() => { const l = attempts[attempts.length - 1]; return send(l.path, l.body, newKey()); });
        else if (b.id === 'tl-idem-clear') { attempts = []; renderLanes(); renderIdemPicker(); }
    }

    function init() {
        const root = $('testlab-tab');
        if (!root || !$('tl-cats')) return;
        cards = catalog();
        root.addEventListener('click', onClick);
        root.addEventListener('change', (e) => {
            if (e.target.id === 'tl-country') { filt.country = e.target.value; renderPicker(); }
            if (e.target.id === 'tl-dest') syncBorder();
        });
        $('tl-search').addEventListener('input', (e) => { filt.q = e.target.value; filt.scheme = ''; filt.country = ''; renderPicker(); });
        renderPicker();
        renderIdemPicker();
    }

    window.TestLab = { cards: () => cards };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

})();
