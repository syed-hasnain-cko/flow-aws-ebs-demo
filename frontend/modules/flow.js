// =============================================
// Flow Widget Module
// =============================================

let showPayButtonLogic = true;
let showCVVField = true;
let isTokenizeOnly = false;
let paymentSessionBody = {};
// The request the CURRENT standard session was created with (default payload + any "Advanced session options").
// null for tokenize-only sessions, which always use the untouched default payload.
let flowEffectiveBody = null;

// Track mounted session for theme re-init
let _flowActiveSession = null;
let _flowActiveComponent = null;   // the Flow / card component currently mounted in #flow-container

// Flow's mount() ADOPTS any <div> that is already inside its container, so rendering a second time on top of an earlier widget left an
// empty box (the old widget's root got re-used). Before every (re-)render: unmount the previous component and clear the container,
// keeping only the static Tokenize / Pay buttons and the result message that live inside it.
function resetFlowContainer(container) {
    try { if (_flowActiveComponent && typeof _flowActiveComponent.unmount === 'function') _flowActiveComponent.unmount(); } catch (e) { /* already gone */ }
    _flowActiveComponent = null;
    if (!container) return;
    [...container.children].forEach(c => {
        if (c.id === 'tokenize-button' || c.id === 'pay-button' || c.classList.contains('success-payment-message')) return;
        c.remove();
    });
}
let _flowIsTokenizeOnly = false;

const performPaymentSubmission = async (submitData) => {
    try {
        document.getElementById('payment-loader').style.display = 'flex';
        const response = await fetch(`${window.APP_CONFIG.apiBaseUrl}/submit-payment-session`, {
            method: "POST",
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(submitData),
        });
        const jsonResponse = await response.json();
        await addToApiLog(
            'POST',
            `submit flow session: ${jsonResponse.id} - /payment-sessions/${jsonResponse.id}/submit`,
            (jsonResponse.id && jsonResponse.status === 'Approved') || (jsonResponse.id && jsonResponse.status === 'Declined') ? 201
                : jsonResponse.id && jsonResponse.status === 'Action Requited' ? 202 : 422,
            submitData,
            jsonResponse
        );
        // A submit error (no id, e.g. payment_flow_invalid) has no further
        // onPaymentCompleted/redirect coming — hide the loader here so the UI
        // doesn't stay stuck on "Verifying Transaction". Flow's own onError
        // still fires from the returned response body for in-SDK handling.
        if (!response.ok || !jsonResponse.id) {
            document.getElementById('payment-loader').style.display = 'none';
        }
        return jsonResponse;
    } catch (error) {
        document.getElementById('payment-loader').style.display = 'none';
        console.error("❌ Submit error:", error);
        showToast('Payment submission failed. Please try again.', 'error');
    }
};

// getFlowAppearance() and mountCardTokenizer() live in utils.js (shared with payment-setup)

let initializeFlow = async (paymentSession, isTokenizeOnly) => {
    // Store for theme re-mount
    _flowActiveSession = paymentSession;
    _flowIsTokenizeOnly = isTokenizeOnly;

    const appearance = getFlowAppearance();
    resetFlowContainer(document.getElementById('flow-container'));
    // Friendly placeholder for #flow-container until Flow reports ready (re-uses the one shown when the button was clicked)
    const skel = window.Common.flowLoading('flow-container', { kind: isTokenizeOnly ? 'card' : 'flow' });

    const tokenizeButton = document.getElementById("tokenize-button");
    const payButton = document.getElementById("pay-button");
    const tokenizedDataContainer = document.querySelector(".success-payment-message");

    if (!isTokenizeOnly) {

        tokenizeButton.style.display = 'none';
        tokenizedDataContainer.style.display = 'none';
        if (!showPayButtonLogic) {
            payButton.style.display = 'inline';
            payButton.classList.add('main-button');
            payButton.textContent = 'Pay Now';

            payButton.addEventListener('click', () => {
                const isTnCChecked = (handleTnCValidation(flowComponent.type));
                if (isTnCChecked) {
                    payButton.classList.add('disabled-button');
                    payButton.textContent = 'Processing...';
                    flowComponent.submit();
                }
            });
        }

        const handlePaymentAdditionalContentMount = (_component, element) => {
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.name = 'injected-payment-agreement-message';
            checkbox.id = _component.selectedPaymentMethodId;
            checkbox.checked = false;

            checkbox.addEventListener('click', () => {
                handleTnCValidation(checkbox.id);
            });

            const label = document.createElement('label');
            const merchantName = "Syed's Shop";
            const text = `I agree to the terms and conditions and authorize ${merchantName} to use my payment details to process the payment.`;
            label.id = `${_component.selectedPaymentMethodId}-label`;
            label.innerHTML = text;
            element.appendChild(checkbox);
            element.appendChild(label);
        };

        // Payment methods that only support immediate/auto capture — submitting
        // capture:false (the Capture toggle's default, unchecked, state) for any
        // of these gets rejected by CKO with a 422 payment_flow_invalid on
        // /payment-sessions/{id}/submit. Add any future method here if it hits
        // the same error.
        const NO_MANUAL_CAPTURE_METHODS = new Set(["alma", "wechatpay"]);

        const handleSubmit = async (self, submitData) => {
     
            const sessionCfg = flowEffectiveBody || paymentSessionBody;
            const submitResponse = await performPaymentSubmission({
                paymentSessionId: paymentSession.id,
                sessionData: submitData,
                amount: paymentSessionBody.amount,     // amount + items stay live (typing a new amount after rendering still submits it, as before)
                items: paymentSessionBody.items,
                "3ds": sessionCfg['3ds'],
                payment_type: sessionCfg.payment_type,
                // processing.order_id is deliberately NOT sent on /payment-sessions — it is patched in here, on /submit,
                // set to the same reference the session was created with.
                processing: { order_id: sessionCfg.reference },
                capture: NO_MANUAL_CAPTURE_METHODS.has(self.type) ? true : sessionCfg.capture
            });
            // Must return the unmodified submit response body to Flow.
            return submitResponse;
        };

        const handleTnCValidation = (checkboxId) => {
            const checkboxElement = document.getElementById(checkboxId);
            const labelElement = document.getElementById(`${checkboxId}-label`);
            if (checkboxElement && !checkboxElement.checked) {
                labelElement.style.color = 'var(--error)';
                return false;
            } else if (checkboxElement) {
                labelElement.style.color = '';
                return true;
            }
            return true;
        };
        

        const checkout = await CheckoutWebComponents({
            publicKey: window.APP_CONFIG.publicKey,
            environment: "sandbox",
            locale: (flowEffectiveBody || paymentSessionBody).locale || "en-GB",
            paymentSession,
            onReady: () => skel.done(),
            appearance: appearance,
            showPayButton: showPayButtonLogic,
            translations: {  
    "pl-PL": {
      "blikCode.label": "Kod BLIK",
      "blikCode.placeholder": "6-cyfrowy kod"
    },
    "sv-SE": {
      "form.first_name": "Förnamn"
    },
    // Flow's default de-DE strings mismatch: the pay button says "Zahlen" but
    // pay_button.redirect_cta (the "click Bezahlen to continue" info text
    // shown on redirect methods like EPS) says „Bezahlen" — align the button
    // to match instead of the other way round, since redirect_cta isn't
    // overridable per-button.
    "de-DE": {
      "pay_button.pay": "Bezahlen"
    }
  },
            componentOptions: {
                flow: {
                    handlePaymentAdditionalContentMount,
                    displayPaymentAdditionalContent: "above_pay_button",
                    expandFirstPaymentMethod: true,
                    captureCardCvv: showCVVField,
                    paymentMethodOrder: [ "card", "googlepay", "paypal", "klarna"]
                },
                card: {
                    data: {
                        cardholderName: 'Syed Hasnain'
                    },
                    displayCardholderName: "bottom",
                    captureBillingAddress:false
                    
                },
                stored_card: {
                    displayMode: "all"
                },
                googlepay: {
              captureBillingAddress: true,
            },
            applepay: {
              captureBillingAddress: true,
            }
          
            },
            handleClick: (_self) => {
                console.log("handleClick is clicked")
                let isTnCChecked = handleTnCValidation(_self.selectedPaymentMethodId);
                if (isTnCChecked) {
                    return { continue: true };
                }
                // Previously the only feedback here was the T&C label turning red — easy to
                // miss, so clicking Pay looked like it silently did nothing.
                showToast('Please accept the terms and conditions to continue.', 'error');
                return { continue: false };
            },
            // onSubmit: (_self) => {
            // },
            // Fires after the customer approves an Apple Pay / Google Pay payment
            // (i.e. after biometrics). Inspect the wallet-provided details here and
            // return { continue: true } to proceed with the payment.
            onAuthorized: (_self, authorizeResult) => {
                console.log("onAuthorized() Result: ", authorizeResult);
                // Persist so it can also be logged on the success page after the
                // wallet approval redirects away from this page.
                try {
                    sessionStorage.setItem('onAuthorized_result', JSON.stringify(authorizeResult));
                } catch (e) {
                    console.warn("Could not persist onAuthorized result:", e);
                }
                return { continue: true };
            },
            onCardBinChanged: (_self, cardMetadata) => {
                console.log("OnCardBinChanged() Result: ", cardMetadata)
            },
            onTokenized: (_self, tokenizeResult) => {
                console.log("OnTokenized() Result: ", tokenizeResult.data);
            },
            onPaymentCompleted: (_component, paymentResponse) => {
                console.log("Create Payment with PaymentId: ", paymentResponse);
                const loader = document.getElementById('payment-loader');
                if (loader) {
                    loader.style.display = 'flex';
                }
                if (!showPayButtonLogic) {
                    payButton.classList.add("disabled-button");
                    payButton.textContent = 'Pay Now';
                }
                setTimeout(() => {
                    window.location.href = `success.html?paymentId=${paymentResponse.id}`;
                }, 800);
            },
            onChange: (component) => {
                if (!component.isValid()) {
                    if (!showPayButtonLogic)
                        payButton.classList.add('disabled-button');
                } else {
                    if (!showPayButtonLogic)
                    console.log(component)
                        payButton.classList.remove('disabled-button');
                }
            },
            onError: (component, error) => {
                console.log(error.details);
                const loader = document.getElementById('payment-loader');
                if (loader) {
                    loader.style.display = 'none';
                }
                showToast(error.message || 'Payment failed. Please try again.', 'error');
                if (!showPayButtonLogic) {
                    payButton.classList.add('main-button');
                    payButton.textContent = 'Pay Now';
                }
                //window.location.href = `failure.html?error=${encodeURIComponent(error.message)}`;
            },
        });

        const flowComponent = checkout.create("flow",
            {
                handleSubmit
            }
        );

        _flowActiveComponent = flowComponent;
        flowComponent.mount(document.getElementById("flow-container"));

    } else {

        if (!showPayButtonLogic) {
            payButton.style.display = 'none';
        }

        // Mount the card form first, then show the button below it
        const cardComponent = await mountCardTokenizer(document.getElementById("flow-container"), paymentSession);
        _flowActiveComponent = cardComponent;

        // Move button below the card form, then successMsg below the button
        const flowContainer = document.getElementById("flow-container");
        tokenizeButton.style.cssText = 'display:block; width:fit-content; margin:16px auto 0;';
        flowContainer.appendChild(tokenizeButton);
        flowContainer.appendChild(tokenizedDataContainer); // keeps result below the button

        tokenizeButton.addEventListener('click', async () => {
            if (await cardComponent.isValid()) {
                const { data } = await cardComponent.tokenize();
                tokenizedDataContainer.innerHTML = `
                    <div style="display:flex; align-items:center; gap:10px; margin-bottom:14px; padding-bottom:12px; border-bottom:1px solid var(--border);">
                        <span style="font-size:22px;">✅</span>
                        <div>
                            <div style="font-weight:700; font-size:14px; color:var(--success);">Card Tokenized Successfully</div>
                            <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">Token ready for payment processing</div>
                        </div>
                    </div>
                    <div class="token-row"><span class="token-label">Token</span><span class="token-value">${data.token}</span></div>
                    <div class="token-row"><span class="token-label">Scheme</span><span class="token-value">${data.scheme}</span></div>
                    <div class="token-row"><span class="token-label">Card Type</span><span class="token-value">${data.card_type}</span></div>
                    <div class="token-row"><span class="token-label">Last 4</span><span class="token-value">•••• ${data.last4}</span></div>
                    <div class="token-row"><span class="token-label">Expiry</span><span class="token-value">${data.expiry_month}/${data.expiry_year}</span></div>
                `;
                tokenizedDataContainer.style.display = 'block';
            }
        });
    }
};

document.addEventListener('DOMContentLoaded', () => {

    const rememberMeToggle = document.getElementById('remember-me-toggle');
    const threeDSToggle = document.getElementById('3ds-toggle');
    const captureToggle = document.getElementById('capture-toggle');
    const paymentTypeSelect = document.getElementById('payment-type-select');
    const nameInput = document.getElementById('name-input');
    const emailInput = document.getElementById('email-input');
    const amountInput = document.getElementById('amount-input');
    const currencySelect = document.getElementById('currency-select');
    const countrySelect = document.getElementById('country-select');
    const localeSelect = document.getElementById('flow-locale-select');

    let currency = CURRENCIES.find(c => c.iso4217 == currencySelect.value);

    paymentSessionBody = {
        // Flow derives its display language from this field by default.
        locale: localeSelect.value,
        currency: currencySelect.value,
        amount: parseInt(amountInput.value * currency.base),
        payment_type: paymentTypeSelect.value,
        capture: captureToggle.value == 'on' ? false : true,
        reference: '#Order_' + Math.floor(Math.random() * 1000) + 1,
        billing: {
            address: {
                country: countrySelect.value,
                address_line1: "Lauterbergerstr. 23",
                city: "Berlin",
                zip: "12347"
            }
        },
        payment_method_configuration: {
            card: {
                store_payment_details: 'collect_consent'
            },
            stored_card: {
                customer_id: "cus_xhsalsrfvkjuxhsxcab2eo4m2y"
            }
        },
        //enabled_payment_methods: ["googlepay"],
        disabled_payment_methods: ["remember_me"],
        processing_channel_id: window.APP_CONFIG.processingChannelId,
        success_url: `${window.location.protocol}//${window.location.host}/success.html`,
        failure_url: `${window.location.protocol}//${window.location.host}/failure.html`,
        customer: {
            email: emailInput.value,
            id: "cus_xhsalsrfvkjuxhsxcab2eo4m2y"
        },
        '3ds': {
            enabled: threeDSToggle.value == 'on' ? false : true
        },
        processing: {
            pan_preference: 'fpan'
        },
        // WeChat Pay rejects the submit request with 422 item_reference_required
        // unless every item carries a `reference` field.
        items: [
            {
                name: "Digital Goods",
                quantity: 1,
                unit_price: parseInt(amountInput.value * currency.base),
                total_amount: parseInt(amountInput.value * currency.base),
                reference: "digital-goods"
            }
        ]
    };

    // Flow button listeners
    const renderFlowButton = document.getElementById("flow-button");
    const renderTokenizeOnlyButton = document.getElementById("tokenize-only-button");
    const flowContainer = document.getElementById("flow-container");

    // Shared by the two render buttons and every "reinit if mounted" listener
    // below, so any config change recreates the session the same way the
    // original button click did.
    const createAndInitializeFlowSession = async function (tokenizeOnly) {
        let skel = null;
        try {
            isTokenizeOnly = tokenizeOnly;
            // Standard flow = default payload + the "Advanced session options" the user set (none by default).
            // Tokenize-only never reads them: it keeps sending the untouched default payload.
            let requestBody = paymentSessionBody;
            flowEffectiveBody = null;
            if (!tokenizeOnly && window.FlowConfig) {
                const cfg = window.FlowConfig.apply(paymentSessionBody);
                if (cfg.errors.length) { showToast(cfg.errors[0], 'error'); return; }
                requestBody = cfg.body;
                flowEffectiveBody = cfg.body;
            }
            // The wait starts here (payment-session call, then SDK start-up, then Flow rendering): show the placeholder right away.
            resetFlowContainer(flowContainer);
            flowContainer.style.display = 'block';
            skel = window.Common.flowLoading(flowContainer, { kind: tokenizeOnly ? 'card' : 'flow', label: 'Creating your secure payment session…' });
            const getResponse = await fetch(`${window.APP_CONFIG.apiBaseUrl}/payment-sessions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody),
            });
            let getData = await getResponse.json();
            await addToApiLog(
                'POST',
                `create ${tokenizeOnly ? 'tokenization-only ' : ''}flow payment session: ${getData.id} - /payment-sessions`,
                getData.id ? 201 : 422,
                requestBody,
                getData
            );
            flowContainer.style.display = 'block';
            await initializeFlow(getData, tokenizeOnly);
        } catch (error) {
            console.error(error);
            if (skel) skel.fail(error && error.message);
            showToast('Failed to create payment session. Please try again.', 'error');
        }
    };

    // Most session fields (currency, country, locale, 3DS, capture, payment
    // type, remember-me) are fixed at session-creation time — Flow can't pick
    // up a change to them via a re-mount, so if a session is already mounted,
    // changing any of these must recreate it from scratch. Name/email/amount
    // are deliberately excluded — those are read live by handleSubmit/tokenize
    // and don't require a new session.
    const reinitFlowIfMounted = async function () {
        if (flowContainer && flowContainer.style.display !== 'none' && _flowActiveSession) {
            await createAndInitializeFlowSession(_flowIsTokenizeOnly);
        }
    };

    currencySelect.addEventListener('change', async function () {
        paymentSessionBody.currency = this.value;
        await reinitFlowIfMounted();
    });

    countrySelect.addEventListener('change', async function () {
        paymentSessionBody.billing.address.country = this.value;
        await reinitFlowIfMounted();
    });

    localeSelect.addEventListener('change', async function () {
        // Flow derives its display language from this field at session-creation
        // time, so changing it always requires a fresh session (handled by
        // reinitFlowIfMounted below like every other non-excluded field).
        paymentSessionBody.locale = this.value;
        await reinitFlowIfMounted();
    });

    threeDSToggle.addEventListener('change', async function () {
        paymentSessionBody['3ds'].enabled = this.checked;
        await reinitFlowIfMounted();
    });

    captureToggle.addEventListener('change', async function () {
        paymentSessionBody.capture = this.checked;
        await reinitFlowIfMounted();
    });

    rememberMeToggle.addEventListener('change', async function () {
        if (!this.checked) {
            paymentSessionBody['disabled_payment_methods'] = ['remember_me'];
        } else {
            delete paymentSessionBody['disabled_payment_methods'];
        }
        await reinitFlowIfMounted();
    });

    paymentTypeSelect.addEventListener('change', async (e) => {
        paymentSessionBody.payment_type = e.target.value;
        await reinitFlowIfMounted();
    });

    nameInput.addEventListener('input', (e) => {
        paymentSessionBody.customer.name = e.target.value;
    });

    emailInput.addEventListener('input', (e) => {
        paymentSessionBody.customer.email = e.target.value;
    });

    amountInput.addEventListener('input', (e) => {
        paymentSessionBody.amount = parseInt(amountInput.value * currency.base);
        paymentSessionBody.items[0].unit_price = parseInt(amountInput.value * currency.base);
    });

    renderFlowButton.addEventListener('click', () => createAndInitializeFlowSession(false));

    renderTokenizeOnlyButton.addEventListener('click', () => createAndInitializeFlowSession(true));

});

// Re-mount the Checkout SDK with updated theme appearance when the user switches theme.
// Uses the stored session — no new API call required.
document.addEventListener('themechange', async () => {
    const flowContainer = document.getElementById('flow-container');
    if (!_flowActiveSession || !flowContainer || flowContainer.style.display === 'none') return;

    // Preserve the static button + message elements, clear only the SDK content
    const tokenizeButton = document.getElementById('tokenize-button');
    const payButton = document.getElementById('pay-button');
    const successMsg = document.querySelector('.success-payment-message');

    // Detach static elements so they survive the innerHTML wipe
    if (tokenizeButton) tokenizeButton.remove();
    if (payButton) payButton.remove();
    if (successMsg) successMsg.remove();

    flowContainer.innerHTML = '';

    // Re-attach static elements
    if (tokenizeButton) flowContainer.appendChild(tokenizeButton);
    if (payButton) flowContainer.appendChild(payButton);
    if (successMsg) flowContainer.appendChild(successMsg);

    // Re-initialize with the stored session and fresh appearance
    await initializeFlow(_flowActiveSession, _flowIsTokenizeOnly);
});
