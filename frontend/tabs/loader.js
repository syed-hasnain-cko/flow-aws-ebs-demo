// =============================================
// Tab HTML Loader
// Synchronously injects tab HTML into the DOM
// so all elements exist before module scripts run.
// =============================================

(function () {
    function loadSync(url) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, false); // false = synchronous
        xhr.send(null);
        return xhr.status === 200 ? xhr.responseText : '';
    }

    // 1. Inject the main shell (header, tab buttons, sidebar, modal, loader overlay)
    document.getElementById('app').innerHTML = loadSync('tabs/main.html?v=20261231d');

    document.body.classList.add('app-docked');   // docked API log + side nav layout (index.html only)

    // 2. Inject each tab's content into its shell div
    document.getElementById('flow-tab').innerHTML = loadSync('tabs/flow.html?v=20261103e');
    document.getElementById('google-tab').innerHTML = loadSync('tabs/wallets.html');
    document.getElementById('setup-tab').innerHTML = loadSync('tabs/payment-setup.html');
    document.getElementById('payouts-tab').innerHTML = loadSync('tabs/payouts.html');
    document.getElementById('disputes-tab').innerHTML = loadSync('tabs/disputes.html');
    document.getElementById('auth-types-tab').innerHTML = loadSync('tabs/auth-types.html?v=20261104g');
    document.getElementById('links-tab').innerHTML = loadSync('tabs/links.html?v=20261106b');
    document.getElementById('payments-tab').innerHTML = loadSync('tabs/payments.html?v=20261103c');
    document.getElementById('smart-dunning-tab').innerHTML = loadSync('tabs/smart-dunning.html?v=20261106h');
    document.getElementById('nh3ds-tab').innerHTML = loadSync('tabs/nh3ds.html?v=20261109a');
    document.getElementById('passkeys-tab').innerHTML = loadSync('tabs/passkeys.html?v=20261230d');
    document.getElementById('encryption-tab').innerHTML = loadSync('tabs/encryption.html?v=20261231d');
    document.getElementById('dual-pan-tab').innerHTML = loadSync('tabs/dual-pan.html?v=20261231a');
    document.getElementById('wallet-onboarding-tab').innerHTML = loadSync('tabs/wallet-onboarding.html?v=20261106k');
    document.getElementById('standalone-tab').innerHTML = loadSync('tabs/standalone.html?v=20261225b');
    document.getElementById('forward-tab').innerHTML = loadSync('tabs/forward.html?v=20261112a');
    document.getElementById('competitors-tab').innerHTML = loadSync('tabs/competitors/index.html');
    document.getElementById('webhooks-tab').innerHTML = loadSync('tabs/webhooks.html?v=20261230b');
    document.getElementById('testdata-tab').innerHTML = loadSync('tabs/testdata.html?v=20261112d');
    document.getElementById('testlab-tab').innerHTML = loadSync('tabs/test-lab.html?v=20261230a');
    document.getElementById('settings-tab').innerHTML = loadSync('tabs/settings.html?v=20261106c');

    // 3. Inject each partner's content into its panel div (index.html above must load first)
    document.getElementById('partner-panel-stripe').innerHTML = loadSync('tabs/competitors/stripe.html');
    document.getElementById('partner-panel-adyen').innerHTML = loadSync('tabs/competitors/adyen.html');
})();
