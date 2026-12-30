// =============================================
// Test Lab — card catalog, transcribed from checkout.com/docs/developer-resources/testing/test-cards (read 2026-12-30).
// `code` is what the DOCS say you get. Never "correct" it to what the sandbox does: a difference is what an IE flags.
// 3DS cards come from SUITE_3DS_GROUPS and AFT / payout cards from data.js.
// =============================================
(function () {
    const CODES = {
        '10000': 'Approved', '20001': 'Refer to card issuer', '20003': 'Invalid merchant', '20005': 'Do not honour', '20012': 'Invalid transaction',
        '20014': 'Invalid card number', '20020': 'Invalid response', '20030': 'Format error', '20051': 'Insufficient funds', '20054': 'Expired card',
        '20057': 'Not permitted to cardholder', '20059': 'Suspected fraud', '20061': 'Activity amount limit exceeded', '20062': 'Restricted card',
        '20063': 'Security violation', '20068': 'Timeout / response too late', '20072': 'Account not yet activated', '20078': 'Blocked, first use',
        '20082': 'No security model', '20109': 'Already reversed, or capture too large', '20150': 'Card not 3D-Secure enabled',
        '20154': '3DS authentication required', '20182': 'Policy', '20183': 'Security', '2005C': 'Blocked by issuer', '2009G': 'Blocked by cardholder',
        '200N7': 'CVV2 failure', '200R1': 'Stop payment', '200R3': 'Revocation of all authorizations', '30015': 'No such issuer',
        '30041': 'Lost card, pick up', '30043': 'Stolen card, pick up', '30046': 'Closed account',
    };
    const V = 'Visa', M = 'Mastercard', A = 'Amex';
    // [code, scheme, number, country, extra]
    const DECLINES = [
        ['2005C', V, '4276038578596818', 'US'], ['2009G', V, '4152812521833588', 'US'], ['200N7', V, '4734868958733862', 'US'], ['200R3', V, '4567361325981788', 'GB'],
        ['200R1', V, '4485899805156040', 'US'], ['20001', V, '4111111111111129', 'US'], ['20005', V, '4539467987109256', 'ES'], ['20005', V, '4024007181869214', 'US'],
        ['20012', V, '4024007103573027', 'US'], ['20012', V, '4158596042924182', 'GB'], ['20014', V, '4485381577182090', 'US'], ['20020', V, '4916301720257093', 'US'],
        ['20020', V, '4000148147058142', '', { type: 'Prepaid' }], ['20051', V, '4544249167673670', 'GB'], ['20051', V, '4242424242424242', 'GB', { amount: 101, note: 'only at amount 101' }],
        ['20057', V, '4659465888705671', 'GB', { aft: true, note: 'AFT only' }], ['20057', V, '4151512736305999', 'GB', { note: 'non-AFT' }],
        ['20059', V, '4897453568485113', 'US'], ['20059', V, '4000144348235050', '', { type: 'Prepaid' }], ['20061', V, '4556294593757189', 'UY'],
        ['20062', V, '4818924250131070', 'GB'], ['20063', V, '4556253752712245', 'US'], ['20068', V, '4095254802642505', 'US', { type: 'Debit' }],
        ['20078', V, '4532819413487978', 'US'], ['20082', V, '4732789363145785', 'PR'], ['20082', V, '4000140542610783', '', { type: 'Prepaid' }],
        ['20109', V, '4000140543766022', ''], ['20154', V, '4500622868341387', 'CA'], ['20154', V, '4539257838438511', 'IE'], ['20154', V, '4941208378238219', 'GB'],
        ['30015', V, '4024007162185267', 'US'], ['30015', V, '4655710037275959', 'GB'], ['30041', V, '4941202060999329', 'GB'], ['30041', V, '4658620059821613', 'GB'],
        ['30043', V, '4539253655711767', 'IE'], ['30043', V, '4745820750643143', 'GB'],
        ['20003', M, '5510696303117979', ''], ['20005', M, '5585076576791786', 'HU'], ['20012', M, '5148447461737269', 'US'], ['20030', M, '5510696303117987', ''],
        ['20051', M, '5437821135399682', 'TW'], ['20057', M, '5355224542121849', 'GB', { aft: true, note: 'AFT only' }], ['20057', M, '5355222710253469', 'GB', { note: 'non-AFT' }],
        ['20061', M, '5420951756276171', 'TN'], ['20062', M, '5279988405398834', 'JP'], ['20068', M, '5265162270587964', 'US'], ['20072', M, '5525192142230028', ''],
        ['20182', M, '5347965091482021', 'BR'], ['20183', M, '5357219827207436', 'BG'], ['30041', M, '5363450180402239', 'PH'], ['30043', M, '5355222710255852', 'GB'],
        ['30046', M, '5525192142230002', ''], ['30046', M, '5355222710255878', 'GB'],
        ['20005', A, '341829238058580', 'US'], ['20005', 'Discover', '6011111111111118', 'US'], ['20005', 'Discover', '6011201559638046790', 'US'],
        ['20005', 'Diners', '36160912071610', 'KR'], ['20005', 'JCB', '3528257085901927', 'JP'],
    ];
    const APPROVALS = [
        [V, '4000020000000000', 'US'], [V, '4242424242424242', 'GB'], [V, '4273149019799094', 'TR', { amount: 0, note: 'card verification only' }], [V, '4659105569051157', 'GB', { type: 'Debit' }],
        [M, '5436031030606378', 'MU'], [M, '5305484748800098', 'DE', { type: 'Debit' }], [A, '345678901234564', 'ES'], ['Cartes Bancaires', '4010061700000021', 'FR', { type: 'Debit' }],
        ['Discover', '6011111111111117', 'US'], ['Discover', '6445979375892355607', 'US'], ['Diners', '36160940933914', 'KR'],
        ['JCB', '3530111333300000', 'JP'], ['JCB', '3582069482684995', 'JP'], ['JCB', '3566027046765007', 'JP'],
    ];
    // Scenario cards. `flow` picks the steps the runner performs.
    const SPECIAL = [
        ...[['5333170000000008', 'IT'], ['5318773000000008', 'US']].flatMap(([n, c]) => [
            { group: 'Amount based', code: '10000', scheme: M, number: n, country: c, amount: 10000, note: 'amount 100.00 or less' },
            { group: 'Amount based', code: '20051', scheme: M, number: n, country: c, amount: 10001, note: 'amount over 100.00' }]),
        ...[['20012', V, '4644968546281686'], ['20012', M, '5355228287185489'], ['20051', V, '4546381219393284'], ['20051', M, '5355229757805879'], ['20051', V, '4325350188287824'],
            ['20061', V, '4543611423334994'], ['20061', M, '5355222589678168'], ['20061', V, '4394666298116207'], ['20062', V, '4857662623668665'], ['20062', M, '5355225201525238'],
            ['20062', V, '4021277034700287'], ['20063', V, '4407108123937239'], ['20063', M, '5355226042898974']]
            .map(([code, scheme, number]) => ({ group: 'Verify OK, then declined', flow: 'verify', code, scheme, number, country: 'GB' })),
        ...[[V, '4532446037926437', 'Debit'], [V, '4724117215951699', 'Debit'], [V, '4000141680788456', 'Prepaid'], [M, '5287286878576972', 'Debit']]
            .map(([scheme, number, type]) => ({ group: 'Expired card → update → approved', flow: 'expired', code: '20054', scheme, number, type, country: '' })),
        ...[['incremental_authorization_unsupported', V, '4659959652550685', 'NO'], ['incremental_authorization_restricted_for_mcc', V, '4446900535698356', 'US'],
            ['20005', V, '4140253846048187', 'KR'], ['20068', V, '4556447238607884', 'GR'], ['20005', M, '5436031030606386', '']]
            .map(([code, scheme, number, country]) => ({ group: 'Incremental authorization', flow: 'incremental', code, scheme, number, country })),
    ];
    window.TestLabCards = {
        CODES,
        declines: DECLINES.map(([code, scheme, number, country, x]) => ({ code, scheme, number, country, ...x })),
        approvals: APPROVALS.map(([scheme, number, country, x]) => ({ code: '10000', scheme, number, country, ...x })),
        special: SPECIAL,
    };
})();
