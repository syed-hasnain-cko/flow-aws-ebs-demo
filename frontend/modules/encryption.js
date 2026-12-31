// =============================================
// Field Encryption — encrypt card data as JWE (RSA-OAEP-256 + A256GCM) with the Checkout.com public key, send it, and break it on purpose.
// Encryption runs in this page with WebCrypto. Backend: POST /standalone/testlab with `encryption: { keyId, properties }`.
// See docs/field-encryption.md.
// =============================================
(function () {

    const API = window.APP_CONFIG?.apiBaseUrl || '';
    const { $, esc, money } = window.Common;
    const STORE = 'cko-fle-key';          // a key pasted by the visitor (a PUBLIC key)
    const PRACTICE_KID = 'key_practice';

    const FLOWS = {
        payin: { label: 'Pay-in', root: 'source', card: '4242424242424242', amount: 1000, currency: 'GBP' },
        payout: { label: 'Card payout', root: 'destination', card: '4921817844445119', amount: 1000, currency: 'EUR' },
    };
    const SCOPES = [['number', 'Card number'], ['object', 'Whole card object'], ['body', 'Whole body'], ['none', 'Nothing']];
    const PARTS = [
        ['Header', '#6366f1', 'Readable: algorithms + your key ID'],
        ['Encrypted key', '#d97706', 'A one-off AES key, locked with the public key'],
        ['IV', '#0891b2', 'Random start value: same card, new output'],
        ['Ciphertext', '#059669', 'Your data, locked with the one-off key'],
        ['Auth tag', '#dc2626', 'Seal: any change is detected'],
    ];
    const BREAKS = [
        { id: 'tamper', title: '✂️ Tamper', what: 'Change one character of the token', expect: 'invalid_encryption_payload' },
        { id: 'kid', title: '🔑 Wrong key ID', what: 'Send a key ID that was never issued', expect: 'invalid_encryption_key' },
        { id: 'header', title: '🙈 No headers', what: 'Send the token without them', expect: 'card_number_invalid' },
        { id: 'path', title: '🚫 Wrong field', what: 'Declare a field that can’t be encrypted', expect: 'invalid_encryption_property' },
    ];
    const state = { flow: 'payin', scope: 'number', sealed: null, sent: false };
    let busy = false;
    let practice = null;                  // { publicKey, privateKey } generated in this tab

    const toast = (m, t) => window.showToast?.(m, t);
    const text = new TextEncoder();

    // =====================================================================
    // Keys and JWE
    // =====================================================================
    const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' };

    function stored() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } }

    // The key in use: pasted one, else the site's (default account only), else a practice key.
    function currentKey() {
        const own = stored();
        if (own?.keyId && own?.publicKey) return { ...own, kind: 'real', from: 'saved in this browser' };
        const site = window.APP_CONFIG?.fieldEncryption;
        if (site?.keyId && site?.publicKey && !window.AccountConfig?.active) return { ...site, kind: 'real', from: 'the site’s key' };
        return { keyId: PRACTICE_KID, kind: 'practice' };
    }

    async function importPem(pem) {
        const der = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
        return crypto.subtle.importKey('spki', Uint8Array.from(atob(der), c => c.charCodeAt(0)), RSA, false, ['encrypt']);
    }

    async function encryptionKey() {
        const key = currentKey();
        if (key.kind === 'real') return { ...key, cryptoKey: await importPem(key.publicKey) };
        practice ||= await crypto.subtle.generateKey({ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, false, ['encrypt', 'decrypt']);
        return { ...key, cryptoKey: practice.publicKey, privateKey: practice.privateKey };
    }

    async function jwe(value, key) {
        const header = b64(text.encode(JSON.stringify({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: key.keyId })));
        const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
        const wrapped = await crypto.subtle.encrypt(RSA, key.cryptoKey, await crypto.subtle.exportKey('raw', aes));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text.encode(header) }, aes, text.encode(JSON.stringify(value))));
        return [header, b64(wrapped), b64(iv), b64(out.slice(0, -16)), b64(out.slice(-16))].join('.');
    }

    // Practice key only: show what the private-key holder would read.
    async function open(token, privateKey) {
        const [header, wrapped, iv, data, tag] = token.split('.');
        const raw = await crypto.subtle.decrypt(RSA, privateKey, unb64(wrapped));
        const aes = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
        const sealed = new Uint8Array([...unb64(data), ...unb64(tag)]);
        return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: text.encode(header) }, aes, sealed));
    }

    // =====================================================================
    // Request
    // =====================================================================
    function plainBody() {
        const f = FLOWS[state.flow];
        const number = $('fe-card').value.replace(/\s/g, '');
        const card = { type: 'card', number, expiry_month: 12, expiry_year: new Date().getFullYear() + 4 };
        const common = { amount: f.amount, currency: f.currency, processing_channel_id: window.APP_CONFIG?.processingChannelId, reference: `FLE-${Date.now().toString(36).toUpperCase()}` };
        if (state.flow === 'payin') return { source: { ...card, cvv: '100' }, ...common };
        return {
            source: { type: 'currency_account', id: window.APP_CONFIG?.currencyAccountId },
            destination: { ...card, account_holder: { type: 'individual', first_name: 'Jane', last_name: 'Jones', billing_address: { country: 'GB' } } },
            ...common,
            instruction: { funds_transfer_type: number.startsWith('4') ? 'FD' : 'C55' },
        };
    }

    async function seal() {
        const key = await encryptionKey();
        const plain = plainBody();
        const root = FLOWS[state.flow].root;
        let body = structuredClone(plain), token = null, value = null, properties;
        if (state.scope === 'number') { value = plain[root].number; token = await jwe(value, key); body[root].number = token; properties = `${root}.number`; }
        if (state.scope === 'object') { value = plain[root]; token = await jwe(value, key); body[root] = token; properties = root; }
        if (state.scope === 'body') { value = plain; token = await jwe(plain, key); body = token; }
        return { key, plain, body, token, value, root, properties, scope: state.scope, flow: state.flow };
    }

    const encryptionFor = (s) => (s.token ? { keyId: s.key.keyId, ...(s.properties ? { properties: s.properties } : {}) } : undefined);

    async function send(body, encryption, label) {
        const res = await fetch(`${API}/standalone/testlab`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'POST', path: '/payments', body, ...(encryption ? { encryption } : {}) }) });
        const env = await res.json();
        if (!env.upstream) throw new Error(env.data?.error || 'Checkout.com was not reached.');
        const [method, url] = env.upstream.split(' ');
        const headers = [encryption?.keyId && 'Key-Id', encryption?.properties && `Encrypted-Properties: ${encryption.properties}`].filter(Boolean).join(' + ');
        addToApiLog(method, `/payments · ${label}${headers ? ` · ${headers}` : ''}`, env.upstream_status, typeof body === 'string' ? { encrypted_body: body } : body, env.data, url);
        return env;
    }

    const codes = (env) => (env.data?.error_codes || [env.data?.error_type || env.data?.status || '']).join(', ');

    // =====================================================================
    // Drawing
    // =====================================================================
    const short = (t) => `${t.slice(0, 24)}…${t.slice(-8)}`;
    function highlight(obj, from, to, cls) {
        const json = esc(JSON.stringify(obj, null, 2));
        const needle = esc(JSON.stringify(from, null, 2));
        if (typeof from === 'string') return json.replace(needle, `<mark class="${cls}">${to ?? needle}</mark>`);
        // an object is printed indented inside its parent: mark the whole block under its key
        const start = json.indexOf(`${esc(`"${to}"`)}: {`);
        if (start < 0) return `<mark class="${cls}">${json}</mark>`;
        let depth = 0, i = json.indexOf('{', start);
        for (; i < json.length; i++) { if (json[i] === '{') depth++; if (json[i] === '}' && !--depth) break; }
        return `${json.slice(0, start)}<mark class="${cls}">${json.slice(start, i + 1)}</mark>${json.slice(i + 1)}`;
    }

    function paintKey() {
        const key = currentKey(), real = key.kind === 'real';
        const note = window.AccountConfig?.active && !real ? 'You are on your own account: paste its key below.' : 'Encryption works, so you can learn how it looks. Checkout.com will reject it: it has no private half for this key.';
        $('fe-key').innerHTML = `<div class="fe-key ${real ? 'real' : 'practice'}">
            <span style="font-size:26px">${real ? '🔐' : '🧪'}</span>
            <div class="txt"><b>${real ? `Checkout.com key · ${esc(key.from)}` : 'Practice key (made in your browser)'}</b><span>${real ? 'Requests will be decrypted by Checkout.com.' : esc(note)}</span></div>
            <code>${esc(key.keyId)}</code></div>`;
    }

    function paintSteps() {
        const done = [currentKey().kind === 'real', true, !!state.sealed, state.sent];
        $('fe-steps').innerHTML = ['🔑 Key', '🎯 Choose', '🔒 Encrypt', '📤 Send'].map((n, i) => `<span class="${done[i] ? 'done' : ''}">${n}</span>`).join('<i>➜</i>');
    }

    function paintChoices() {
        const seg = (id, list, current) => { $(id).innerHTML = list.map(([v, label]) => `<button type="button" class="${v === current ? 'active' : ''}" data-k="${id.slice(3)}" data-v="${v}" aria-pressed="${v === current}">${esc(label)}</button>`).join(''); };
        seg('fe-flow', Object.entries(FLOWS).map(([k, f]) => [k, f.label]), state.flow);
        seg('fe-scope', SCOPES, state.scope);
    }

    async function paintSealed() {
        const s = state.sealed, box = $('fe-sealed');
        if (!s) { box.innerHTML = ''; return; }
        let before, after;
        if (!s.token) {
            before = after = highlight(s.plain, s.plain[s.root].number, null, 'plain');
        } else if (s.scope === 'number') {
            before = highlight(s.plain, s.value, null, 'plain');
            after = highlight(s.body, s.token, `"${short(s.token)}"`, 'enc');
        } else if (s.scope === 'object') {
            before = highlight(s.plain, s.value, s.root, 'plain');
            after = highlight(s.body, s.token, `"${short(s.token)}"`, 'enc');
        } else {
            before = `<mark class="plain">${esc(JSON.stringify(s.plain, null, 2))}</mark>`;
            after = `<mark class="enc">${esc(s.token)}</mark>`;
        }
        const headers = s.token ? `<div class="pk-chips"><em>Cko-Encryption-Key-Id <strong>${esc(s.key.keyId)}</strong></em>${s.properties ? `<em>Cko-Encrypted-Properties <strong>${esc(s.properties)}</strong></em>` : ''}</div>` : '';
        const parts = s.token ? `<div class="fe-parts">${s.token.split('.').map((seg, i) => {
            const [name, color, what] = PARTS[i];
            return `<div class="fe-part" style="--c:${color}"><b>${i + 1} · ${name}</b><code title="${esc(seg)}">${esc(i ? seg : new TextDecoder().decode(unb64(seg)))}</code><span>${what}</span></div>`;
        }).join('')}</div>` : '';
        box.innerHTML = `
            <div class="fe-split">
                <div><h4>🖥️ Inside your server — readable</h4><pre>${before}</pre></div>
                <div><h4>🌐 On the wire — ${s.token ? 'locked' : 'still readable ⚠️'}</h4><pre>${after}</pre>${headers}</div>
            </div>${parts}<div id="fe-peek"></div>`;
        if (s.token && s.key.privateKey) {
            const opened = await open(s.token, s.key.privateKey);
            if (state.sealed === s) $('fe-peek').innerHTML = `<details class="pk-request"><summary>🗝️ What only the private-key holder can read</summary><pre>${esc(opened)}</pre></details>`;
        }
    }

    function paintResult(env) {
        const box = $('fe-result');
        if (!env) { box.innerHTML = ''; return; }
        const d = env.data || {}, s = state.sealed, ok = env.upstream_status < 300 && d.status !== 'Declined';
        const last4 = d.source?.last4 && s.flow === 'payin' ? d.source.last4 : d.destination?.last4;
        const title = ok ? `${money(s.plain.amount, s.plain.currency)} ${s.flow === 'payout' ? 'payout' : 'payment'} ${d.status}` : `Rejected: ${codes(env)}`;
        let sub;
        if (ok) sub = s.token ? `Checkout.com opened the token${last4 ? ` and read the card ending ${last4}` : ''}. The response looks the same as without encryption.` : 'Accepted, but the card travelled in clear text.';
        else if (s.token && s.key.kind === 'practice') sub = 'Expected: this is a practice key. Add the Checkout.com key in step 1.';
        else sub = 'See the API log for the full response.';
        box.innerHTML = `<div class="pk-verdict ${ok ? '' : 'bad'}" role="status"><span class="ico">${ok ? '✅' : '❌'}</span>
            <div class="txt"><b>${esc(title)}</b><span>${esc(sub)}</span>
            <div class="pk-chips"><em>HTTP <strong>${env.upstream_status}</strong></em>${d.id ? `<em>id <strong>${esc(d.id)}</strong></em>` : ''}${d.response_code ? `<em>response_code <strong>${esc(d.response_code)}</strong></em>` : ''}</div></div></div>`;
    }

    function paintBreaks() {
        $('fe-breaks').innerHTML = BREAKS.map(b => `<button type="button" class="fe-break" data-break="${b.id}"><b>${b.title}</b>${b.what}<br>expect <code>${b.expect}</code><em></em></button>`).join('');
    }

    // =====================================================================
    // Actions
    // =====================================================================
    async function guard(button, fn) {
        if (busy) return;
        busy = true; button.disabled = true;
        try { await fn(); } catch (e) { toast(e.message || 'Something went wrong', 'error'); }
        busy = false; button.disabled = false;
        $('fe-send').disabled = !state.sealed;
        paintSteps();
    }

    function reset() {
        state.sealed = null; state.sent = false;
        $('fe-send').disabled = true;
        paintResult(null); paintSealed(); paintBreaks(); paintSteps();
    }

    const encrypt = () => guard($('fe-encrypt'), async () => {
        try { state.sealed = await seal(); }
        catch (e) { throw new Error(currentKey().kind === 'real' ? 'This public key could not be read. Paste the PEM exactly as issued (BEGIN PUBLIC KEY).' : e.message); }
        state.sent = false; paintResult(null); await paintSealed();
    });

    const submit = () => guard($('fe-send'), async () => {
        const s = state.sealed;
        const env = await send(s.body, encryptionFor(s), s.token ? `encrypted ${s.properties || 'whole body'}` : 'not encrypted');
        state.sent = true; paintResult(env);
        $('fe-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    // Each experiment builds its own "card number only" request, then damages one thing.
    const experiment = (card) => guard(card, async () => {
        const b = BREAKS.find(x => x.id === card.dataset.break);
        const key = await encryptionKey();
        const body = plainBody(), root = FLOWS[state.flow].root;
        let token = await jwe(body[root].number, key);
        const encryption = { keyId: key.keyId, properties: `${root}.number` };
        if (b.id === 'tamper') { const p = token.split('.'); p[3] = (p[3][0] === 'A' ? 'B' : 'A') + p[3].slice(1); token = p.join('.'); }
        if (b.id === 'kid') { encryption.keyId = 'key_wrong'; token = await jwe(body[root].number, { ...key, keyId: 'key_wrong' }); }
        if (b.id === 'path') encryption.properties = `${root}.expiry_month`;
        body[root].number = token;
        const out = card.querySelector('em');
        out.textContent = 'sending…';
        const env = await send(body, b.id === 'header' ? undefined : encryption, `break: ${b.id}`);
        const got = codes(env), match = got.includes(b.expect);
        card.classList.remove('good', 'bad'); card.classList.add(match ? 'good' : 'bad');
        const needsRealKey = !match && key.kind === 'practice' && got.includes('invalid_encryption_key');
        out.textContent = `${match ? '✅' : '⚠️'} got ${got}${needsRealKey ? ' — needs the Checkout.com key' : ''}`;
    });

    function code() {
        return `import { CompactEncrypt, importSPKI } from 'jose';

const publicKey = await importSPKI(process.env.CKO_PUBLIC_KEY_PEM, 'RSA-OAEP-256');
const kid = process.env.CKO_ENCRYPTION_KEY_ID;

const encrypt = (value) => new CompactEncrypt(new TextEncoder().encode(JSON.stringify(value)))
  .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid })
  .encrypt(publicKey);

payment.source.number = await encrypt(payment.source.number);
// headers: 'Cko-Encryption-Key-Id': kid, 'Cko-Encrypted-Properties': 'source.number'`;
    }

    function init() {
        if (!$('fe-key')) return;
        $('fe-card').value = FLOWS[state.flow].card;
        $('fe-code').textContent = code();
        $('fe-options').addEventListener('click', (e) => {
            const b = e.target.closest('[data-k]');
            if (!b || busy) return;
            state[b.dataset.k] = b.dataset.v;
            if (b.dataset.k === 'flow') $('fe-card').value = FLOWS[state.flow].card;
            paintChoices(); reset();
        });
        $('fe-card').addEventListener('input', reset);
        $('fe-encrypt').addEventListener('click', encrypt);
        $('fe-send').addEventListener('click', submit);
        $('fe-breaks').addEventListener('click', (e) => { const c = e.target.closest('[data-break]'); if (c) experiment(c); });
        $('fe-save').addEventListener('click', async () => {
            const keyId = $('fe-kid').value.trim(), publicKey = $('fe-pem').value.trim();
            if (/PRIVATE KEY/.test(publicKey)) return toast('That is a private key. Never paste a private key here.', 'error');
            try { if (!keyId) throw new Error(); await importPem(publicKey); }
            catch (e) { return toast('Enter the key ID and the public key in PEM format.', 'error'); }
            localStorage.setItem(STORE, JSON.stringify({ keyId, publicKey }));
            $('fe-kid').value = ''; $('fe-pem').value = '';
            paintKey(); reset(); toast('Key saved in this browser', 'success');
        });
        $('fe-clear').addEventListener('click', () => { localStorage.removeItem(STORE); paintKey(); reset(); });
        document.addEventListener('account-config-changed', () => { paintKey(); reset(); });
        paintKey(); paintChoices(); reset();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
