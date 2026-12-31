// =============================================
// Payment Setup — wallets (Google Pay, Apple Pay, Samsung Pay) and saved instruments.
// Loaded between payment-setup-config.js and payment-setup.js. See docs/payment-setup.md.
//   sheet     : the real wallet sheet -> POST /tokens -> payment_methods.<wallet>.token.id -> confirm
//   simulated : payment_methods.<wallet>.network_token + payment_methods.auto_confirm (the update itself pays)
// =============================================
(function () {

    const WALLETS = {
        googlepay: { name: 'Google Pay', sheet: () => !!window.google?.payments?.api },
        applepay: { name: 'Apple Pay', sheet: () => !!window.ApplePaySession && ApplePaySession.canMakePayments() },
        samsungpay: { name: 'Samsung Pay', sheet: null },   // needs a Samsung service ID and a Samsung Wallet
    };

    const api = () => window.APP_CONFIG.apiBaseUrl;
    const value = (id) => document.getElementById(id)?.value.trim();

    async function gateway(path, body) {
        const env = await (await fetch(`${api()}/standalone/testlab`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'POST', path, body }) })).json();
        if (env.upstream) {
            const [method, url] = env.upstream.split(' ');
            addToApiLog(method, path, env.upstream_status, body, env.data, url);
        }
        if (!env.upstream || env.upstream_status >= 400) throw new Error((env.data?.error_codes || [env.data?.error_type || env.data?.error || `${path} failed`]).join(', '));
        return env.data;
    }

    // ── Fields under the method ──────────────────────────────────────────────
    function field(id, label, val) {
        return `<div class="form-group"><label class="text-label">${label}</label><input type="text" id="${id}" class="text-input" value="${val}"></div>`;
    }

    function render(section, method) {
        if (method === 'instrument') return renderInstrument(section);
        const wallet = WALLETS[method];
        if (!wallet) return;
        let hasSheet = false;
        try { hasSheet = !!wallet.sheet?.(); } catch (e) { /* ApplePaySession can throw outside Safari / https */ }
        const box = document.createElement('div');
        box.innerHTML = `
            <label class="select-label" for="ps-wallet-source">Wallet credential</label>
            <select id="ps-wallet-source" class="select-input">
                ${hasSheet ? `<option value="sheet">${wallet.name} sheet (test) → token → you confirm</option>` : ''}
                <option value="simulated">Simulated network token → pays on update (auto_confirm)</option>
            </select>
            <div class="inline-form" id="ps-wallet-nt">
                ${field('ps-nt-number', 'network_token.number', '4242424242424242')}
                ${field('ps-nt-month', 'expiry_month', '11')}
                ${field('ps-nt-year', 'expiry_year', String(new Date().getFullYear() + 4))}
                ${field('ps-nt-cryptogram', 'cryptogram', 'hv8mUFzPzRZoCAAAAAEQBDMAAAA=')}
                ${field('ps-nt-eci', 'eci', '07')}
            </div>`;
        section.appendChild(box);
        const source = box.querySelector('#ps-wallet-source');
        const sync = () => { box.querySelector('#ps-wallet-nt').style.display = source.value === 'simulated' ? '' : 'none'; };
        source.addEventListener('change', sync);
        sync();
        // Google's pay.js is only loaded when the Wallets tab is used, so fetch it here if needed.
        if (method === 'googlepay' && !hasSheet) loadGooglePay().then(() => {
            source.insertAdjacentHTML('afterbegin', `<option value="sheet">${wallet.name} sheet (test) → token → you confirm</option>`);
            source.value = 'sheet';
            sync();
        }).catch(() => { /* script blocked: the simulated token still works */ });
    }

    let googleScript = null;
    function loadGooglePay() {
        if (window.google?.payments?.api) return Promise.resolve();
        googleScript ||= new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://pay.google.com/gp/p/js/pay.js';
            script.onload = resolve;
            script.onerror = () => { googleScript = null; reject(); };
            document.head.appendChild(script);
        });
        return googleScript;
    }

    function renderInstrument(section) {
        const box = document.createElement('div');
        box.innerHTML = `<div class="inline-form">${field('ps-instrument-id', 'payment_methods.instrument.id', '')}</div>
            <button type="button" class="copy-btn" id="ps-instrument-create">+ Create a test instrument</button>`;
        section.appendChild(box);
        const button = box.querySelector('button');
        button.addEventListener('click', async () => {
            button.disabled = true;
            try {
                const token = await gateway('/tokens', { type: 'card', number: '4242424242424242', expiry_month: 12, expiry_year: new Date().getFullYear() + 4, cvv: '100' });
                const instrument = await gateway('/instruments', { type: 'token', token: token.token });
                box.querySelector('#ps-instrument-id').value = instrument.id;
            } catch (e) {
                window.showToast?.(e.message, 'error');
            }
            button.disabled = false;
        });
    }

    // ── Wallet sheets (must open straight from the click, before any await) ──
    function major(amount, currency) {
        const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
        return (amount / 10 ** digits).toFixed(digits);
    }

    function googleSheet(amount, currency) {
        const client = new google.payments.api.PaymentsClient({ environment: 'TEST' });
        return client.loadPaymentData({
            apiVersion: 2, apiVersionMinor: 0,
            merchantInfo: { merchantName: 'Demo Store' },
            allowedPaymentMethods: [{
                type: 'CARD',
                parameters: { allowedAuthMethods: ['PAN_ONLY', 'CRYPTOGRAM_3DS'], allowedCardNetworks: ['VISA', 'MASTERCARD', 'AMEX'] },
                tokenizationSpecification: { type: 'PAYMENT_GATEWAY', parameters: { gateway: 'checkoutltd', gatewayMerchantId: window.APP_CONFIG.publicKey } },
            }],
            transactionInfo: { countryCode: 'GB', currencyCode: currency, totalPriceStatus: 'FINAL', totalPrice: major(amount, currency) },
        }).then((data) => {
            const t = JSON.parse(data.paymentMethodData.tokenizationData.token);
            return gateway('/tokens', { type: 'googlepay', token_data: { signature: t.signature, protocolVersion: t.protocolVersion, signedMessage: t.signedMessage } });
        });
    }

    function appleSheet(amount, currency) {
        return new Promise((resolve, reject) => {
            const session = new ApplePaySession(3, {
                countryCode: 'GB', currencyCode: currency,
                supportedNetworks: ['visa', 'masterCard', 'amex'], merchantCapabilities: ['supports3DS'],
                total: { label: 'Demo Store', amount: major(amount, currency) },
            });
            const fail = (message) => { try { session.abort(); } catch (e) { /* already closed */ } reject(new Error(message)); };
            session.onvalidatemerchant = async (event) => {
                try {
                    const res = await fetch(`${api()}/validate-apple-session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appleUrl: event.validationURL }) });
                    if (!res.ok) throw new Error();
                    session.completeMerchantValidation(await res.json());
                } catch (e) { fail('Apple Pay merchant validation failed'); }
            };
            session.onpaymentauthorized = async (event) => {
                try {
                    const token = await gateway('/tokens', { type: 'applepay', token_data: event.payment.token.paymentData });
                    session.completePayment(ApplePaySession.STATUS_SUCCESS);
                    resolve(token);
                } catch (e) {
                    session.completePayment(ApplePaySession.STATUS_FAILURE);
                    reject(e);
                }
            };
            session.oncancel = () => reject(new Error('Apple Pay sheet closed'));
            session.begin();
        });
    }

    // ── Add the credential to the update body ────────────────────────────────
    async function prepare(method, body) {
        if (method === 'instrument') {
            const id = value('ps-instrument-id');
            if (!id) throw new Error('Enter an instrument ID (src_…) or create a test one first.');
            body.payment_methods.instrument.id = id;
            return;
        }
        if (!WALLETS[method]) return;
        if (value('ps-wallet-source') === 'simulated') {
            body.payment_methods = {
                auto_confirm: method,
                [method]: {
                    network_token: {
                        number: value('ps-nt-number').replace(/\s/g, ''),
                        expiry_month: Number(value('ps-nt-month')), expiry_year: Number(value('ps-nt-year')),
                        cryptogram: value('ps-nt-cryptogram'), eci: value('ps-nt-eci'),
                    },
                },
            };
            return;
        }
        const token = await (method === 'googlepay' ? googleSheet : appleSheet)(body.amount, body.currency);
        body.payment_methods[method] = { token: { id: token.token, expires_on: token.expires_on } };
    }

    window.SetupWallets = { render, prepare };
})();
