// Services 2 prices: the shared rules (public/service-pricing.js) and the price store (service-prices.js).
// Usage: npm test. The store is given a fake Firestore and a temporary file, so nothing real is read or written.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pricing = require('../public/service-pricing');
const { createServicePriceStore, COLLECTION, DOCUMENT_ID } = require('../service-prices');

const BLANK_PRICES = {
    '30-day-roadmap': { price: { usd: null, aud: null } },
    'regulatory-roadmap': { price: { usd: null, aud: null } },
    'stack-selection': { price: { usd: null, aud: null } },
    'ai-agent-hosting': { setup: { usd: null, aud: null } },
    tokens: { perToken: { usd: null, aud: null } }
};

test('the four services, each with one one-off price (AI Agent Hosting: setup only, no monthly subscription)', () => {
    assert.deepEqual(pricing.SERVICES.map(s => s.name), ['30 Day Roadmap', 'Regulatory Roadmap', 'Stack Selection', 'AI Agent Hosting']);
    assert.deepEqual(pricing.SERVICES.map(s => s.parts.map(p => p.key)), [['price'], ['price'], ['price'], ['setup']]);
    assert.ok(pricing.SERVICES.every(s => s.parts.every(p => !p.suffix)), 'no recurring (/ month) prices');
});

test('Services & Pricing has a card per service, then token pricing (a price per token, bought 10 at a time)', () => {
    assert.deepEqual(pricing.PRICE_GROUPS.map(s => s.id), [...pricing.SERVICES.map(s => s.id), 'tokens']);
    assert.deepEqual(pricing.TOKENS.parts.map(p => p.key), ['perToken']);
    assert.deepEqual(pricing.TOKEN_LIMITS, { min: 10, max: 1000000000, step: 10, pricedPer: 1 });
    assert.equal(pricing.MIN_CARD_PAYMENT, 0.5);
    assert.equal(pricing.MAX_CARD_PAYMENT, 999999.99);
});

test('parseAmount: blank boxes are null', () => {
    for (const value of [null, undefined, '', '   ', '$', ' $ ']) {
        assert.equal(pricing.parseAmount(value), null, JSON.stringify(value));
    }
});

test('parseAmount: plain, comma-grouped and $-prefixed amounts, in whole dollars', () => {
    const cases = [['1500', 1500], ['1,500', 1500], ['1,000,000', 1000000], [1500, 1500], ['1', 1]];
    for (const [value, expected] of cases) {
        assert.equal(pricing.parseAmount(value), expected, JSON.stringify(value));
    }
});

test('parseAmount: decimals are rounded to the nearest dollar', () => {
    const cases = [['$1,499.95', 1500], ['1499.49', 1499], [' 250.5 ', 251], ['12.345', 12], ['0.5', 1],
        [19.99, 20], [1.234, 1], ['1000000.4', 1000000]];
    for (const [value, expected] of cases) {
        assert.equal(pricing.parseAmount(value), expected, JSON.stringify(value));
    }
});

test('parseAmount: anything that is not a price is NaN', () => {
    const cases = ['0', '0.4', '-5', '1e3', 'abc', '1,50', '1500.', '1 500', 'AUD 100', '1000000.5',
        0, 0.49, -1, NaN, Infinity, true, {}, []];
    for (const value of cases) {
        assert.ok(Number.isNaN(pricing.parseAmount(value)), JSON.stringify(value));
    }
});

// The old AI Agent Hosting monthly price is an unknown key now, so a saved one is dropped
test('cleanPrices: every service and part is filled in; unknown keys are dropped', () => {
    const { prices, errors } = pricing.cleanPrices({
        '30-day-roadmap': { price: { usd: '1,500', aud: 2300 } },
        'ai-agent-hosting': { setup: { usd: 2000 }, monthly: { usd: 300, aud: '450.50' } },
        'stack-selection': { price: { usd: 900, gbp: 700 } },
        'not-a-service': { price: { usd: 1 } }
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(prices, {
        '30-day-roadmap': { price: { usd: 1500, aud: 2300 } },
        'regulatory-roadmap': { price: { usd: null, aud: null } },
        'stack-selection': { price: { usd: 900, aud: null } },
        'ai-agent-hosting': { setup: { usd: 2000, aud: null } },
        tokens: { perToken: { usd: null, aud: null } }
    });
});

test('cleanPrices: token prices are checked like service prices', () => {
    const { prices, errors } = pricing.cleanPrices({ tokens: { perToken: { usd: '1.00', aud: '0' } } });
    assert.deepEqual(prices.tokens, { perToken: { usd: 1, aud: null } });
    assert.deepEqual(errors.map(e => [e.serviceId, e.part, e.currency]), [['tokens', 'perToken', 'aud']]);
    assert.match(errors[0].message, /^Tokens: the AUD price must be a number from 0\.01/);
});

test('cleanPrices: token prices keep their cents while service prices are rounded to whole dollars', () => {
    const { prices, errors } = pricing.cleanPrices({
        tokens: { perToken: { usd: '0.99', aud: 1.4261 } },
        'stack-selection': { price: { usd: '2000.40', aud: 2852.2 } }
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(prices.tokens, { perToken: { usd: 0.99, aud: 1.43 } });
    assert.deepEqual(prices['stack-selection'], { price: { usd: 2000, aud: 2852 } });
    assert.equal(pricing.priceDecimals('tokens'), 2);
    assert.equal(pricing.priceDecimals('stack-selection'), 0);
    assert.equal(pricing.priceDecimals('not-a-group'), 0);
});

test('cleanPrices: each invalid box is reported by service, part and currency', () => {
    const { prices, errors } = pricing.cleanPrices({
        'ai-agent-hosting': { setup: { aud: '-20' } },
        'regulatory-roadmap': { price: { usd: 'free' } }
    });
    assert.deepEqual(errors.map(e => [e.serviceId, e.part, e.currency]), [
        ['regulatory-roadmap', 'price', 'usd'],
        ['ai-agent-hosting', 'setup', 'aud']
    ]);
    assert.match(errors[0].message, /^Regulatory Roadmap: the USD price/);
    assert.match(errors[1].message, /^AI Agent Hosting: the AUD price/);
    assert.equal(prices['ai-agent-hosting'].setup.aud, null);
});

test('cleanPrices: missing or malformed input gives blank prices', () => {
    for (const input of [undefined, null, 'x', [], { '30-day-roadmap': 'x' }, { 'ai-agent-hosting': { setup: 5 } }]) {
        const { prices, errors } = pricing.cleanPrices(input);
        assert.deepEqual(errors, [], JSON.stringify(input));
        assert.deepEqual(prices, BLANK_PRICES, JSON.stringify(input));
    }
});

test('resolvePrice: AUD is default currency (AU & unknown), international visitors get USD (saved or converted from AUD)', () => {
    const both = { usd: 1500, aud: 2300 };
    const usdOnly = { usd: 1500, aud: null };
    const audOnly = { usd: null, aud: 2300 };
    assert.deepEqual(pricing.resolvePrice(both, 'AU'), { currency: 'AUD', amount: 2300 });
    assert.deepEqual(pricing.resolvePrice(both, 'au'), { currency: 'AUD', amount: 2300 });
    assert.deepEqual(pricing.resolvePrice(both, ''), { currency: 'AUD', amount: 2300 });
    assert.deepEqual(pricing.resolvePrice(both, 'US'), { currency: 'USD', amount: 1500 });
    assert.deepEqual(pricing.resolvePrice(both, 'NZ'), { currency: 'USD', amount: 1500 });
    assert.deepEqual(pricing.resolvePrice(audOnly, 'AU'), { currency: 'AUD', amount: 2300 });
    assert.deepEqual(pricing.resolvePrice(audOnly, ''), { currency: 'AUD', amount: 2300 });
    assert.deepEqual(pricing.resolvePrice(audOnly, 'US', { audToUsdRate: 0.68 }), { currency: 'USD', amount: 1564 }, 'converts AUD to USD for non-AU geolocation');
    assert.deepEqual(pricing.resolvePrice(audOnly, 'US'), { currency: 'AUD', amount: 2300 }, 'falls back to AUD when rate unavailable');
    assert.deepEqual(pricing.resolvePrice(usdOnly, 'AU'), { currency: 'USD', amount: 1500 });
    assert.equal(pricing.resolvePrice({ usd: null, aud: null }, 'AU'), null);
    assert.equal(pricing.resolvePrice(undefined, 'AU'), null);
});

test('formatPrice: currency code, thousands separators, cents only when present', () => {
    assert.equal(pricing.formatPrice({ currency: 'USD', amount: 1500 }), 'USD $1,500');
    assert.equal(pricing.formatPrice({ currency: 'AUD', amount: 2499.5 }), 'AUD $2,499.50');
    assert.equal(pricing.formatPrice({ currency: 'AUD', amount: 1000000 }), 'AUD $1,000,000');
    assert.equal(pricing.formatPrice(null), '');
});

test('convertAudToUsd: the USD box amount for international visitors, rounded to the nearest dollar', () => {
    assert.equal(pricing.convertAudToUsd('2300', 0.68, { decimals: 0 }), 1564);
    assert.equal(pricing.convertAudToUsd('1000', 0.6812), 681);
    assert.equal(pricing.convertAudToUsd('1,500', 0.7), 1050);
    assert.equal(pricing.convertAudToUsd('1499.95', 0.6812), 1022, 'the AUD price is rounded first (1500)');
    for (const [aud, rate] of [['', 0.68], ['abc', 0.68], ['-5', 0.68], ['0.4', 0.68], ['100', 0], ['100', NaN], ['100', undefined],
        ['1', 0.3], ['1000000', 1.4]]) {
        assert.equal(pricing.convertAudToUsd(aud, rate), null, `${aud} at ${rate}`);
    }
});

test('convertAudToUsd: token prices are converted to the cent (decimals: 2)', () => {
    const cents = { decimals: 2 };
    assert.equal(pricing.convertAudToUsd('1', 0.6812, cents), 0.68);
    assert.equal(pricing.convertAudToUsd('2.50', 0.6812, cents), 1.70);
    assert.equal(pricing.convertAudToUsd('0.01', 0.3, cents), null, 'less than a cent');
});

test('parseAmount: with decimals: 2 (token prices) amounts keep their cents', () => {
    const cents = { decimals: 2 };
    for (const [value, expected] of [['1.43', 1.43], ['0.01', 0.01], [1.4261, 1.43], ['$2.5', 2.5], ['3', 3]]) {
        assert.equal(pricing.parseAmount(value, cents), expected, JSON.stringify(value));
    }
    for (const value of ['0', '0.004', '-1', 'abc']) assert.ok(Number.isNaN(pricing.parseAmount(value, cents)), value);
});

test('parseTokenQuantity: whole numbers from 10 up, with no practical upper limit', () => {
    for (const [value, expected] of [['10', 10], [10, 10], ['15', 15], [' 300 ', 300], ['1,500', 1500], ['5001', 5001],
        ['1,000,000', 1000000], [1000000000, 1000000000]]) {
        assert.equal(pricing.parseTokenQuantity(value), expected, JSON.stringify(value));
    }
    for (const value of ['9', 9, '0', '', '15.5', 15.5, '1e3', '-10', 'abc', '1,50', 1000000001, null, undefined, {}, true]) {
        assert.ok(Number.isNaN(pricing.parseTokenQuantity(value)), JSON.stringify(value));
    }
});

test('parseTokenQuantity: a lower minimum can be given (spending and grants allow 1)', () => {
    assert.equal(pricing.parseTokenQuantity('1', { min: 1 }), 1);
    assert.equal(pricing.parseTokenQuantity(7, { min: 1 }), 7);
    assert.ok(Number.isNaN(pricing.parseTokenQuantity('0', { min: 1 })));
});

test('parseTokenQuantity: purchases must be a multiple of 10 (tokens are bought 10 at a time)', () => {
    const tens = { multipleOf: pricing.TOKEN_LIMITS.step };
    for (const value of ['10', 20, '1,000', 5000]) assert.equal(pricing.parseTokenQuantity(value, tens), Number(String(value).replace(/,/g, '')));
    for (const value of ['15', 25, '1,005', 9]) assert.ok(Number.isNaN(pricing.parseTokenQuantity(value, tens)), String(value));
});

test('tokenPricePart: a token costs AUD $1 by default until the admin sets an AUD price; USD converted when international', () => {
    assert.deepEqual(pricing.DEFAULT_TOKEN_PRICE, { aud: 1, usd: null });
    assert.deepEqual(pricing.CURRENCIES.map(c => c.key), ['aud', 'usd']);
    for (const prices of [undefined, null, {}, { tokens: {} }, pricing.cleanPrices({}).prices]) {
        assert.deepEqual(pricing.tokenPricePart(prices), { aud: 1, usd: null }, JSON.stringify(prices));
    }
    assert.deepEqual(pricing.tokenPricePart({ tokens: { perToken: { aud: 2, usd: null } } }), { aud: 2, usd: null });
    assert.deepEqual(pricing.tokenPricePart({ tokens: { perToken: { aud: null, usd: 0.7 } } }), { aud: 1, usd: 0.7 });
    assert.deepEqual(pricing.tokenPricePart({ tokens: { perToken: { aud: 1.43, usd: 0.99 } } }), { aud: 1.43, usd: 0.99 }, 'cents kept');
});

test('tokenPrice: AUD default locally and converted to USD for international visitors', () => {
    const saved = { tokens: { perToken: { aud: 1, usd: 0.68 } } };
    assert.deepEqual(pricing.tokenPrice(saved, 'AU'), { currency: 'AUD', amount: 1 });
    assert.deepEqual(pricing.tokenPrice(saved, ''), { currency: 'AUD', amount: 1 });
    assert.deepEqual(pricing.tokenPrice(saved, 'US'), { currency: 'USD', amount: 0.68 });
    assert.deepEqual(pricing.tokenPrice({}, 'AU'), { currency: 'AUD', amount: 1 }, 'no AUD saved: Australians pay default AUD $1');
    assert.deepEqual(pricing.tokenPrice({}, ''), { currency: 'AUD', amount: 1 }, 'unknown country defaults to AUD $1');
    assert.deepEqual(pricing.tokenPrice({}, 'US', { audToUsdRate: 0.68 }), { currency: 'USD', amount: 0.68 }, 'international converts AUD $1 to USD');
});

test('tokenTotal: price per token times the number of tokens, rounded to the cent', () => {
    const aud = { currency: 'AUD', amount: 1.43 };
    assert.deepEqual(pricing.tokenTotal(aud, 10), { currency: 'AUD', amount: 14.3 });
    assert.deepEqual(pricing.tokenTotal(aud, 30), { currency: 'AUD', amount: 42.9 });
    assert.deepEqual(pricing.tokenTotal({ currency: 'USD', amount: 1 }, 10), { currency: 'USD', amount: 10 });
    assert.deepEqual(pricing.tokenTotal({ currency: 'USD', amount: 0.99 }, 5000), { currency: 'USD', amount: 4950 });
    assert.deepEqual(pricing.tokenTotal({ currency: 'USD', amount: 3 }, 100000), { currency: 'USD', amount: 300000 });
    assert.equal(pricing.tokenTotal(null, 100), null);
    assert.equal(pricing.tokenTotal(aud, NaN), null);
});

// ---------- Price store ----------

function fakeFirestore({ available = true } = {}) {
    const docs = new Map();
    return {
        docs,
        async getDocument(collection, id) {
            return available ? docs.get(`${collection}/${id}`) || null : null;
        },
        async writeDocument(collection, id, data) {
            if (!available) return { success: false, error: 'Authentication unavailable' };
            docs.set(`${collection}/${id}`, JSON.parse(JSON.stringify(data)));
            return { success: true };
        }
    };
}

const tempDirs = [];
after(() => tempDirs.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

function tempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-prices-'));
    tempDirs.push(dir);
    return dir;
}

function tempPricesFile() {
    return path.join(tempDir(), 'data', 'service-prices.json');
}

const SAMPLE = pricing.cleanPrices({
    '30-day-roadmap': { price: { usd: 1500, aud: 2300 } },
    'ai-agent-hosting': { setup: { usd: 2000, aud: 2953 } }
}).prices;

test('store: nothing saved yet gives blank prices', async () => {
    const store = createServicePriceStore({ firebase: fakeFirestore(), filePath: tempPricesFile() });
    assert.deepEqual(await store.read(), { prices: BLANK_PRICES, updatedAt: null });
});

test('store: saves to Firestore with the partition key, and a local copy without the admin email', async () => {
    const firebase = fakeFirestore();
    const filePath = tempPricesFile();
    const store = createServicePriceStore({ firebase, filePath });

    const result = await store.save(SAMPLE, 'support@aifoundation.net.au');
    assert.equal(result.firestore, true);
    assert.equal(result.file, true);

    const doc = firebase.docs.get(`${COLLECTION}/${DOCUMENT_ID}`);
    assert.equal(`${COLLECTION}/${DOCUMENT_ID}`, 'system_settings/aifoundation_service_prices');
    assert.deepEqual(
        { tag: doc.tag, businessId: doc.businessId, businessName: doc.businessName, source: doc.source },
        { tag: 'aifoundation', businessId: '#aifoundation', businessName: 'AI Foundation', source: 'aifoundation' }
    );
    assert.deepEqual(doc.prices, SAMPLE);
    assert.equal(doc.updatedBy, 'support@aifoundation.net.au');
    assert.equal(doc.updatedAt, result.updatedAt);

    const copy = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.deepEqual(copy, { prices: SAMPLE, updatedAt: result.updatedAt });

    assert.deepEqual(await store.read(), { prices: SAMPLE, updatedAt: result.updatedAt });
});

test('store: Firestore wins over an older local copy', async () => {
    const firebase = fakeFirestore();
    const filePath = tempPricesFile();
    const store = createServicePriceStore({ firebase, filePath });
    await store.save(SAMPLE, 'support@aifoundation.net.au');
    fs.writeFileSync(filePath, JSON.stringify({ prices: BLANK_PRICES, updatedAt: '2020-01-01T00:00:00.000Z' }));
    assert.deepEqual((await store.read()).prices, SAMPLE);
});

test('store: uses the local copy when Firestore is unavailable', async () => {
    const store = createServicePriceStore({ firebase: fakeFirestore({ available: false }), filePath: tempPricesFile() });
    const result = await store.save(SAMPLE, 'support@aifoundation.net.au');
    assert.equal(result.firestore, false);
    assert.equal(result.file, true);
    assert.deepEqual((await store.read()).prices, SAMPLE);
});

test('store: reports when neither Firestore nor the local copy could be saved', async () => {
    // A path inside a regular file can't be created, like Vercel's read-only file system
    const blocker = path.join(tempDir(), 'not-a-folder');
    fs.writeFileSync(blocker, '');
    const store = createServicePriceStore({ firebase: fakeFirestore({ available: false }), filePath: path.join(blocker, 'service-prices.json') });
    const result = await store.save(SAMPLE, 'support@aifoundation.net.au');
    assert.equal(result.firestore, false);
    assert.equal(result.file, false);
});

test('store: bad values saved earlier are read back as blank', async () => {
    const firebase = fakeFirestore();
    firebase.docs.set(`${COLLECTION}/${DOCUMENT_ID}`, {
        prices: { '30-day-roadmap': { price: { usd: -5, aud: 'abc' } }, 'stack-selection': { price: { usd: '1,500' } } },
        updatedAt: '2026-10-23T00:00:00.000Z'
    });
    const store = createServicePriceStore({ firebase, filePath: tempPricesFile() });
    const { prices } = await store.read();
    assert.deepEqual(prices['30-day-roadmap'].price, { usd: null, aud: null });
    assert.deepEqual(prices['stack-selection'].price, { usd: 1500, aud: null });
});
