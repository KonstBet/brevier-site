/*
 * Brevier website behaviour.
 *
 * Chrome Web Store links: every install CTA carries data-store-link and the
 * Pro buttons carry data-store-pro, resolved to STORE_URL when it is set.
 * When the current Brevier extension is installed, a Pro button opens a small
 * monthly/yearly picker for the selected currency and sends that exact plan to
 * the extension's hidden bridge page, which starts ExtPay's Stripe checkout.
 * Older bridges open the extension Studio tab instead; without the extension
 * the button opens the Chrome Web Store listing.
 * The store-only banners ([data-store-only]) show and the preview banners
 * ([data-preview-only]) hide while STORE_URL is set.
 *
 * If STORE_URL is ever cleared, those buttons fall back to the developer
 * preview install page and the preview banners return.
 */
(() => {
  const STORE_URL =
    'https://chromewebstore.google.com/detail/brevier-%E2%80%94-private-live-ca/jfljjchlfbijcnbkagkiolngfebljapa';

  const PREVIEW_URL = 'install-dev.html';
  // Keep in sync with src/shared/bridge-protocol.ts.
  const DEFAULT_EXTENSION_ID = 'jfljjchlfbijcnbkagkiolngfebljapa';
  const BRIDGE_READY = 'brevier:bridge-ready';
  const BRIDGE_OPEN_STUDIO = 'brevier:bridge-open-studio';
  const BRIDGE_OPEN_PRO = 'brevier:bridge-open-pro';
  const BRIDGE_PRO_OPENED = 'brevier:bridge-pro-opened';
  const BRIDGE_ERROR = 'brevier:bridge-error';

  // Keep in sync with src/shared/pricing.ts. Major-unit prices only; the
  // extension reads the same amounts from its own price book.
  const PRICES = {
    eur: { monthly: 4.99, yearly: 44.99, lifetime: 99.99 },
    usd: { monthly: 5.69, yearly: 51.29, lifetime: 113.99 },
    gbp: { monthly: 4.39, yearly: 39.49, lifetime: 87.79 },
    cad: { monthly: 8.19, yearly: 73.39, lifetime: 163.19 },
    aud: { monthly: 8.69, yearly: 77.89, lifetime: 173.19 },
    cny: { monthly: 37.99, yearly: 342.19, lifetime: 760.59 },
    jpy: { monthly: 920, yearly: 8270, lifetime: 18385 },
    inr: { monthly: 530, yearly: 4760, lifetime: 10580 },
    krw: { monthly: 7525, yearly: 67805 },
    brl: { monthly: 32.49, yearly: 292.89, lifetime: 650.99 },
  };

  // Keep in sync with CURRENCY_SYMBOLS in src/shared/pricing.ts.
  const CURRENCY_SYMBOLS = {
    eur: '€',
    usd: '$',
    gbp: '£',
    cad: 'C$',
    aud: 'A$',
    cny: 'CN¥',
    jpy: '¥',
    inr: '₹',
    krw: '₩',
    brl: 'R$',
  };

  const EUROZONE = new Set([
    'AD', 'AT', 'AX', 'BE', 'BG', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR',
    'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MC', 'ME', 'MT', 'NL', 'PT', 'SI',
    'SK', 'SM', 'VA', 'XK',
  ]);

  const REGION_CURRENCY = {
    US: 'usd',
    PR: 'usd',
    GU: 'usd',
    VI: 'usd',
    AS: 'usd',
    MP: 'usd',
    UM: 'usd',
    GB: 'gbp',
    GG: 'gbp',
    JE: 'gbp',
    IM: 'gbp',
    GI: 'gbp',
    SH: 'gbp',
    FK: 'gbp',
    CA: 'cad',
    AU: 'aud',
    CN: 'cny',
    JP: 'jpy',
    IN: 'inr',
    KR: 'krw',
    BR: 'brl',
  };

  // Keep in sync with src/shared/pricing.ts. The euro is the familiar second
  // currency in the rest of Europe, Greenland and French overseas territories.
  const EURO_FAMILIAR = new Set([
    'AL', 'BA', 'BY', 'CH', 'CZ', 'DK', 'FO', 'GL', 'HU', 'IS', 'LI', 'MD',
    'MK', 'NO', 'PL', 'RO', 'RS', 'RU', 'SE', 'SJ', 'TR', 'UA',
    'BL', 'GF', 'GP', 'MF', 'MQ', 'NC', 'PF', 'PM', 'RE', 'WF', 'YT',
  ]);

  // New Zealand and the Pacific islands where AUD is the familiar currency.
  const OCEANIA_AUD = new Set([
    'NZ', 'FJ', 'PG', 'SB', 'VU', 'WS', 'TO', 'KI', 'TV', 'NR', 'CK', 'NU',
    'TK', 'CX', 'CC', 'NF', 'PN',
  ]);

  // Keep in sync with src/shared/pricing.ts. The time zone is the best
  // offline location hint, so it wins over the UI language. Specific zones
  // come before the broad fallbacks.
  const TIME_ZONE_CURRENCY = [
    // British Isles and crown dependencies.
    ['Europe/London', 'gbp'],
    ['Europe/Guernsey', 'gbp'],
    ['Europe/Jersey', 'gbp'],
    ['Europe/Isle_of_Man', 'gbp'],
    ['Europe/Gibraltar', 'gbp'],
    // Euro-area islands and enclaves.
    ['Atlantic/Azores', 'eur'],
    ['Atlantic/Canary', 'eur'],
    ['Atlantic/Madeira', 'eur'],
    ['Africa/Ceuta', 'eur'],
    ['Asia/Nicosia', 'eur'],
    ['Asia/Famagusta', 'eur'],
    ['Asia/Istanbul', 'eur'],
    // Euro-familiar places before the broad regional fallbacks.
    ['Europe/', 'eur'],
    ['Atlantic/Reykjavik', 'eur'],
    ['Atlantic/Faroe', 'eur'],
    ['Arctic/Longyearbyen', 'eur'],
    ['America/Nuuk', 'eur'],
    ['America/Godthab', 'eur'],
    ['America/Thule', 'eur'],
    ['America/Cayenne', 'eur'],
    ['America/Guadeloupe', 'eur'],
    ['America/Martinique', 'eur'],
    ['America/St_Barthelemy', 'eur'],
    ['America/Marigot', 'eur'],
    ['America/Miquelon', 'eur'],
    ['Indian/Reunion', 'eur'],
    ['Indian/Mayotte', 'eur'],
    ['Pacific/Tahiti', 'eur'],
    ['Pacific/Noumea', 'eur'],
    ['Pacific/Wallis', 'eur'],
    // Australia and New Zealand.
    ['Australia/', 'aud'],
    ['Pacific/Auckland', 'aud'],
    ['Pacific/Chatham', 'aud'],
    ['Pacific/Fiji', 'aud'],
    ['Pacific/Norfolk', 'aud'],
    // Supported Asian currencies.
    ['Asia/Tokyo', 'jpy'],
    ['Asia/Seoul', 'krw'],
    ['Asia/Shanghai', 'cny'],
    ['Asia/Chongqing', 'cny'],
    ['Asia/Urumqi', 'cny'],
    ['Asia/Harbin', 'cny'],
    ['Asia/Kolkata', 'inr'],
    ['Asia/Calcutta', 'inr'],
    // Brazil before the general Americas fallback.
    ['America/Sao_Paulo', 'brl'],
    ['America/Bahia', 'brl'],
    ['America/Fortaleza', 'brl'],
    ['America/Recife', 'brl'],
    ['America/Manaus', 'brl'],
    ['America/Belem', 'brl'],
    ['America/Cuiaba', 'brl'],
    ['America/Campo_Grande', 'brl'],
    ['America/Porto_Velho', 'brl'],
    ['America/Rio_Branco', 'brl'],
    ['America/Noronha', 'brl'],
    ['America/Araguaina', 'brl'],
    ['America/Maceio', 'brl'],
    ['America/Santarem', 'brl'],
    ['America/Boa_Vista', 'brl'],
    // Canada before the general Americas fallback.
    ['America/Toronto', 'cad'],
    ['America/Vancouver', 'cad'],
    ['America/Edmonton', 'cad'],
    ['America/Winnipeg', 'cad'],
    ['America/Halifax', 'cad'],
    ['America/St_Johns', 'cad'],
    ['America/Regina', 'cad'],
    ['America/Whitehorse', 'cad'],
    ['America/Yellowknife', 'cad'],
    ['America/Iqaluit', 'cad'],
    ['America/Moncton', 'cad'],
    ['America/Glace_Bay', 'cad'],
    ['America/Goose_Bay', 'cad'],
    ['America/Thunder_Bay', 'cad'],
    ['America/Nipigon', 'cad'],
    ['America/Rainy_River', 'cad'],
    ['America/Atikokan', 'cad'],
    ['America/Creston', 'cad'],
    ['America/Dawson', 'cad'],
    ['America/Dawson_Creek', 'cad'],
    ['America/Fort_Nelson', 'cad'],
    ['America/Inuvik', 'cad'],
    ['America/Rankin_Inlet', 'cad'],
    ['America/Resolute', 'cad'],
    ['America/Cambridge_Bay', 'cad'],
    ['America/Swift_Current', 'cad'],
    ['America/Blanc-Sablon', 'cad'],
    // US Pacific zones are not under America/.
    ['Pacific/Honolulu', 'usd'],
    ['Pacific/Guam', 'usd'],
    ['Pacific/Saipan', 'usd'],
    ['Pacific/Pago_Pago', 'usd'],
    ['Pacific/Midway', 'usd'],
    ['Pacific/Wake', 'usd'],
    ['Pacific/Johnston', 'usd'],
    // Broad fallbacks last: the zone is the offline location hint, so a
    // country whose currency we do not sell gets its familiar currency.
    ['America/', 'usd'],
    ['Asia/', 'usd'],
    ['Africa/', 'usd'],
  ];

  function currencyForTimeZone(timeZone) {
    if (!timeZone) return null;
    for (const [zone, currency] of TIME_ZONE_CURRENCY) {
      if (timeZone === zone || timeZone.startsWith(zone)) return currency;
    }
    return null;
  }

  function regionForLocale(locale, maximize) {
    try {
      const parsed = new Intl.Locale(locale);
      if (parsed.region) return parsed.region;
      return maximize ? parsed.maximize().region || '' : '';
    } catch {
      return '';
    }
  }

  function currencyForRegion(region) {
    if (!region) return 'eur';
    if (EUROZONE.has(region) || EURO_FAMILIAR.has(region)) return 'eur';
    if (REGION_CURRENCY[region]) return REGION_CURRENCY[region];
    if (OCEANIA_AUD.has(region)) return 'aud';
    return 'usd';
  }

  function detectCurrency() {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const fromZone = currencyForTimeZone(zone);
    if (fromZone) return fromZone;

    const locales =
      Array.isArray(navigator.languages) && navigator.languages.length
        ? navigator.languages
        : [navigator.language];
    for (const locale of locales) {
      const region = regionForLocale(locale, false);
      if (region) return currencyForRegion(region);
    }
    for (const locale of locales) {
      const region = regionForLocale(locale, true);
      if (region) return currencyForRegion(region);
    }
    return 'eur';
  }

  function formatMoney(amount, currency) {
    const options = { style: 'currency', currency };
    if (Number.isInteger(amount)) options.minimumFractionDigits = 0;
    try {
      return new Intl.NumberFormat(undefined, options).format(amount);
    } catch {
      return `${currency.toUpperCase()} ${amount.toFixed(2)}`;
    }
  }

  // Keep in sync with lifetimeBillingCurrency in src/shared/pricing.ts.
  // ExtPay caps one-time prices at 99,999, so KRW lifetime is billed in USD.
  function lifetimeBillingCurrency(currency) {
    return currency === 'krw' ? 'usd' : currency;
  }

  function linkTo(link, href, external) {
    link.href = href;
    if (external) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
  }

  for (const link of document.querySelectorAll('[data-store-link]')) {
    if (STORE_URL) {
      linkTo(link, STORE_URL, true);
    } else {
      link.textContent = 'Try the developer preview';
      linkTo(link, PREVIEW_URL, false);
    }
  }

  const proLinks = Array.from(document.querySelectorAll('[data-store-pro]'));
  let bridgeFrame = null;
  let bridgeReady = false;
  let bridgeCanOpenPro = false;
  let proPending = false;
  let resolveBridgeReady = null;

  function fallbackToExtensionStudio() {
    if (!bridgeFrame?.contentWindow) {
      window.open(STORE_URL, '_blank', 'noopener,noreferrer');
      return;
    }
    bridgeFrame.contentWindow.postMessage({ type: BRIDGE_OPEN_STUDIO }, '*');
  }

  if (proLinks.length > 0 && STORE_URL && document.body) {
    const requested = new URLSearchParams(window.location.search).get('extension');
    const extensionId =
      requested && /^[a-p]{32}$/.test(requested) ? requested : DEFAULT_EXTENSION_ID;
    const extensionOrigin = `chrome-extension://${extensionId}`;
    bridgeFrame = document.createElement('iframe');
    bridgeFrame.title = 'Brevier extension bridge';
    bridgeFrame.setAttribute('aria-hidden', 'true');
    bridgeFrame.tabIndex = -1;
    bridgeFrame.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;border:0;';
    window.addEventListener('message', (event) => {
      if (event.origin !== extensionOrigin) return;
      if (event.source !== bridgeFrame?.contentWindow) return;
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      if (message.type === BRIDGE_READY) {
        bridgeReady = true;
        bridgeCanOpenPro = message.pro === true;
        resolveBridgeReady?.(true);
        resolveBridgeReady = null;
      } else if (message.type === BRIDGE_PRO_OPENED) {
        proPending = false;
      } else if (message.type === BRIDGE_ERROR && proPending) {
        proPending = false;
        fallbackToExtensionStudio();
      }
    });
    bridgeFrame.src = `${extensionOrigin}/web/bridge.html`;
    document.body.append(bridgeFrame);
  }

  function waitForBridgeReady(timeoutMs) {
    if (bridgeReady) return Promise.resolve(true);
    if (!bridgeFrame) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ready) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(ready);
      };
      const timer = window.setTimeout(() => finish(false), timeoutMs);
      const previousResolve = resolveBridgeReady;
      resolveBridgeReady = (ready) => {
        previousResolve?.(ready);
        finish(ready);
      };
    });
  }

  function handleProLinkClick() {
    if (bridgeReady && bridgeCanOpenPro && openProDialog()) return;
    if (bridgeReady) {
      // Older extension versions can only open their Studio tab.
      fallbackToExtensionStudio();
      return;
    }
    window.open(STORE_URL, '_blank', 'noopener,noreferrer');
  }

  for (const link of proLinks) {
    if (STORE_URL) {
      linkTo(link, STORE_URL, true);
    } else {
      link.textContent = 'Support Brevier';
      linkTo(link, `${PREVIEW_URL}#pro`, false);
    }
    link.addEventListener('click', (event) => {
      if (!STORE_URL) return;
      event.preventDefault();
      if (bridgeReady) {
        handleProLinkClick();
        return;
      }
      void waitForBridgeReady(1500).then(handleProLinkClick);
    });
  }

  for (const el of document.querySelectorAll('[data-preview-only]')) {
    el.hidden = Boolean(STORE_URL);
  }

  for (const el of document.querySelectorAll('[data-store-only]')) {
    el.hidden = !STORE_URL;
  }

  // Local pricing on the marketing page. The detected location currency is
  // preselected; both the pricing card and the checkout dialog can swap it.
  const detectedCurrency = detectCurrency();
  const currencySelect = document.getElementById('priceCurrencySelect');
  const proDialog = document.getElementById('proDialog');
  const proDialogCurrencySelect = document.getElementById('proDialogCurrencySelect');
  const proDialogMonthly = document.getElementById('proDialogMonthly');
  const proDialogYearly = document.getElementById('proDialogYearly');
  const proDialogLifetime = document.getElementById('proDialogLifetime');
  const proDialogMonthlyPrice = document.getElementById('proDialogMonthlyPrice');
  const proDialogYearlyPrice = document.getElementById('proDialogYearlyPrice');
  const proDialogYearlyMonthly = document.getElementById('proDialogYearlyMonthly');
  const proDialogLifetimePrice = document.getElementById('proDialogLifetimePrice');
  let proDialogCurrencyCode = 'eur';

  function paintPrices(currency) {
    const price = PRICES[currency];
    for (const el of document.querySelectorAll('[data-price-monthly]')) {
      el.textContent = formatMoney(price.monthly, currency);
    }
    for (const el of document.querySelectorAll('[data-price-yearly]')) {
      el.textContent = formatMoney(price.yearly, currency);
    }
    const lifetimeCurrency = lifetimeBillingCurrency(currency);
    const lifetime = PRICES[lifetimeCurrency].lifetime;
    for (const el of document.querySelectorAll('[data-price-lifetime]')) {
      el.textContent = formatMoney(lifetime, lifetimeCurrency);
    }
  }

  function readSavedCurrency() {
    let saved = null;
    try {
      saved = localStorage.getItem('brevier:pricingCurrency');
    } catch {
      // Private or restricted storage: keep the detected currency.
    }
    return saved && Object.hasOwn(PRICES, saved) ? saved : detectedCurrency;
  }

  function persistCurrency(selected) {
    try {
      if (selected === detectedCurrency) {
        localStorage.removeItem('brevier:pricingCurrency');
      } else {
        localStorage.setItem('brevier:pricingCurrency', selected);
      }
    } catch {
      // The visible price still follows the selection for this page.
    }
  }

  function applyCurrency(selected, persist) {
    const currency = Object.hasOwn(PRICES, selected) ? selected : detectedCurrency;
    if (currencySelect) currencySelect.value = currency;
    if (proDialogCurrencySelect) proDialogCurrencySelect.value = currency;
    if (persist) persistCurrency(currency);
    paintPrices(currency);
    return currency;
  }

  for (const select of [currencySelect, proDialogCurrencySelect]) {
    if (select) {
      select.replaceChildren(
        ...Object.keys(PRICES).map(
          (currency) =>
            new Option(`${CURRENCY_SYMBOLS[currency]} ${currency.toUpperCase()}`, currency)
        )
      );
    }
  }
  applyCurrency(readSavedCurrency(), false);

  for (const select of [currencySelect, proDialogCurrencySelect]) {
    select?.addEventListener('change', () => {
      const selected = applyCurrency(select.value, true);
      if (select === proDialogCurrencySelect) paintProDialog(selected);
    });
  }

  // Pro plan picker. The chosen interval is sent to ExtPay by its exact plan
  // nickname so the hosted choose-plan page (which would list every localized
  // plan) is skipped.
  function paintProDialog(currency) {
    proDialogCurrencyCode = currency;
    const price = PRICES[currency];
    if (proDialogMonthlyPrice) {
      proDialogMonthlyPrice.textContent = formatMoney(price.monthly, currency);
    }
    if (proDialogYearlyPrice) {
      proDialogYearlyPrice.textContent = formatMoney(price.yearly, currency);
    }
    if (proDialogYearlyMonthly) {
      proDialogYearlyMonthly.textContent = `≈ ${formatMoney(price.yearly / 12, currency)}/month`;
    }
    if (proDialogLifetimePrice) {
      const lifetimeCurrency = lifetimeBillingCurrency(currency);
      proDialogLifetimePrice.textContent = formatMoney(
        PRICES[lifetimeCurrency].lifetime,
        lifetimeCurrency
      );
    }
  }

  function openProDialog() {
    if (!proDialog) return false;
    const selected = applyCurrency(
      proDialogCurrencySelect?.value || currencySelect?.value || detectedCurrency,
      false
    );
    paintProDialog(selected);
    if (typeof proDialog.showModal === 'function') proDialog.showModal();
    else proDialog.setAttribute('open', '');
    document.getElementById('proDialogHeading')?.focus({ preventScroll: true });
    return true;
  }

  function startPlanCheckout(interval) {
    if (!(bridgeReady && bridgeCanOpenPro && bridgeFrame?.contentWindow)) {
      fallbackToExtensionStudio();
      return;
    }
    if (proDialog?.open) proDialog.close();
    proPending = true;
    const planCurrency =
      interval === 'lifetime'
        ? lifetimeBillingCurrency(proDialogCurrencyCode)
        : proDialogCurrencyCode;
    const plan =
      interval === 'lifetime'
        ? `pro-lifetime-${planCurrency}`
        : `pro-${interval}-${planCurrency}`;
    bridgeFrame.contentWindow.postMessage({ type: BRIDGE_OPEN_PRO, plan }, '*');
  }

  proDialogMonthly?.addEventListener('click', () => startPlanCheckout('monthly'));
  proDialogYearly?.addEventListener('click', () => startPlanCheckout('yearly'));
  proDialogLifetime?.addEventListener('click', () => startPlanCheckout('lifetime'));
  proDialog?.addEventListener('click', (event) => {
    if (event.target === proDialog) proDialog.close();
  });

  // Mobile navigation.
  const header = document.querySelector('.site-header');
  const nav = header?.querySelector('.site-nav');
  const navToggle = header?.querySelector('.nav-toggle');

  if (header && nav && navToggle) {
    const setMenuOpen = (open) => {
      nav.classList.toggle('is-open', open);
      navToggle.setAttribute('aria-expanded', String(open));
      navToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    };

    navToggle.addEventListener('click', () => {
      setMenuOpen(navToggle.getAttribute('aria-expanded') !== 'true');
    });

    nav.addEventListener('click', (event) => {
      if (event.target.closest('a')) setMenuOpen(false);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setMenuOpen(false);
    });

    document.addEventListener('click', (event) => {
      if (!header.contains(event.target)) setMenuOpen(false);
    });
  }

  // Screenshot lightbox.
  const dialog = document.querySelector('.shot-dialog');
  const dialogImage = dialog?.querySelector('img');

  if (dialog && dialogImage) {
    for (const link of document.querySelectorAll('[data-lightbox]')) {
      link.addEventListener('click', (event) => {
        const image = link.querySelector('img');
        if (!image) return;

        event.preventDefault();
        dialogImage.src = link.href;
        dialogImage.alt = image.alt;
        dialog.showModal();
      });
    }

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
})();
