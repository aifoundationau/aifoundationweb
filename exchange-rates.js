/**
 * AI Foundation - AUD to USD Exchange Rate (Services & Pricing)
 * AUD is the default currency: typing an AUD price in the admin panel fills its USD box at today's rate,
 * and international visitors see AUD prices converted to USD. The rate comes from Frankfurter
 * (https://frankfurter.dev, free, no key) through GET /api/exchange-rates/aud-usd, so the browser never calls it directly.
 * The rate is kept for an hour; when Frankfurter can't be reached, the last rate fetched is used instead.
 */

const RATE_URL = 'https://api.frankfurter.dev/v2/rate/AUD/USD';
const CACHE_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 5000;

// A rate outside this range is a bad answer, not a real USD per AUD rate
const MIN_SANE_RATE = 0.2;
const MAX_SANE_RATE = 2.5;

function createExchangeRates({ fetchImpl = (...args) => fetch(...args), now = () => Date.now() } = {}) {
    let cached = null; // { rate, date, fetchedAt }

    // { rate, date } with rate in USD per 1 AUD and date the day Frankfurter's rate is for. Throws when there is no rate at all
    async function audToUsd() {
        if (cached && now() - cached.fetchedAt < CACHE_MS) return { rate: cached.rate, date: cached.date };
        try {
            const res = await fetchImpl(RATE_URL, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (!res.ok) throw new Error(`Frankfurter answered HTTP ${res.status}`);
            const data = await res.json();
            const rate = Number(data && data.rate);
            if (data.base !== 'AUD' || data.quote !== 'USD' || !(rate >= MIN_SANE_RATE && rate <= MAX_SANE_RATE)) {
                throw new Error('Frankfurter sent an unexpected rate');
            }
            cached = { rate, date: String(data.date || ''), fetchedAt: now() };
        } catch (e) {
            if (!cached) throw e;
            console.warn('[Exchange Rate] Using the last rate fetched:', e.message);
        }
        return { rate: cached.rate, date: cached.date };
    }

    // Compatibility helper derived from audToUsd()
    async function usdToAud() {
        const { rate, date } = await audToUsd();
        return { rate: Math.round((1 / rate) * 10000) / 10000, date };
    }

    return { audToUsd, usdToAud };
}

module.exports = { createExchangeRates, RATE_URL };
