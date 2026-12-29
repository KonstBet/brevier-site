/*
 * Brevier Pro account page.
 *
 * The licence key in this origin's localStorage is the account. This page
 * creates it for a new browser purchase, opens Stripe Payment Links with it as
 * client_reference_id, restores a key from another browser, reads the
 * entitlement from the billing Worker and opens the Stripe Customer Portal.
 */
(function () {
  'use strict';

  const config = window.BREVIER_BILLING;
  const KEY_STORAGE = 'brevier:licenseKey';
  const ENTITLEMENT_STORAGE = 'brevier:entitlement';
  const LICENSE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
  const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;
  const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
  const POLL_ATTEMPTS = 10;
  const POLL_DELAY_MS = 1500;

  const $ = (id) => document.getElementById(id);
  const statusPill = $('statusPill');
  const statusTitle = $('statusTitle');
  const statusDetail = $('statusDetail');
  const statusNote = $('statusNote');
  const keyBox = $('keyBox');
  const keyValue = $('keyValue');
  const copyKey = $('copyKey');
  const manageButton = $('manageButton');
  const refreshButton = $('refreshButton');
  const plansCard = $('plansCard');
  const plansNote = $('plansNote');
  const restoreInput = $('restoreInput');
  const restoreButton = $('restoreButton');
  const restoreNote = $('restoreNote');
  const planButtons = Array.from(document.querySelectorAll('[data-plan]'));

  const params = new URLSearchParams(window.location.search);
  let key = readKey();
  let entitlement = null;
  let loadError = null;
  let confirming = false;
  let paidFollowUp = '';
  let refreshing = false;

  function isRecord(value) {
    return typeof value === 'object' && value !== null;
  }

  function generateKey() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function readKey() {
    try {
      const raw = window.localStorage.getItem(KEY_STORAGE);
      const trimmed = raw ? raw.trim() : '';
      return LICENSE_KEY_PATTERN.test(trimmed) ? trimmed : null;
    } catch {
      return null;
    }
  }

  function storeKey(next, keepCache) {
    key = next;
    try {
      window.localStorage.setItem(KEY_STORAGE, next);
      if (!keepCache) window.localStorage.removeItem(ENTITLEMENT_STORAGE);
    } catch {
      // The key still works for this page view.
    }
  }

  function ensureKey() {
    if (key) return key;
    const next = generateKey();
    storeKey(next, false);
    return next;
  }

  function normalizeEntitlement(raw) {
    if (!isRecord(raw)) return null;
    const plan =
      isRecord(raw.plan) &&
      (typeof raw.plan.nickname === 'string' || typeof raw.plan.interval === 'string')
        ? {
            nickname: typeof raw.plan.nickname === 'string' ? raw.plan.nickname : null,
            interval: typeof raw.plan.interval === 'string' ? raw.plan.interval : null,
          }
        : null;
    const time = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
    return {
      status: raw.status === 'pro' ? 'pro' : 'free',
      subscriber: raw.subscriber === true,
      plan,
      paidAt: time(raw.paidAt),
      trialStartedAt: time(raw.trialStartedAt),
      checkedAt: time(raw.checkedAt),
    };
  }

  function hasPro(state, now) {
    if (!state) return false;
    if (state.status === 'pro') return true;
    const started = state.trialStartedAt;
    return started > 0 && now >= started && now - started < TRIAL_MS;
  }

  function trialActive(state, now) {
    return Boolean(state) && state.status !== 'pro' && hasPro(state, now);
  }

  function trialDaysLeft(state, now) {
    return Math.max(1, Math.ceil((state.trialStartedAt + TRIAL_MS - now) / (24 * 60 * 60 * 1000)));
  }

  function readCache() {
    try {
      const raw = window.localStorage.getItem(ENTITLEMENT_STORAGE);
      if (!raw) return null;
      const parsed = normalizeEntitlement(JSON.parse(raw));
      if (!parsed) return null;
      if (parsed.checkedAt > 0 && Date.now() - parsed.checkedAt > OFFLINE_GRACE_MS) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function writeCache(state) {
    try {
      window.localStorage.setItem(ENTITLEMENT_STORAGE, JSON.stringify(state));
    } catch {
      // Private mode still shows the live status on this page.
    }
  }

  function apiOrigin() {
    return String(config.apiOrigin || '').replace(/\/+$/, '');
  }

  async function errorFromResponse(response) {
    try {
      const body = await response.json();
      if (isRecord(body) && typeof body.error === 'string' && body.error.trim() !== '') {
        return new Error(body.error);
      }
    } catch {
      // Fall back to the HTTP status.
    }
    return new Error(`The payment service answered HTTP ${response.status}.`);
  }

  async function fetchEntitlement(forKey) {
    const response = await fetch(`${apiOrigin()}/v1/entitlement`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${forKey}`,
        Accept: 'application/json',
      },
    });
    if (!response.ok) throw await errorFromResponse(response);
    const next = normalizeEntitlement(await response.json());
    if (!next) throw new Error('The payment service sent an unreadable reply.');
    next.checkedAt = Date.now();
    return next;
  }

  function showStatusNote(message, kind) {
    statusNote.textContent = message;
    statusNote.classList.toggle('is-error', kind === 'error');
    statusNote.classList.toggle('is-ok', kind === 'ok');
    statusNote.classList.toggle('hidden', message === '');
  }

  function showPlansNote(message, kind) {
    plansNote.textContent = message;
    plansNote.classList.toggle('is-error', kind === 'error');
    plansNote.classList.toggle('is-ok', kind === 'ok');
    plansNote.classList.toggle('hidden', message === '');
  }

  function showRestoreNote(message, kind) {
    restoreNote.textContent = message;
    restoreNote.classList.toggle('is-error', kind === 'error');
    restoreNote.classList.toggle('is-ok', kind === 'ok');
    restoreNote.classList.toggle('hidden', message === '');
  }

  function setPill(text, kind) {
    statusPill.textContent = text;
    statusPill.classList.toggle('is-pro', kind === 'pro');
    statusPill.classList.toggle('is-trial', kind === 'trial');
    statusPill.classList.toggle('is-warn', kind === 'warn');
  }

  function render() {
    const now = Date.now();
    const pro = hasPro(entitlement, now);
    const trial = trialActive(entitlement, now);
    const subscriber = Boolean(entitlement && entitlement.subscriber);
    const nickname = entitlement && entitlement.plan ? entitlement.plan.nickname : null;

    keyBox.classList.toggle('hidden', !key);
    if (key) keyValue.textContent = key;

    if (!key) {
      setPill('Free', 'free');
      statusTitle.textContent = 'Free plan';
      statusDetail.textContent = paidFollowUp
        ? paidFollowUp
        : 'Choose a plan to unlock Brevier Pro in this browser, or paste a restore key from the extension below.';
    } else if (confirming) {
      setPill('Confirming', 'trial');
      statusTitle.textContent = 'Confirming your purchase…';
      statusDetail.textContent =
        'Waiting for Stripe to confirm the payment. This usually takes a few seconds.';
    } else if (!entitlement) {
      setPill('Unavailable', 'warn');
      statusTitle.textContent = 'Could not check this key';
      statusDetail.textContent =
        'The Brevier payment service could not be reached. Check your connection, then press Refresh status.';
    } else if (trial) {
      setPill('Free trial', 'trial');
      statusTitle.textContent = `Brevier Pro free trial · ${trialDaysLeft(entitlement, now)} ${
        trialDaysLeft(entitlement, now) === 1 ? 'day' : 'days'
      } left`;
      statusDetail.textContent =
        'All Pro features are unlocked. The subscription renews automatically after the trial unless you cancel in Manage subscription.';
    } else if (pro) {
      setPill('Active', 'pro');
      if (nickname === 'lifetime') {
        statusTitle.textContent = 'Brevier Pro lifetime';
        statusDetail.textContent =
          'One-time purchase — Brevier Pro stays unlocked, with no renewal. Thank you!';
      } else {
        statusTitle.textContent = 'Brevier Pro is active';
        const planName = nickname === 'yearly' ? 'Yearly plan' : 'Monthly plan';
        statusDetail.textContent = `${planName} · renews automatically. Thank you for supporting Brevier!`;
      }
    } else if (subscriber) {
      setPill('Payment issue', 'warn');
      statusTitle.textContent = 'Payment needs attention';
      statusDetail.textContent =
        'Stripe could not renew your subscription. Update your payment method in Manage subscription to restore Brevier Pro.';
    } else {
      setPill('Free', 'free');
      statusTitle.textContent = 'Free plan';
      statusDetail.textContent = paidFollowUp
        ? paidFollowUp
        : 'This licence key has no active Brevier Pro purchase. Choose a plan above or restore a key.';
    }

    if (paidFollowUp && key && !pro && !subscriber && !confirming) {
      showStatusNote(paidFollowUp, 'error');
    } else if (loadError && key && !confirming && !entitlement) {
      showStatusNote(loadError, 'error');
    } else {
      showStatusNote('', null);
    }

    manageButton.classList.toggle('hidden', !subscriber);
    // Active or past-due subscribers should manage their plan, not buy again.
    plansCard.classList.toggle('hidden', Boolean(key && entitlement && (pro || subscriber)));
    if (key && entitlement && (pro || subscriber)) {
      showPlansNote('', null);
    }
    paintPlanLinks();
  }

  function checkoutUrlFor(planId, existingKeyOnly) {
    const plan = config?.plans?.[planId];
    if (!plan) return null;
    const useKey = existingKeyOnly ? key : ensureKey();
    if (!useKey) return null;
    const url = new URL(plan.link);
    url.searchParams.set('client_reference_id', useKey);
    return url.href;
  }

  function paintPlanLinks() {
    for (const tile of planButtons) {
      const planId = tile.getAttribute('data-plan');
      const href = planId ? checkoutUrlFor(planId, true) : null;
      tile.setAttribute('href', href || '#');
    }
  }

  async function refresh() {
    if (!key) {
      render();
      return;
    }
    refreshing = true;
    refreshButton.disabled = true;
    refreshButton.textContent = 'Refreshing…';
    try {
      const forKey = key;
      const next = await fetchEntitlement(forKey);
      if (forKey !== key) return;
      entitlement = next;
      loadError = null;
      paidFollowUp = '';
      writeCache(next);
    } catch (error) {
      loadError = error instanceof Error ? error.message : 'The payment service could not be reached.';
      if (entitlement === null) entitlement = readCache();
    } finally {
      refreshing = false;
      refreshButton.disabled = false;
      refreshButton.textContent = 'Refresh status';
      render();
    }
  }

  function delay(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  async function pollAfterCheckout() {
    confirming = true;
    paidFollowUp = '';
    render();
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      await refresh();
      const now = Date.now();
      if (entitlement && (hasPro(entitlement, now) || entitlement.subscriber)) break;
      if (attempt < POLL_ATTEMPTS - 1) await delay(POLL_DELAY_MS);
    }
    confirming = false;
    const now = Date.now();
    if (!entitlement || (!hasPro(entitlement, now) && !entitlement.subscriber)) {
      paidFollowUp =
        'Still confirming. If you paid from the Brevier extension, return to the extension tab — it unlocks automatically. If you paid here, press Refresh status in a moment.';
    }
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    } catch {
      // Keeping ?paid=1 is harmless.
    }
    render();
  }

  function startCheckout(planId) {
    const href = checkoutUrlFor(planId, false);
    if (!href) return;
    window.location.href = href;
  }

  async function copyLicenseKey() {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      copyKey.textContent = 'Copied';
      window.setTimeout(() => {
        copyKey.textContent = 'Copy';
      }, 1500);
    } catch {
      showStatusNote('Could not copy automatically. Select the key above and copy it.', 'error');
    }
  }

  async function restoreKey() {
    const input = restoreInput.value.trim();
    if (!LICENSE_KEY_PATTERN.test(input)) {
      showRestoreNote(
        'That restore key does not look right. Paste the full key from the Pro card.',
        'error'
      );
      restoreInput.focus();
      return;
    }
    restoreButton.disabled = true;
    restoreInput.disabled = true;
    showRestoreNote('Checking your restore key…', null);
    try {
      const next = await fetchEntitlement(input);
      const now = Date.now();
      if (!hasPro(next, now) && !next.subscriber) {
        showRestoreNote('No active Brevier Pro purchase was found for that key.', 'error');
        return;
      }
      storeKey(input, true);
      entitlement = next;
      loadError = null;
      paidFollowUp = '';
      writeCache(next);
      restoreInput.value = '';
      showRestoreNote('Brevier Pro restored in this browser.', 'ok');
      render();
    } catch (error) {
      showRestoreNote(
        `Could not restore Brevier Pro: ${
          error instanceof Error ? error.message : 'the payment service could not be reached.'
        }`,
        'error'
      );
    } finally {
      restoreButton.disabled = false;
      restoreInput.disabled = false;
    }
  }

  async function openPortal() {
    if (!key) return;
    manageButton.disabled = true;
    showStatusNote('Opening Stripe billing…', null);
    try {
      const response = await fetch(`${apiOrigin()}/v1/portal`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
        },
      });
      if (!response.ok) throw await errorFromResponse(response);
      const body = await response.json();
      if (!isRecord(body) || typeof body.url !== 'string' || body.url === '') {
        throw new Error('Stripe did not return a subscription page.');
      }
      window.location.href = body.url;
    } catch (error) {
      showStatusNote(
        `Could not open subscription management: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
        'error'
      );
      manageButton.disabled = false;
    }
  }

  copyKey.addEventListener('click', () => void copyLicenseKey());
  restoreButton.addEventListener('click', () => void restoreKey());
  restoreInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void restoreKey();
    }
  });
  manageButton.addEventListener('click', () => void openPortal());
  refreshButton.addEventListener('click', () => {
    if (refreshing || confirming) return;
    paidFollowUp = '';
    void refresh();
  });
  for (const tile of planButtons) {
    tile.addEventListener('click', (event) => {
      event.preventDefault();
      if (!config || !config.plans) return;
      const planId = tile.getAttribute('data-plan');
      if (!planId) return;
      startCheckout(planId);
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !confirming && !refreshing) {
      void refresh();
    }
  });
  window.addEventListener('focus', () => {
    if (!confirming && !refreshing) void refresh();
  });

  if (params.has('paid')) {
    if (key) {
      void pollAfterCheckout();
    } else {
      paidFollowUp =
        'If you just paid from the Brevier extension, return to the extension tab — it unlocks automatically. Bought here in this browser? Paste your restore key below.';
      render();
    }
  } else {
    ensureKey();
    render();
    void refresh();
  }
})();
