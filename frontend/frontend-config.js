    window.APP_CONFIG = {
        apiBaseUrl: "https://zzrte604h4.execute-api.us-east-1.amazonaws.com/staging",
        processingChannelId: "pc_oxr4t4p3nseejeqdjqk3pdlpm4",
        currencyAccountId: 'ca_uxucfm66xu4u3badjoip5felty',
        publicKey: "pk_sbox_7za2ppcb4pw7zzdkfzutahfjl4t",
        googleMerchantId: "12345678901234567890",
        appleMerchantId: "merchant.sandbox.syed",
        // Field-level encryption (Field Encryption tab). Checkout.com issues both values; the PUBLIC key is safe to publish.
        // Paste the PEM between the backticks. Replace both together when you rotate the key. See docs/field-encryption.md.
        fieldEncryption: {
            keyId: "",
            publicKey: ``,
        },
        paypal: {
            clientId:       "AUNzVDLPNHEcj9DmnLUW5QpAMtqNVQBIQhjNf55qoNISArDCDZT6i43Cv9nFmoGPoHfMN9Xa-7y_u8P2",        // e.g. "AUNzVDLPNH..."
            merchantId:     "AFEU9UC6LY4FS",        // e.g. "AFEU9UC6LY4FS"
            disableFunding: "credit,card,sepa",
            partnerAttributionId: "CheckoutLtd_PSP"
        }
    };