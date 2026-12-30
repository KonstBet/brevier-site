/*
 * Brevier website behaviour.
 *
 * Chrome Web Store links: every install CTA carries data-store-link, resolved
 * to STORE_URL when it is set. The store-only banners ([data-store-only]) show
 * and the preview banners ([data-preview-only]) hide while STORE_URL is set.
 * If STORE_URL is ever cleared, those buttons fall back to the developer
 * preview install page and the preview banners return.
 *
 * Brevier Pro checkout lives on the account page (account/): Stripe Payment
 * Links with Adaptive Pricing, shared with the extension and Web Studio.
 */
(() => {
  const STORE_URL =
    'https://chromewebstore.google.com/detail/brevier-%E2%80%94-private-live-ca/jfljjchlfbijcnbkagkiolngfebljapa';

  const PREVIEW_URL = 'install-dev.html';
  const ACCOUNT_URL = 'account/';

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

  for (const link of document.querySelectorAll('[data-account-link]')) {
    linkTo(link, ACCOUNT_URL, false);
  }

  // Local-currency display: the conversion library rewrites data-eur values;
  // keep the footnote honest about converted amounts being approximate.
  const currencyNote = document.getElementById('pricingCurrencyNote');
  function paintCurrencyNote() {
    if (!currencyNote) return;
    const display = window.BrevierCurrency?.get?.();
    currencyNote.textContent =
      display && display.approximate
        ? `Prices shown in ${display.currency} are approximate; Stripe Checkout shows the final amount in your local currency.`
        : 'Prices are in EUR. Stripe Adaptive Pricing automatically shows your local currency at checkout.';
  }
  if (window.BrevierCurrency?.onChange) {
    window.BrevierCurrency.onChange(paintCurrencyNote);
    paintCurrencyNote();
  }

  for (const el of document.querySelectorAll('[data-preview-only]')) {
    el.hidden = Boolean(STORE_URL);
  }

  for (const el of document.querySelectorAll('[data-store-only]')) {
    el.hidden = !STORE_URL;
  }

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

  // Point phones and non-Chromium desktops to the installable Web Studio.
  (() => {
    const DONE_KEY = 'brevier:webStudioHintDismissed';
    let dismissed = false;
    try {
      dismissed = globalThis.localStorage?.getItem(DONE_KEY) === '1';
    } catch {
      dismissed = false;
    }
    if (dismissed) return;
    const ua = navigator.userAgent || '';
    const touchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || touchMac;
    const firefox = /Firefox\//.test(ua) || /FxiOS\//.test(ua);
    const safari =
      /Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|CriOS|FxiOS|Android/.test(ua);
    if (!mobile && !firefox && !safari) return;
    const header = document.querySelector('.site-header');
    if (!header || !document.querySelector('[data-store-link]')) return;
    const hint = document.createElement('div');
    hint.className = 'web-studio-hint';
    hint.setAttribute('role', 'note');
    hint.innerHTML =
      '<div class="container web-studio-hint-inner">' +
      '<span><strong>No extension needed here.</strong> Brevier\'s extension runs in desktop Chromium browsers; use the free <a href="studio/">Web Studio app</a> on this device — files stay on-device and it can be installed.</span>' +
      '<button type="button" class="web-studio-hint-close" aria-label="Dismiss">&times;</button>' +
      '</div>';
    header.parentNode?.insertBefore(hint, header);
    hint.querySelector('.web-studio-hint-close')?.addEventListener('click', () => {
      hint.remove();
      try {
        globalThis.localStorage?.setItem(DONE_KEY, '1');
      } catch {
        // The hint returns on the next visit.
      }
    });
  })();
})();
