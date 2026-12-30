/*
 * Brevier Pro account page.
 *
 * Customers sign in with an email one-time code. The session token and
 * account live in this origin's localStorage; the Worker holds the entitlement
 * keyed by the verified email. This page requests codes, verifies them, reads
 * the entitlement, opens Stripe Payment Links for the signed-in account and
 * opens the Stripe Customer Portal.
 */
(function () {
  'use strict';

  const config = window.BREVIER_BILLING;
  const SESSION_STORAGE = 'brevier:sessionToken';
  const ACCOUNT_STORAGE = 'brevier:account';
  const ENTITLEMENT_STORAGE = 'brevier:entitlement';
  const LEGACY_KEY_STORAGE = 'brevier:licenseKey';
  const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const CODE_PATTERN = /^\d{6}$/;
  const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;
  const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
  const POLL_ATTEMPTS = 10;
  const POLL_DELAY_MS = 1500;

  const $ = (id) => document.getElementById(id);
  const statusPill = $('statusPill');
  const signedOutView = $('signedOutView');
  const signedInView = $('signedInView');
  const authTitle = $('authTitle');
  const authDetail = $('authDetail');
  const authEmailRow = $('authEmailRow');
  const authCodeRow = $('authCodeRow');
  const authCodeActions = $('authCodeActions');
  const emailInput = $('emailInput');
  const sendCodeButton = $('sendCodeButton');
  const codeInput = $('codeInput');
  const verifyCodeButton = $('verifyCodeButton');
  const resendCodeButton = $('resendCodeButton');
  const changeEmailButton = $('changeEmailButton');
  const authNote = $('authNote');
  const accountEmail = $('accountEmail');
  const signOutButton = $('signOutButton');
  const signedInTitle = $('signedInTitle');
  const signedInDetail = $('signedInDetail');
  const statusNote = $('statusNote');
  const manageButton = $('manageButton');
  const refreshButton = $('refreshButton');
  const plansCard = $('plansCard');
  const plansNote = $('plansNote');
  const planLinks = Array.from(document.querySelectorAll('[data-plan]'));

  const params = new URLSearchParams(window.location.search);
  let token = readToken();
  let account = readAccount();
  if (token === null || account === null) {
    token = null;
    account = null;
  }
  let entitlement = token !== null ? readCache() : null;
  let pendingEmail = '';
  let step = 'email';
  let busy = false;
  let refreshing = false;
  let confirming = false;
  let loadError = null;
  let paidFollowUp = '';
  let pendingPlan = null;
  let statusMessage = '';
  let statusMessageKind = '';
  let authMessage = '';
  let authMessageKind = '';

  function isRecord(value) {
    return typeof value === 'object' && value !== null;
  }

  function apiOrigin() {
    return String(config.apiOrigin || '').replace(/\/+$/, '');
  }

  function normalizeEmail(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length < 3 || trimmed.length > 254) return null;
    return EMAIL_PATTERN.test(trimmed) ? trimmed : null;
  }

  function normalizeCode(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return CODE_PATTERN.test(trimmed) ? trimmed : null;
  }

  function planLabel(planId) {
    if (planId === 'lifetime') return 'Lifetime';
    if (planId === 'yearly') return 'Yearly';
    return 'Monthly';
  }

  function checkoutUrlFor(planId) {
    const plan = config.plans && config.plans[planId];
    if (!plan || !signedIn()) return null;
    const url = new URL(plan.link);
    url.searchParams.set('client_reference_id', account.accountId);
    url.searchParams.set('prefilled_email', account.email);
    return url.href;
  }

  function readToken() {
    try {
      const raw = window.localStorage.getItem(SESSION_STORAGE);
      const trimmed = raw ? raw.trim() : '';
      return TOKEN_PATTERN.test(trimmed) ? trimmed : null;
    } catch {
      return null;
    }
  }

  function readAccount() {
    try {
      const raw = window.localStorage.getItem(ACCOUNT_STORAGE);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!isRecord(parsed)) return null;
      const email = normalizeEmail(parsed.email);
      const accountId = typeof parsed.accountId === 'string' && TOKEN_PATTERN.test(parsed.accountId) ? parsed.accountId : null;
      return email && accountId ? { email, accountId } : null;
    } catch {
      return null;
    }
  }

  function writeAccount(next) {
    try {
      window.localStorage.setItem(ACCOUNT_STORAGE, JSON.stringify(next));
    } catch {
      // The in-memory account still works for this page view.
    }
  }

  function clearSession() {
    token = null;
    account = null;
    entitlement = null;
    pendingEmail = '';
    step = 'email';
    try {
      window.localStorage.removeItem(SESSION_STORAGE);
      window.localStorage.removeItem(ACCOUNT_STORAGE);
      window.localStorage.removeItem(ENTITLEMENT_STORAGE);
      window.localStorage.removeItem(LEGACY_KEY_STORAGE);
    } catch {
      // Private mode still resets in memory.
    }
  }

  function signedIn() {
    return token !== null && account !== null;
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

  function showStatusNote(message, kind) {
    statusMessage = message;
    statusMessageKind = message ? kind || '' : '';
    statusNote.textContent = message;
    statusNote.classList.toggle('is-error', statusMessageKind === 'error');
    statusNote.classList.toggle('is-ok', statusMessageKind === 'ok');
    statusNote.classList.toggle('hidden', message === '');
  }

  function showAuthNote(message, kind) {
    authMessage = message;
    authMessageKind = message ? kind || '' : '';
    authNote.textContent = message;
    authNote.classList.toggle('is-error', authMessageKind === 'error');
    authNote.classList.toggle('is-ok', authMessageKind === 'ok');
    authNote.classList.toggle('hidden', message === '');
  }

  function setPill(text, kind) {
    statusPill.textContent = text;
    statusPill.classList.toggle('is-pro', kind === 'pro');
    statusPill.classList.toggle('is-trial', kind === 'trial');
    statusPill.classList.toggle('is-warn', kind === 'warn');
  }

  async function api(path, options) {
    const opts = options || {};
    const headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.auth) {
      if (!token) {
        const error = new Error('Sign in with your email first.');
        error.status = 401;
        throw error;
      }
      headers.Authorization = `Bearer ${token}`;
    }
    let response;
    try {
      response = await fetch(`${apiOrigin()}${path}`, {
        method: opts.method || 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch {
      throw new Error('Could not reach the Brevier payment service. Check your connection and try again.');
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const message =
        isRecord(data) && typeof data.error === 'string' && data.error.trim()
          ? data.error
          : `The payment service answered HTTP ${response.status}.`;
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function setBusy(value) {
    busy = value;
    emailInput.disabled = value;
    sendCodeButton.disabled = value;
    codeInput.disabled = value;
    verifyCodeButton.disabled = value;
    resendCodeButton.disabled = value;
    changeEmailButton.disabled = value;
    signOutButton.disabled = value;
  }

  function renderAuth() {
    const codeStep = step === 'code';
    authEmailRow.classList.toggle('hidden', codeStep);
    authCodeRow.classList.toggle('hidden', !codeStep);
    authCodeActions.classList.toggle('hidden', !codeStep);
    authTitle.textContent = codeStep ? 'Enter your sign-in code' : 'Sign in with your email';
    authDetail.textContent = codeStep
      ? `Enter the 6-digit code sent to ${pendingEmail}. It expires in 10 minutes.`
      : "We'll email you a 6-digit code. New here? Verifying your email creates your Brevier Pro account automatically.";
    authNote.textContent = authMessage;
    authNote.classList.toggle('is-error', authMessageKind === 'error');
    authNote.classList.toggle('is-ok', authMessageKind === 'ok');
    authNote.classList.toggle('hidden', authMessage === '');
    setBusy(busy);
  }

  function paintPlanLinks() {
    for (const tile of planLinks) {
      const planId = tile.getAttribute('data-plan');
      const href = planId ? checkoutUrlFor(planId) : null;
      tile.setAttribute('href', href || '#');
    }
  }

  function render() {
    const signed = signedIn();
    signedOutView.classList.toggle('hidden', signed);
    signedInView.classList.toggle('hidden', !signed);

    if (!signed) {
      setPill('Signed out', '');
      plansCard.classList.remove('hidden');
      if (plansNote) {
        plansNote.textContent = pendingPlan
          ? `Sign in with your email to continue with ${planLabel(pendingPlan)} — secure checkout opens automatically.`
          : 'Choose a plan and we will email you a 6-digit code once; secure checkout then opens with your email prefilled.';
        plansNote.classList.remove('is-error', 'is-ok');
        plansNote.classList.remove('hidden');
      }
      paintPlanLinks();
      renderAuth();
      return;
    }

    accountEmail.textContent = account.email;
    if (plansNote) plansNote.classList.add('hidden');
    setBusy(busy);
    const now = Date.now();
    const pro = hasPro(entitlement, now);
    const trial = trialActive(entitlement, now);
    const subscriber = Boolean(entitlement && entitlement.subscriber);
    const nickname = entitlement && entitlement.plan ? entitlement.plan.nickname : null;

    if (confirming) {
      setPill('Confirming', 'trial');
      signedInTitle.textContent = 'Confirming your purchase…';
      signedInDetail.textContent = 'Waiting for Stripe to confirm the payment. This usually takes a few seconds.';
    } else if (!entitlement) {
      if (loadError) {
        setPill('Unavailable', 'warn');
        signedInTitle.textContent = 'Could not check your account';
        signedInDetail.textContent =
          'The Brevier payment service could not be reached. Check your connection, then press Refresh status.';
      } else {
        setPill('Checking', '');
        signedInTitle.textContent = 'Checking your account…';
        signedInDetail.textContent = 'Reading your Brevier Pro status.';
      }
    } else if (trial) {
      const days = trialDaysLeft(entitlement, now);
      setPill('Free trial', 'trial');
      signedInTitle.textContent = `Brevier Pro free trial · ${days} ${days === 1 ? 'day' : 'days'} left`;
      signedInDetail.textContent =
        'All Pro features are unlocked. The subscription renews automatically after the trial unless you cancel in Manage subscription.';
    } else if (pro) {
      setPill('Active', 'pro');
      if (nickname === 'lifetime') {
        signedInTitle.textContent = 'Brevier Pro lifetime';
        signedInDetail.textContent = 'One-time purchase — Brevier Pro stays unlocked, with no renewal. Thank you!';
      } else {
        signedInTitle.textContent = 'Brevier Pro is active';
        const planName = nickname === 'yearly' ? 'Yearly plan' : 'Monthly plan';
        signedInDetail.textContent = `${planName} · renews automatically. Thank you for supporting Brevier!`;
      }
    } else if (subscriber) {
      setPill('Payment issue', 'warn');
      signedInTitle.textContent = 'Payment needs attention';
      signedInDetail.textContent =
        'Stripe could not renew your subscription. Update your payment method in Manage subscription to restore Brevier Pro.';
    } else {
      setPill('Free', '');
      signedInTitle.textContent = 'Free plan';
      signedInDetail.textContent = 'Choose a plan below to unlock Brevier Pro on this account.';
    }

    if (paidFollowUp && !confirming && !pro && !subscriber) {
      showStatusNote(paidFollowUp, 'error');
    } else if (loadError && !entitlement) {
      showStatusNote(loadError, 'error');
    } else {
      showStatusNote(statusMessage, statusMessageKind);
    }

    manageButton.classList.toggle('hidden', !subscriber);
    manageButton.disabled = false;
    plansCard.classList.toggle('hidden', pro || subscriber);
    paintPlanLinks();
  }

  async function requestCode(emailOverride) {
    if (busy) return;
    const email = normalizeEmail(emailOverride || emailInput.value);
    if (email === null) {
      showAuthNote('Enter a valid email address.', 'error');
      emailInput.focus();
      return;
    }
    pendingEmail = email;
    setBusy(true);
    showAuthNote('Sending code…');
    try {
      await api('/v1/auth/request-code', { method: 'POST', body: { email } });
      step = 'code';
      emailInput.value = email;
      codeInput.value = '';
      showAuthNote(
        pendingPlan
          ? `Code sent to ${email}. Enter it to open secure checkout.`
          : `Code sent to ${email}. Check your email.`,
        'ok'
      );
    } catch (error) {
      showAuthNote(error.message || 'Could not send the code. Try again.', 'error');
    } finally {
      setBusy(false);
      renderAuth();
      if (step === 'code') codeInput.focus();
    }
  }

  async function verifyCode() {
    if (busy) return;
    const code = normalizeCode(codeInput.value);
    if (code === null) {
      showAuthNote('Enter the 6-digit code from your email.', 'error');
      codeInput.focus();
      return;
    }
    const email = normalizeEmail(pendingEmail || emailInput.value);
    if (email === null) {
      step = 'email';
      showAuthNote('Enter a valid email address.', 'error');
      renderAuth();
      emailInput.focus();
      return;
    }
    setBusy(true);
    showAuthNote('Verifying…');
    let redirectUrl = null;
    try {
      const data = await api('/v1/auth/verify-code', { method: 'POST', body: { email, code } });
      const nextToken = isRecord(data) && typeof data.token === 'string' && TOKEN_PATTERN.test(data.token) ? data.token : null;
      const nextEmail = normalizeEmail(isRecord(data) ? data.email : null) || email;
      const nextAccountId =
        isRecord(data) && typeof data.accountId === 'string' && TOKEN_PATTERN.test(data.accountId)
          ? data.accountId
          : null;
      const nextEntitlement = normalizeEntitlement(isRecord(data) ? data.entitlement : null);
      if (!nextToken || !nextAccountId || !nextEntitlement) {
        throw new Error('The payment service sent an unreadable reply.');
      }
      token = nextToken;
      account = { email: nextEmail, accountId: nextAccountId };
      entitlement = { ...nextEntitlement, checkedAt: Date.now() };
      try {
        window.localStorage.setItem(SESSION_STORAGE, token);
        window.localStorage.setItem(ACCOUNT_STORAGE, JSON.stringify(account));
        window.localStorage.removeItem(LEGACY_KEY_STORAGE);
      } catch {
        // Storage can be blocked; the page keeps working for this visit.
      }
      writeCache(entitlement);
      const nextPlan = pendingPlan;
      pendingPlan = null;
      pendingEmail = '';
      step = 'email';
      emailInput.value = '';
      codeInput.value = '';
      authMessage = '';
      authMessageKind = '';
      loadError = null;
      paidFollowUp = '';
      showAuthNote('');
      if (nextPlan) redirectUrl = checkoutUrlFor(nextPlan);
    } catch (error) {
      showAuthNote(error.message || 'That code is invalid or has expired. Request a new code.', 'error');
    } finally {
      setBusy(false);
      render();
      if (redirectUrl) {
        window.location.href = redirectUrl;
      } else if (signedIn() && params.has('paid')) {
        void pollAfterCheckout();
      }
    }
  }

  function changeEmail() {
    if (busy) return;
    step = 'email';
    pendingEmail = '';
    codeInput.value = '';
    showAuthNote(
      pendingPlan
        ? `Enter your email to continue with ${planLabel(pendingPlan)}. We'll send a 6-digit code, then open secure Stripe checkout.`
        : ''
    );
    renderAuth();
    emailInput.focus();
  }

  function signOut() {
    if (busy) return;
    pendingPlan = null;
    setBusy(true);
    const previousToken = token;
    const finish = () => {
      clearSession();
      loadError = null;
      paidFollowUp = '';
      statusMessage = '';
      showAuthNote('');
      showStatusNote('');
      setBusy(false);
      render();
    };
    if (previousToken === null) {
      finish();
      return;
    }
    void api('/v1/auth/sign-out', { method: 'POST', auth: true })
      .catch(() => undefined)
      .then(finish);
  }

  async function refresh() {
    if (!signedIn()) {
      render();
      return;
    }
    refreshing = true;
    refreshButton.disabled = true;
    refreshButton.textContent = 'Refreshing…';
    try {
      const data = await api('/v1/entitlement', { auth: true });
      const next = normalizeEntitlement(data);
      if (!next) throw new Error('The payment service sent an unreadable reply.');
      next.checkedAt = Date.now();
      entitlement = next;
      const nextEmail = normalizeEmail(isRecord(data) ? data.email : null);
      const nextAccountId =
        isRecord(data) && typeof data.accountId === 'string' && TOKEN_PATTERN.test(data.accountId)
          ? data.accountId
          : null;
      if (nextEmail && nextAccountId) {
        account = { email: nextEmail, accountId: nextAccountId };
        writeAccount(account);
      }
      loadError = null;
      writeCache(next);
    } catch (error) {
      if (error && error.status === 401) {
        clearSession();
        setPill('Signed out', '');
        showAuthNote('Your sign-in expired. Enter your email to get a new code.', 'error');
        refreshing = false;
        refreshButton.disabled = false;
        refreshButton.textContent = 'Refresh status';
        render();
        return;
      }
      loadError = error && error.message ? error.message : 'The payment service could not be reached.';
      if (entitlement === null) entitlement = readCache();
    } finally {
      refreshing = false;
      refreshButton.disabled = false;
      refreshButton.textContent = 'Refresh status';
    }
    render();
  }

  function delay(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  async function pollAfterCheckout() {
    if (confirming) return;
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
    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch {
      // Keeping ?paid=1 is harmless.
    }
    const now = Date.now();
    if (!entitlement || (!hasPro(entitlement, now) && !entitlement.subscriber)) {
      paidFollowUp =
        'Still confirming your purchase. If you paid in the extension, sign in there with the same email. Otherwise press Refresh status in a moment.';
    }
    render();
  }

  async function openPortal() {
    if (!signedIn()) return;
    manageButton.disabled = true;
    showStatusNote('Opening Stripe billing…');
    try {
      const data = await api('/v1/portal', { method: 'POST', auth: true });
      if (!isRecord(data) || typeof data.url !== 'string' || data.url === '') {
        throw new Error('Stripe did not return a subscription page.');
      }
      window.location.href = data.url;
    } catch (error) {
      if (error && error.status === 401) {
        clearSession();
        showAuthNote('Your sign-in expired. Enter your email to get a new code.', 'error');
        render();
        return;
      }
      showStatusNote(
        `Could not open subscription management: ${error && error.message ? error.message : 'unknown error'}`,
        'error'
      );
      manageButton.disabled = false;
    }
  }

  sendCodeButton.addEventListener('click', () => void requestCode());
  emailInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void requestCode();
    }
  });
  verifyCodeButton.addEventListener('click', () => void verifyCode());
  codeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void verifyCode();
    }
  });
  resendCodeButton.addEventListener('click', () => void requestCode(pendingEmail));
  changeEmailButton.addEventListener('click', changeEmail);
  signOutButton.addEventListener('click', signOut);
  refreshButton.addEventListener('click', () => {
    if (refreshing || confirming) return;
    paidFollowUp = '';
    void refresh();
  });
  manageButton.addEventListener('click', () => void openPortal());
  for (const tile of planLinks) {
    tile.addEventListener('click', (event) => {
      if (signedIn()) return;
      event.preventDefault();
      const planId = tile.getAttribute('data-plan');
      if (!planId) return;
      pendingPlan = planId;
      showAuthNote(
        `Sign in with your email to continue with ${planLabel(planId)}. We'll open secure checkout next.`,
        'ok'
      );
      render();
      signedOutView.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const focusTarget = step === 'code' ? codeInput : emailInput;
      focusTarget.focus();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && signedIn() && !busy && !confirming && !refreshing) {
      void refresh();
    }
  });
  window.addEventListener('focus', () => {
    if (signedIn() && !busy && !confirming && !refreshing) void refresh();
  });

  try {
    window.localStorage.removeItem(LEGACY_KEY_STORAGE);
  } catch {
    // Ignore blocked storage.
  }

  render();
  if (signedIn()) {
    if (params.has('paid')) {
      void pollAfterCheckout();
    } else {
      void refresh();
    }
  } else if (params.has('paid')) {
    showAuthNote(
      'If you just paid, sign in with the email you used at checkout to activate Brevier Pro.',
      'ok'
    );
  }
})();
