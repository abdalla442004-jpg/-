// Currency catalog (SPEC §13.1). Mizan tracks Egyptian pounds and Saudi riyals to the last piaster/halala.
// Every exchange rate in the app is expressed as "EGP per 1 unit of the currency" (EGP is the pivot).

export const CURRENCIES = Object.freeze({
  EGP: Object.freeze({ code: 'EGP', symbol: 'ج.م', name: 'جنيه مصري', short: 'جنيه', minorName: 'قرش', decimals: 2 }),
  SAR: Object.freeze({ code: 'SAR', symbol: 'ر.س', name: 'ريال سعودي', short: 'ريال', minorName: 'هللة', decimals: 2 }),
});

export const CURRENCY_CODES = Object.freeze(['EGP', 'SAR']);

/** The currency every rate is quoted against. */
export const FX_PIVOT = 'EGP';

/**
 * Placeholder used ONLY until the user saves a rate of their own (results are then marked estimated).
 * National Bank of Egypt on 7 Dec 2026: about 14.28 buy / 14.38 sell EGP per riyal.
 */
export const INDICATIVE_FX = Object.freeze({ SAR: 14.33, asOf: '2026-12-07' });

/** A saved rate older than this many days is flagged as stale for a currency in use. */
export const FX_STALE_DAYS = 14;

/** Most rate entries kept in settings.fxRates (the latest entry of each currency is never pruned). */
export const FX_MAX_ENTRIES = 500;

export function isCurrencyCode(code) {
  return typeof code === 'string' && CURRENCY_CODES.includes(code);
}

/** Catalog entry of a currency, or null for an unknown code. */
export function currencyInfo(code) {
  return isCurrencyCode(code) ? CURRENCIES[code] : null;
}
