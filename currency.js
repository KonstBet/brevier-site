/*
 * Approximate local-currency display for the static website.
 *
 * Stripe Adaptive Pricing computes the real local amount at Checkout. This
 * script localizes prices marked with data-eur="<eur amount>" using cached
 * EUR exchange rates from the billing Worker. If rates are unavailable the
 * page keeps showing exact EUR prices.
 */
(function () {
  'use strict';

  const DEFAULT_API_ORIGIN = 'https://brevier-api.brevier-payments.workers.dev';
  const DISPLAY_KEY = 'brevier:displayCurrency';
  const CACHE_KEY = 'brevier:fxRates';
  const MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const CURRENCY_PATTERN = /^[A-Z]{3}$/;

  const COUNTRY_CURRENCY = {
    AG: 'XCD', AW: 'AWG', BS: 'BSD', BB: 'BBD', BZ: 'BZD', BM: 'BMD', CA: 'CAD',
    CR: 'CRC', DM: 'XCD', DO: 'DOP', GD: 'XCD', GT: 'GTQ', HT: 'HTG', HN: 'HNL',
    JM: 'JMD', MX: 'MXN', NI: 'NIO', PA: 'USD', KN: 'XCD', LC: 'XCD', VC: 'XCD',
    TT: 'TTD', US: 'USD',
    AR: 'ARS', BO: 'BOB', BR: 'BRL', CL: 'CLP', CO: 'COP', EC: 'USD', FK: 'FKP',
    GY: 'GYD', PY: 'PYG', PE: 'PEN', SR: 'SRD', UY: 'UYU', VE: 'VES',
    AL: 'ALL', AD: 'EUR', AT: 'EUR', BY: 'BYN', BE: 'EUR', BA: 'BAM', BG: 'BGN',
    HR: 'EUR', CY: 'EUR', CZ: 'CZK', DK: 'DKK', EE: 'EUR', FI: 'EUR', FR: 'EUR',
    DE: 'EUR', GI: 'GBP', GR: 'EUR', HU: 'HUF', IS: 'ISK', IE: 'EUR', IT: 'EUR',
    LV: 'EUR', LI: 'CHF', LT: 'EUR', LU: 'EUR', MT: 'EUR', MC: 'EUR', MD: 'MDL',
    ME: 'EUR', NL: 'EUR', MK: 'MKD', NO: 'NOK', PL: 'PLN', PT: 'EUR', RO: 'RON',
    RU: 'RUB', SM: 'EUR', RS: 'RSD', SK: 'EUR', SI: 'EUR', ES: 'EUR', SE: 'SEK',
    CH: 'CHF', UA: 'UAH', GB: 'GBP', VA: 'EUR',
    AF: 'AFN', AM: 'AMD', AZ: 'AZN', BH: 'BHD', BD: 'BDT', BN: 'BND', KH: 'KHR',
    CN: 'CNY', GE: 'GEL', HK: 'HKD', IN: 'INR', ID: 'IDR', IL: 'ILS', JP: 'JPY',
    JO: 'JOD', KZ: 'KZT', KW: 'KWD', KG: 'KGS', LA: 'LAK', LB: 'LBP', MO: 'MOP',
    MY: 'MYR', MV: 'MVR', MN: 'MNT', MM: 'MMK', NP: 'NPR', OM: 'OMR', PK: 'PKR',
    PH: 'PHP', QA: 'QAR', SA: 'SAR', SG: 'SGD', KR: 'KRW', LK: 'LKR', TW: 'TWD',
    TJ: 'TJS', TH: 'THB', TR: 'TRY', AE: 'AED', UZ: 'UZS', VN: 'VND', YE: 'YER',
    AU: 'AUD', FJ: 'FJD', PF: 'XPF', NC: 'XPF', NZ: 'NZD', PG: 'PGK', WS: 'WST',
    WF: 'XPF',
    AO: 'AOA', DZ: 'DZD', BJ: 'XOF', BW: 'BWP', BF: 'XOF', BI: 'BIF', CM: 'XAF',
    CV: 'CVE', CF: 'XAF', TD: 'XAF', CI: 'XOF', DJ: 'DJF', EG: 'EGP', GQ: 'XAF',
    GA: 'XAF', GM: 'GMD', GH: 'GHS', GN: 'GNF', GW: 'XOF', KE: 'KES', LR: 'LRD',
    MG: 'MGA', ML: 'XOF', MU: 'MUR', MA: 'MAD', MZ: 'MZN', NA: 'NAD', NE: 'XOF',
    NG: 'NGN', CG: 'XAF', RW: 'RWF', SH: 'SHP', ST: 'STN', SN: 'XOF', ZA: 'ZAR',
    TZ: 'TZS', TG: 'XOF', TN: 'TND', UG: 'UGX', ZM: 'ZMW', ZW: 'USD',
  };

  const listeners = new Set();
  let display = { currency: 'EUR', rate: 1, approximate: false };

  function apiOrigin() {
    const configured = window.BREVIER_BILLING && window.BREVIER_BILLING.apiOrigin;
    return String(configured || DEFAULT_API_ORIGIN).replace(/\/+$/, '');
  }

  function normalizeCurrency(value) {
    if (typeof value !== 'string') return null;
    const code = value.trim().toUpperCase();
    return CURRENCY_PATTERN.test(code) ? code : null;
  }

  function currencyForLocale(tag) {
    if (typeof tag !== 'string' || tag.trim() === '') return null;
    try {
      const locale = new Intl.Locale(tag);
      const region = locale.region || locale.maximize().region;
      if (!region || !/^[A-Z]{2}$/i.test(region)) return null;
      return COUNTRY_CURRENCY[region.toUpperCase()] || null;
    } catch {
      return null;
    }
  }

  function readOverride() {
    try {
      const fromQuery = normalizeCurrency(
        new URLSearchParams(window.location.search).get('currency')
      );
      if (fromQuery) return fromQuery;
    } catch {
      // Ignore malformed locations.
    }
    try {
      return normalizeCurrency(window.localStorage.getItem(DISPLAY_KEY));
    } catch {
      return null;
    }
  }

  function detectCurrency() {
    const override = readOverride();
    if (override) return override;
    const languages =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : [];
    for (const tag of languages) {
      const currency = currencyForLocale(tag);
      if (currency) return currency;
    }
    return 'EUR';
  }

  function parseRates(value) {
    if (!value || typeof value !== 'object') return null;
    if (value.base !== undefined && value.base !== 'EUR') return null;
    if (!value.rates || typeof value.rates !== 'object') return null;
    const rates = { EUR: 1 };
    for (const [code, amount] of Object.entries(value.rates)) {
      if (CURRENCY_PATTERN.test(code) && typeof amount === 'number' && Number.isFinite(amount) && amount > 0) {
        rates[code] = amount;
      }
    }
    const fetchedAt =
      typeof value.fetchedAt === 'number' && Number.isFinite(value.fetchedAt) ? value.fetchedAt : 0;
    return { rates, fetchedAt };
  }

  function formatEur(amountEur) {
    const digits = Number.isInteger(amountEur) ? 0 : 2;
    return '€' + amountEur.toFixed(digits);
  }

  function formatAmount(amountEur, forDisplay) {
    const current = forDisplay || display;
    if (!Number.isFinite(amountEur)) return '';
    if (
      !current.approximate ||
      current.currency === 'EUR' ||
      !Number.isFinite(current.rate) ||
      current.rate <= 0
    ) {
      return formatEur(amountEur);
    }
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: current.currency,
        currencyDisplay: 'narrowSymbol',
      }).format(amountEur * current.rate);
    } catch {
      return formatEur(amountEur);
    }
  }

  function updateDom() {
    for (const el of document.querySelectorAll('[data-eur]')) {
      const amount = Number(el.getAttribute('data-eur'));
      if (!Number.isFinite(amount)) continue;
      const formatted = formatAmount(amount, display);
      if (el.textContent !== formatted) el.textContent = formatted;
    }
  }

  function setDisplay(next) {
    if (
      next.currency === display.currency &&
      next.rate === display.rate &&
      next.approximate === display.approximate
    ) {
      return;
    }
    display = next;
    updateDom();
    for (const listener of [...listeners]) {
      try {
        listener(display);
      } catch {
        // Keep notifying the other listeners.
      }
    }
  }

  function applyRates(currency, rates) {
    const rate = rates[currency];
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return null;
    const next = { currency, rate, approximate: true };
    setDisplay(next);
    return next;
  }

  function readCache() {
    try {
      const raw = window.localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      return parseRates(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  function writeCache(cache) {
    try {
      window.localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      // Storage can be blocked; this visit still uses the fetched rates.
    }
  }

  async function load() {
    const currency = detectCurrency();
    if (currency === 'EUR') {
      setDisplay({ currency: 'EUR', rate: 1, approximate: false });
      updateDom();
      return display;
    }
    const cached = readCache();
    let applied = cached ? applyRates(currency, cached.rates) : null;
    const fresh = cached !== null && Date.now() - cached.fetchedAt < MAX_AGE_MS;
    if (!fresh) {
      try {
        const response = await fetch(`${apiOrigin()}/v1/rates`, {
          headers: { Accept: 'application/json' },
        });
        if (response.ok) {
          const payload = parseRates(await response.json());
          if (payload) {
            writeCache({ rates: payload.rates, fetchedAt: Date.now() });
            applied = applyRates(currency, payload.rates) || applied;
          }
        }
      } catch {
        // Keep cached rates or fall back to EUR.
      }
    }
    if (!applied) setDisplay({ currency: 'EUR', rate: 1, approximate: false });
    updateDom();
    return display;
  }

  function onChange(listener) {
    listeners.add(listener);
    return function unsubscribe() {
      listeners.delete(listener);
    };
  }

  window.BrevierCurrency = {
    get: () => display,
    format: (amountEur) => formatAmount(amountEur, display),
    formatAmount,
    onChange,
    load,
    detectCurrency,
    currencyForLocale,
  };

  window.BrevierCurrency.ready = load();
})();
