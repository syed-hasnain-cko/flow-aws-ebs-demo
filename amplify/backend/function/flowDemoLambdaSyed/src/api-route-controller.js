const axios = require('axios');
const router = require('express').Router();
const path = require('path');
const https = require('https');
const { X509Certificate } = require('crypto');
require('dotenv').config()
const {Checkout} = require('checkout-sdk-node');
const config = require('./config');
const accountConfig = require('./account-config');
accountConfig.install(config);   // makes config.sk/pk/… request-aware (custom account from the Settings page, else env defaults)
const fs = require("fs");

const {
  SecretsManagerClient,
  GetSecretValueCommand,
} = require("@aws-sdk/client-secrets-manager");

const secretsManager = new SecretsManagerClient();

// Resolves to the SDK client for the account active on THIS request (custom credentials from Settings, else the env defaults).
const cko = new Proxy({}, { get: (_t, prop) => accountConfig.getCko(config)[prop] });

// Custom account (Settings page): opens the sealed token for THIS request only, then the /account routes. Must stay above every other route.
router.use(accountConfig.middleware);
router.use('/account', accountConfig.router);

// Webhook events live in the shared store (DynamoDB, with an in-memory safety net) — see webhook-store.js.
const webhookStore = require('./webhook-store');

router.post('/payment-sessions', async (req, res) => {
  if (!req.body || !req.body.amount || !req.body.currency) {
      return res.status(400).send({ error: 'amount and currency are required' });
  }
  // overrideSecretKey lets the Forward API tab tokenize using its own configured
  // secret key instead of the global SECRET_KEY, without affecting any other tab.
  // useForwardCreds: the Forward tab has no key of its own in the browser → use the Forward credentials resolved server-side
  // (the visitor's Settings account if they set one, else the server's FORWARD_* defaults). The key never reaches the browser.
  const { overrideSecretKey, useForwardCreds, ...sessionBody } = req.body;
  try {
      const response = await axios.post(`${accountConfig.gwUrl()}/payment-sessions`, sessionBody, {
          headers: {
              Authorization: `Bearer ${overrideSecretKey || (useForwardCreds ? forwardCreds().secretKey : config.sk)}`,
          },
      });
      res.send(response.data);
  } catch (error) {
      res.status(error.response?.status || 500).send(error.response?.data || { error: error.message });
  }

})

router.post('/payment-setups', async (req, res) => {
    try {
        const response = await axios.post(`${accountConfig.gwUrl()}/payments/setups`, req.body, {
            headers: {
                Authorization: `Bearer ${config.sk}`,
                'Content-Type': 'application/json'
            },
        });
        res.send(response.data);
    } catch (error) {
        console.error("Payment Setup Error:", error.response ? error.response.data : error.message);
        res.status(error.response?.status || 500).send(error.response ? error.response.data : { error: "Internal Server Error" });
    }
});

router.put('/update-payment-setups', async (req, res) => {
    try {
        const response = await axios.put(`${accountConfig.gwUrl()}/payments/setups/${req.query.setupId}`, req.body, {
            headers: {
                Authorization: `Bearer ${config.sk}`,
                'Content-Type': 'application/json'
            },
        });
        res.send(response.data);
    } catch (error) {
        res.status(error.response?.status || 500).send(error.response ? error.response.data : error.message);
    }
});

router.post('/confirm-payment-setups', async (req, res) => {
    try {
        const response = await axios.post(
            `${accountConfig.gwUrl()}/payments/setups/${req.query.setupId}/confirm/${req.query.methodName}`, {},
            { headers: { Authorization: `Bearer ${config.sk}` } }
        );
        res.send(response.data);
    } catch (error) {
        // Forward CKO's actual status (e.g. 422 validation errors) instead of masking
        // every failure as a 500 — the frontend and API log need the real code to show
        // a useful error instead of "Internal Server Error" for what's really a 4xx.
        res.status(error.response?.status || 500).send(error.response?.data || error.message);
    }
});

router.get('/get-payment-setup', async (req, res) => {
  try {
      const response = await axios.get(
          `${accountConfig.gwUrl()}/payments/setups/${req.query.setupId}`, 
          { headers: { Authorization: `Bearer ${config.sk}` } }
      );
      res.send(response.data);
  } catch (error) {
      res.status(500).send(error.response?.data || error.message);
  }
});

router.get('/get-payment-details', async(req, res) => {
    try {
        const response = await axios.get(`${accountConfig.gwUrl()}/payments/${req.query.paymentId}`, {
            headers: {
                Authorization: `Bearer ${config.sk}`,
            },
        });
        res.send(response.data);
    } catch (error) {
        res.status(500).send({ error: error.response?.data || error.message });
    }
})

router.get('/get-payment-actions', async(req, res) => {
    try {
        const response = await axios.get(`${accountConfig.gwUrl()}/payments/${req.query.paymentId}/actions`, {
            headers: {
                Authorization: `Bearer ${config.sk}`,
            },
        });
        res.send(response.data);
    } catch (error) {
        res.status(500).send({ error: error.response?.data || error.message });
    }
})

router.post('/capture-payment', async(req,res) => {
    try{
        // Optional partial-capture amount (minor units) — forwarded only when
        // present, so every existing caller (full capture, no body) is unaffected.
        const captureBody = req.body?.amount ? { amount: req.body.amount } : {};
        const response = await axios.post(`${accountConfig.gwUrl()}/payments/${req.query.paymentId}/captures`, captureBody, {
            headers: {
                Authorization: `Bearer ${config.sk}`,
            },
        });
        res.send(response.data);
    }
    catch(error){
        res.status(error.response?.status || 500).send(error.response?.data || { error: error.message });
    }
})

// Increments a previously-requested Estimated authorization's amount, or
// (amount: 0) extends its validity period — see
// /payments/manage-payments/authorize-a-payment/adjust-an-estimated-authorization.
// No existing route covers this CKO endpoint (POST /payments/{id}/authorizations).
router.post('/increment-authorization', async (req, res) => {
    try {
        const response = await axios.post(`${accountConfig.gwUrl()}/payments/${req.query.paymentId}/authorizations`, {
            amount: req.body.amount,
            reference: req.body.reference,
        }, {
            headers: { Authorization: `Bearer ${config.sk}` },
        });
        res.send(response.data);
    } catch (error) {
        res.status(error.response?.status || 500).send(error.response?.data || { error: error.message });
    }
})

router.post('/void-payment', async(req,res) => {
    try{
        const response = await axios.post(`${accountConfig.gwUrl()}/payments/${req.query.paymentId}/voids`,{}, {
            headers: {
                Authorization: `Bearer ${config.sk}`,
            },
        });
        res.send(response.data);
    }
    catch(error){
        res.status(500).send({ error: error.response?.data || error.message });
    }
})

router.post('/refund-payment', async(req,res) => {
    try{
        const response = await axios.post(`${accountConfig.gwUrl()}/payments/${req.query.paymentId}/refunds`, {}, {
            headers: {
                Authorization: `Bearer ${config.sk}`,
            },
        });
        res.send(response.data);
    }
    catch(error){
        res.status(500).send({ error: error.response?.data || error.message });
    }
})

router.post("/google-pay", async (req, res) => {
    const { signature, protocolVersion, signedMessage, currency, price } =
      req.body;
    try {
      const token = await cko.tokens.request({
        type: "googlepay",
        token_data: {
          signature,
          protocolVersion,
          signedMessage,
        },
      });
  
      console.log("Google Pay tokenization outcome", token);
  
      const payment = await cko.payments.request({
        source: {
          type: "token",
          token: token.token,
          // Optional — forwarded when the Google Pay sheet collected a billing
          // address/phone (Standard "Require Billing Address"/"Require Billing
          // Phone" toggles, or Express Checkout). For a token source, CKO
          // documents these as overriding whatever was set during tokenization.
          billing_address: req.body.billing?.address,
          phone: req.body.billing?.phone,
        },
        amount: req.body.amount,
        currency : currency,
        reference: req.body.reference,
        customer:req.body.customer,
        // Optional — forwarded when the Google Pay sheet collected a shipping
        // address (Standard "Require Shipping Address" toggle, or Express
        // Checkout), converted client-side into CKO's shipping.address shape.
        shipping: req.body.shipping,
        '3ds':req.body['3ds'],
        capture: req.body.capture,
        processing_channel_id:req.body.processing_channel_id,
        success_url:req.body.success_url,
        failure_url:req.body.failure_url,
        payment_type:req.body.payment_type

      });
      res.send({
        payment: payment,
        token_info: {
       token: token,
        token_data: {
          signature,
          protocolVersion,
          signedMessage,
        }
        }
 
        });
    } catch (error) {
      console.log(error);
      res.status(500).send({ error: error.message || 'Google Pay processing failed' });
    }
  });

router.post("/validate-apple-session", async (req, res) => {
   
 let requestBody = req.body;
 console.log("RequestBody", requestBody)
  if (!requestBody || Object.keys(requestBody).length === 0) {
    if (req.apiGateway && req.apiGateway.event && req.apiGateway.event.body) {
      try {
        requestBody = JSON.parse(req.apiGateway.event.body);
      } catch (e) {
        console.error("Failed to parse API Gateway event body:", e);
        return res.status(400).send({ error: "Invalid JSON in request body from API Gateway" });
      }
    }
  }



  const { appleUrl } = requestBody;
  console.log(appleUrl)

   if (!appleUrl || typeof appleUrl !== 'string' || !appleUrl.startsWith('https://')) {
    return res.status(400).send({ error: "Invalid or missing appleUrl" });
  }

  let applePayCertName = process.env.APPLE_PAY_SYED_CERT_SECRET_NAME;
  let applePayKeyName = process.env.APPLE_PAY_SYED_KEY_SECRET_NAME;

  try {
    const certSecret = await secretsManager.send(
      new GetSecretValueCommand({
        SecretId: applePayCertName,
      })
    );
    const keySecret = await secretsManager.send(
      new GetSecretValueCommand({
        SecretId: applePayKeyName,
      })
    );
    const cert = certSecret.SecretString;
    const key = keySecret.SecretString;

    // Apple's "SSL certificate error" 400 means the client cert was rejected —
    // most often expired, or issued for a different merchantIdentifier than the
    // one below. Decode it up front so the real cause is visible without needing
    // CloudWatch access — attached to the error response below if Apple rejects it.
    let certDiagnostic;
    try {
      const parsedCert = new X509Certificate(cert);
      certDiagnostic = {
        subject: parsedCert.subject,
        issuer: parsedCert.issuer,
        validFrom: parsedCert.validFrom,
        validTo: parsedCert.validTo,
        isExpired: new Date(parsedCert.validTo) < new Date(),
        merchantIdentifierUsed: config.appleMerchantId
      };
      console.log("Apple Pay cert diagnostic:", certDiagnostic);
    } catch (certParseError) {
      certDiagnostic = { certParseError: certParseError.message };
      console.error("Apple Pay cert could not be parsed as X509 — check Secrets Manager value formatting (real newlines, not literal \\n):", certParseError.message);
    }

  const postData = JSON.stringify({
      merchantIdentifier: config.appleMerchantId,
      domainName: process.env.DOMAIN_NAME,
      displayName: process.env.DISPLAY_NAME,
    });
    
    // Calculate content length (REQUIRED for POST requests to Apple)
    const postDataLength = Buffer.byteLength(postData, 'utf8');

    const url = new URL(appleUrl);
    
    // 💡 Use explicit hostname and path from the URL object
    const requestOptions = {
      hostname: url.hostname, 
      port: 443, 
      path: url.pathname,
      method: "POST",
      
      cert: cert, 
      key: key,
      
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': postDataLength 
      },
    };

    const appleReq = https.request(requestOptions, (appleRes) => {
      let data = '';
      appleRes.on('data', (chunk) => {
        data += chunk;
      });
      appleRes.on('end', () => {
        // Apple's merchant validation endpoint returns plain text/HTML (not JSON)
        // on cert/domain/merchantId mismatches — log the raw body + status so the
        // actual reason is visible instead of a generic "failed to parse" 500.
        console.log("Apple merchant validation response:", appleRes.statusCode, data);
        try {
          const parsed = JSON.parse(data);
          if (appleRes.statusCode >= 400) {
            return res.status(appleRes.statusCode).send({ ...parsed, certDiagnostic });
          }
          res.status(appleRes.statusCode).send(parsed);
        } catch (parseError) {
          res.status(appleRes.statusCode || 500).send({
            error: "Apple's merchant validation response was not valid JSON",
            appleStatusCode: appleRes.statusCode,
            appleResponseBody: data,
            certDiagnostic
          });
        }
      });
    });

    appleReq.on('error', (e) => {
      console.error(e);
      res.status(400).send({ error: e.message });
    });

    appleReq.write(postData);
    appleReq.end();

  } catch (err) {
    console.log(err);
    res.status(400).send({ error: err.message });
  }
});

router.post("/apple-pay", async (req, res) => {  
  const { version, data, signature, header } =
    req.body.details.token.paymentData;

  try {
    const token = await cko.tokens.request({
      token_data: {
        version: version,
        data: data,
        signature: signature,
        header: {
          ephemeralPublicKey: header.ephemeralPublicKey,
          publicKeyHash: header.publicKeyHash,
          transactionId: header.transactionId,
        },
      },
    });

    console.log("Apple Pay tokenization outcome", token);

      const payment = await cko.payments.request({
        source: {
          type: "token",
          token: token.token,
          // Optional — forwarded when the Apple Pay sheet collected a billing
          // contact (Standard "Required Billing Contact Fields", or Express
          // Checkout). For a token source, CKO documents these as overriding
          // whatever was set during tokenization.
          billing_address: req.body.billing?.address,
          phone: req.body.billing?.phone,
        },
        amount: req.body.amount,
        currency : req.body.currency,
        reference: req.body.reference,
        customer:req.body.customer,
        // Optional — forwarded when the Apple Pay sheet collected a shipping
        // address (Standard "Required Shipping Contact Fields", or Express
        // Checkout), converted client-side into CKO's shipping.address shape.
        shipping: req.body.shipping,
        '3ds':req.body['3ds'],
        capture: req.body.capture,
        processing_channel_id:req.body.processing_channel_id,
        success_url:req.body.success_url,
        failure_url:req.body.failure_url,
        payment_type:req.body.payment_type

      });

      let paymentAndTokenResponse = {
        paymentData : req.body.details.token.paymentData,
        token : token,
        payment: payment
      }
      res.send(paymentAndTokenResponse);
      console.log("Apple Pay payment outcome", payment);
  } catch (err) {
    res.status(500).send({ error: err.message || 'Apple Pay processing failed' });
  }
});




router.post("/submit-payment-session", async (req, res) => {
  
  const paymentSessionId = req.body.paymentSessionId;
  const flowSubmitData = req.body.sessionData;
  const items = req.body.items
  const threeds = req.body['3ds']


  const sessionReq = {
      amount : req.body.amount,
      session_data: flowSubmitData?.session_data,
      items: items,
      "3ds": threeds,
      payment_type: req.body.payment_type,
      // Forwarded when set (e.g. Alma requires capture:true — no manual-capture support)
      capture: req.body.capture
  };
  
  
  if (!paymentSessionId || !sessionReq.session_data) {
      return res.status(400).send({ error: "Missing required data in request." });
  }

  try {
      const response = await axios.post(
          `${accountConfig.gwUrl()}/payment-sessions/${paymentSessionId}/submit`,
          sessionReq,
          {
              headers: {
                  Authorization: `Bearer ${config.sk}`,
              },
          }
      );
      res.send(response.data);
  } catch (error) {
      // Flow's handleSubmit contract requires the unmodified CKO response body
      // back (per SubmitPaymentSession docs) so it can recognize a submit error
      // and call onError / stop the "Verifying Transaction" state. Wrapping this
      // in { error: ... } with a hardcoded 500 broke that contract — Flow just
      // hung indefinitely instead of surfacing the real payment_flow_invalid /
      // declined reason.
      res.status(error.response?.status || 500).send(
          error.response?.data || { message: "An unknown error occurred during payment submission." }
      );
  }
});
  
  router.get("/config", (req, res) => {
    res.send({
        pk: config.pk,
        isLive: config.isLive,
        appleMerchantId: config.appleMerchantId,
        googleMerchantId: config.googleMerchantId,
        processingChannelId: config.processingChannelId
    });
  });

  router.post('/webhook', async (req, res) => {
    // custom account active → secret not validated (it belongs to the visitor's own processing channel)
    if (!accountConfig.customAccountActive() && !accountConfig.webhookSecrets().includes(req.headers['authorization'])) {
        return res.sendStatus(401);
    }

    const event = req.body;
    const paymentId = event?.data?.id;

    // Both stores write to the shared table and never throw, so nothing here can affect the 200 CKO needs.
    //  - one-slot-per-id store read by /webhook-event (success/failure pages, Payments Setup, Payouts, Wallets, Auth Types, Disputes)
    //  - the Standalone Suite's non-consuming buffer (also covers events with no data.id, e.g. network_token_update, card_updated)
    await Promise.all([
        paymentId ? webhookStore.put('cko', paymentId, { type: event.type, data: event.data }, { uid: event.id, slot: true }) : null,
        standaloneRoutes.recordWebhook(event),
    ]);
    if (paymentId) console.log(`Webhook stored: type=${event.type}, paymentId=${paymentId}`);

    res.sendStatus(200);
});

router.get('/webhook-event', async (req, res) => {
    const { paymentId } = req.query;

    if (!paymentId) {
        return res.status(400).send({ error: 'paymentId query param is required' });
    }

    const event = await webhookStore.take('cko', paymentId, 'latest');   // consumes the slot, like before

    if (!event) {
        return res.status(404).send({ found: false });
    }

    res.send({ found: true, ...event });
});

router.post('/card-metadata', async (req, res) => {
  try {
      const response = await axios.post(
          `${accountConfig.gwUrl()}/metadata/card`,
          req.body,
          {
              headers: {
                  Authorization:  `Bearer ${config.sk}`,
                  'Content-Type': 'application/json',
              },
          }
      );
      return res.status(response.status).json(response.data);
  } catch (error) {
      return res.status(error.response?.status || 500).json(error.response?.data || { error: error.message });
  }
});

router.post('/payouts', async (req, res) => {
  try {
      if (!req.body || !req.body.amount || !req.body.currency || !req.body.destination) {
          return res.status(400).json({ error: 'amount, currency, and destination are required' });
      }

      const configState = {
          currencyAccountId:   config.currencyAccountId   || 'MISSING',
          processingChannelId: config.processingChannelId || 'MISSING',
          gwUrl:               accountConfig.gwUrl()         || 'MISSING',
      };
      console.log('[/payouts] config state:', JSON.stringify(configState));

      if (!config.currencyAccountId) {
          return res.status(400).json({ error: 'CURRENCY_ACCOUNT_ID not set in Lambda env vars', configState });
      }
      if (!config.processingChannelId) {
          return res.status(400).json({ error: 'PROCESSING_CHANNEL_ID not set in Lambda env vars', configState });
      }

      const payoutBody = {
          ...req.body,
          source: {
              type: 'currency_account',
              id:   config.currencyAccountId,
          },
          processing_channel_id: config.processingChannelId,
      };

      console.log('[/payouts] sending to CKO:', JSON.stringify({
          amount:   payoutBody.amount,
          currency: payoutBody.currency,
          sourceId: payoutBody.source.id,
          processingChannelId: payoutBody.processing_channel_id,
          destType: payoutBody.destination?.type,
      }));

      const response = await axios.post(`${accountConfig.gwUrl()}/payments`, payoutBody, {
          headers: {
              Authorization:  `Bearer ${config.sk}`,
              'Content-Type': 'application/json',
          },
      });

      console.log('[/payouts] CKO response status:', response.status);
      return res.status(response.status).json(response.data);

  } catch (error) {
      const errPayload = {
          error:   error.message,
          ckoData: error.response?.data || null,
          status:  error.response?.status || null,
      };
      console.error('[/payouts] error:', JSON.stringify(errPayload));
      return res.status(error.response?.status || 500).json(errPayload);
  }
});
// ── Forward API credentials ─────────────────────────────────────────────────────────────────────────
// Which credentials the Forward tab uses, in order: a key the visitor typed into the Forward panel (sent in the request BODY,
// never a URL) → their Settings account (sealed token) → the server's FORWARD_* defaults. The default keys never leave the server.
function forwardCreds(overrideSecretKey) {
    const own = accountConfig.customValue;
    const secretKey = overrideSecretKey || own('secretKey') || config.forwardSecretKey;
    return {
        secretKey,
        publicKey: own('publicKey') || config.forwardPublicKey,
        processingChannelId: own('processingChannelId') || config.forwardProcessingChannelId,
        source: overrideSecretKey ? 'forward-panel' : own('secretKey') ? 'settings-account' : 'server-default',
    };
}
const maskKey = (v) => (v && v.length > 12 ? `${v.slice(0, 8)}…${v.slice(-4)}` : v ? '••••' : '');   // prefix + last 4 only
const keyInfo = (v, source) => (v ? { set: true, masked: maskKey(v), ...(source ? { source } : {}) } : { set: false });

router.get('/forward-config', (_req, res) => {
  const c = forwardCreds();
  res.set('Cache-Control', 'no-store');
  res.send({
      publicKey: c.publicKey,                         // public by design
      processingChannelId: c.processingChannelId,     // not a secret
      // Secrets are NEVER returned. These three stay empty strings so a browser still running an older version of the page
      // sends no override and the routes below use the server-side default. Masked information is in `defaults`.
      secretKey: '', stripeApiKey: '', adyenApiKey: '',
      defaults: {
          secretKey: keyInfo(c.secretKey, c.source),
          stripeApiKey: keyInfo(config.forwardStripeApiKey, 'server-default'),
          adyenApiKey: keyInfo(config.forwardAdyenApiKey, 'server-default'),
      },
  });
});

// The built-in destinations (Stripe / Adyen / Checkout.com) need their API key in the destination request's headers. The browser
// writes a placeholder instead and the server swaps in the real default — but ONLY when the destination host is that provider's
// own host, so the open endpoint cannot be used to send a default key to a host of someone's choosing.
const SERVER_TOKENS = [
    { token: '{{server.secret_key}}',     label: 'Checkout.com secret key', host: /^([a-z0-9]+\.)?api\.(sandbox\.)?checkout\.com$/, value: (c) => c.secretKey },
    { token: '{{server.stripe_api_key}}', label: 'Stripe API key',          host: /^api\.stripe\.com$/,                              value: () => config.forwardStripeApiKey },
    { token: '{{server.adyen_api_key}}',  label: 'Adyen API key',           host: /^([a-z0-9-]+\.)*adyen\.com$/,                     value: () => config.forwardAdyenApiKey },
];
function resolveServerTokens(destinationRequest, creds) {
    const raw = destinationRequest && destinationRequest.headers && destinationRequest.headers.raw;
    if (!raw || typeof raw !== 'object') return null;
    let host = '';
    try { const u = new URL(String(destinationRequest.url || '')); host = u.protocol === 'https:' ? u.hostname.toLowerCase() : ''; } catch (e) { /* no valid URL */ }
    for (const [name, v] of Object.entries(raw)) {
        if (typeof v !== 'string') continue;
        for (const t of SERVER_TOKENS) {
            if (!v.includes(t.token)) continue;
            if (!t.host.test(host)) return `${t.token} (the server's default ${t.label}) can only be sent to that provider's own host, not "${host || 'an invalid URL'}". Enter your own key instead.`;
            const real = t.value(creds);
            if (!real) return `The server has no default ${t.label} configured — enter your own in Forward API Config.`;
            raw[name] = v.split(t.token).join(real);
        }
    }
    return null;
}

router.post('/forward-request', async (req, res) => {
  const { overrideSecretKey, ...forwardBody } = req.body || {};
  if (!forwardBody || !forwardBody.source || !forwardBody.destination_request) {
      return res.status(400).json({ error: 'source and destination_request are required' });
  }
  const creds = forwardCreds(overrideSecretKey);
  const tokenError = resolveServerTokens(forwardBody.destination_request, creds);
  if (tokenError) return res.status(400).json({ error: tokenError });
  try {
      const response = await axios.post(`${accountConfig.gwUrl()}/forward`, forwardBody, {
          headers: {
              Authorization: `Bearer ${creds.secretKey}`,
              'Content-Type': 'application/json',
          },
      });
      return res.status(response.status).json(response.data);
  } catch (error) {
      log('error', '/forward-request', 'forward_error', { message: error.response ? JSON.stringify(error.response.data) : error.message });
      return res.status(error.response?.status || 500).json(error.response?.data || { error: error.message });
  }
});

// Credentials in a URL end up in access logs and browser history — refuse them. (A page loaded before this change still sends
// them; the message tells the visitor to reload.)
const noKeyInUrl = (req, res) => {
  if (req.query.overrideSecretKey === undefined) return false;
  res.status(400).json({ error: 'Keys are no longer accepted in the URL. Reload the page (Cmd+Shift+R) to get the current version.' });
  return true;
};

router.get('/forward-request', async (req, res) => {
  if (noKeyInUrl(req, res)) return;
  const { id } = req.query;
  if (!id) {
      return res.status(400).json({ error: 'id query param is required' });
  }
  try {
      const response = await axios.get(`${accountConfig.gwUrl()}/forward/${encodeURIComponent(id)}`, {
          headers: { Authorization: `Bearer ${forwardCreds().secretKey}` },
      });
      return res.status(response.status).json(response.data);
  } catch (error) {
      return res.status(error.response?.status || 500).json(error.response?.data || { error: error.message });
  }
});

// GET for the default / Settings credentials, POST when the visitor typed their own key (body, not URL).
async function loadForwardInstruments(customerId, secretKey, res) {
  if (!customerId) {
      return res.status(400).json({ error: 'customerId is required' });
  }
  const gw = accountConfig.gwUrl();
  try {
      const customerRes = await axios.get(`${gw}/customers/${encodeURIComponent(customerId)}`, {
          headers: { Authorization: `Bearer ${secretKey}` },
      });
      const instrumentRefs = customerRes.data?.instruments || [];

      const instruments = await Promise.all(instrumentRefs.map(async (ref) => {
          try {
              const instRes = await axios.get(`${gw}/instruments/${encodeURIComponent(ref.id)}`, {
                  headers: { Authorization: `Bearer ${secretKey}` },
              });
              return instRes.data;
          } catch (e) {
              return { id: ref.id, type: ref.type, error: 'Failed to load instrument details' };
          }
      }));

      return res.json({ customerId, instruments });
  } catch (error) {
      return res.status(error.response?.status || 500).json(error.response?.data || { error: error.message });
  }
}
router.get('/forward-customer-instruments', (req, res) => {
  if (noKeyInUrl(req, res)) return;
  return loadForwardInstruments(req.query.customerId, forwardCreds().secretKey, res);
});
router.post('/forward-customer-instruments', (req, res) => {
  const { customerId, overrideSecretKey } = req.body || {};
  return loadForwardInstruments(customerId, forwardCreds(overrideSecretKey).secretKey, res);
});

router.get('/forward-jwks', async (_req, res) => {
  try {
      const response = await axios.get('https://forward.sandbox.checkout.com/.well-known/jwks');
      return res.status(response.status).json(response.data);
  } catch (error) {
      return res.status(error.response?.status || 500).json(error.response?.data || { error: error.message });
  }
});

router.post("/payments", async (req, res) => {
  try {
      // Supports either a token source (every existing caller — wallets,
      // payment-setup) or a raw card source (Authorization Types tab, which
      // needs exact card numbers/amounts to trigger partial-auth/enhanced-auth
      // scenarios — same reasoning as the Disputes tab's raw-card route).
      const src = req.body.source || {};
      // Additive source types for the Standalone Suite tab: a stored instrument
      // (src_…, optionally opting out of RTAU via allow_update:false) and a
      // network token. Any caller that sends neither behaves exactly as before.
      const source = src.type === "network_token"
          ? src
          : src.id
          ? { type: "id", id: src.id, cvv: src.cvv, allow_update: src.allow_update }
          : src.token
          ? { type: "token", token: src.token }
          : {
              type: "card",
              number: src.number,
              expiry_month: src.expiry_month,
              expiry_year: src.expiry_year,
              cvv: src.cvv,
              name: src.name,
              allow_update: src.allow_update,
              // Subsequent merchant-initiated payments (Authorization Types → AFT recurring/unscheduled) mark the card as stored.
              stored: src.stored,
            };

      const payment = await cko.payments.request({
          source,
          amount:                req.body.amount,
          capture: req.body.capture,
          currency:              req.body.currency,
          reference:             req.body.reference || `#Order_${Math.floor(Math.random() * 10000)}`,
          processing_channel_id: req.body.processing_channel_id,
          success_url:           req.body.success_url,
          failure_url:           req.body.failure_url,
          payment_type:          req.body.payment_type,
          // Optional — lets callers (e.g. the Wallets tab's Flow tokenize
          // flow) attach the wallet-provided email/name so CKO upserts a
          // Customer record tied to this payment, without affecting any
          // caller that omits it.
          customer:              req.body.customer,
          // Optional — Authorization Types tab fields. Final/Estimated/Partial
          // auth (authorization_type, partial_authorization), and American
          // Express Enhanced Auth / Discover Enhanced Decisioning (shipping,
          // payment_ip, items — see api-route-controller.js git history for the
          // docs links). All omitted (undefined) for every other caller.
          authorization_type:      req.body.authorization_type,
          partial_authorization:   req.body.partial_authorization,
          shipping:                req.body.shipping,
          payment_ip:              req.body.payment_ip,
          items:                   req.body.items,
          description:             req.body.description,
          // Optional — Standalone Suite tab. 3ds carries authentication_id (a
          // Standalone Sessions sid_…) or third-party eci/cryptogram/xid/version;
          // processing carries provision_network_token; the rest drive RTAU
          // (MIT/COF) and 3RI scenarios. All undefined for every other caller.
          "3ds":                   req.body["3ds"],
          processing:              req.body.processing,
          merchant_initiated:      req.body.merchant_initiated,
          previous_payment_id:     req.body.previous_payment_id,
          // Optional — Account Funding Transactions (Authorization Types tab): the funds' sender / recipient and the
          // payment purpose. All undefined for every other caller.
          sender:                  req.body.sender,
          recipient:               req.body.recipient,
          instruction:             req.body.instruction,
          // Optional — Smart Dunning tab: scheduled retries ({ enabled, dunning: { enabled, max_attempts, end_after_days }, downtime }).
          // Undefined for every other caller.
          retry:                   req.body.retry,
      });
      res.send({ payment });
  } catch (error) {
      console.log(error);
      // checkout-sdk-node throws errors shaped as { http_code, body }, not
      // axios's { response: { status, data } } — using the wrong shape here
      // would always fall back to a generic 500 and hide the real CKO
      // response_code/response_summary (e.g. a declined partial-auth test).
      res.status(error.http_code || 500).send(error.body || { error: error.message || 'Payment processing failed' });
  }
});

router.use('/competitors/stripe', require('./competitors/stripe-routes'));
router.use('/competitors/adyen', require('./competitors/adyen-routes'));
router.use('/disputes', require('./disputes/disputes-routes'));
router.use('/wallet-onboarding', require('./wallet-onboarding/wallet-onboarding-routes'));
router.use('/testdata', require('./testdata/testdata-routes'));
router.use('/standalone/testlab', require('./testlab/testlab-routes'));
router.use('/standalone/chaos', require('./webhook-chaos/chaos-routes'));
const standaloneRoutes = require('./standalone/standalone-routes');
router.use('/standalone', standaloneRoutes);


module.exports = router;