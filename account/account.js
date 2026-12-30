/*
 * Brevier Pro account page.
 *
 * Customers sign in with an email one-time code. The session token and
 * account live in this origin's localStorage; the Worker holds the entitlement
 * keyed by the verified email. Clicking a plan or Sign in replaces the plans
 * with a focused in-page step: email address first, then the 6-digit code.
 * After verification a plan flow opens the Stripe Payment Link for the
 * signed-in account, and the account section shows the current plan and the
 * Stripe Customer Portal button for subscriptions.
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
  const RESEND_COOLDOWN_MS = 30_000;

  const $ = (id) => document.getElementById(id);
  const statusPill = $('statusPill');
  const signedOutView = $('signedOutView');
  const signedInView = $('signedInView');
  const signedInTitle = $('signedInTitle');
  const signedInDetail = $('signedInDetail');
  const statusNote = $('statusNote');
  const signedOutNote = $('signedOutNote');
  const signInButton = $('signInButton');
  const accountEmail = $('accountEmail');
  const signOutButton = $('signOutButton');
  const manageButton = $('manageButton');
  const refreshButton = $('refreshButton');
  const plansCard = $('plansCard');
  const accountCard = $('accountCard');
  const planFootnoteCurrency = $('planFootnoteCurrency');
  const planLinks = Array.from(document.querySelectorAll('[data-plan]'));

  const flowCard = $('flowCard');
  const flowBack = $('flowBack');
  const flowStepEmail = $('flowStepEmail');
  const flowStepCode = $('flowStepCode');
  const flowStepCheckout = $('flowStepCheckout');
  const flowDotEmail = $('flowDotEmail');
  const flowDotCode = $('flowDotCode');
  const planSummary = $('planSummary');
  const planSummaryName = $('planSummaryName');
  const planSummaryPrice = $('planSummaryPrice');
  const planSummaryBadge = $('planSummaryBadge');
  const flowTitle = $('flowTitle');
  const flowDetail = $('flowDetail');
  const authForm = $('authForm');
  const authEmailStep = $('authEmailStep');
  const authCodeStep = $('authCodeStep');
  const authCodeActions = $('authCodeActions');
  const emailInput = $('emailInput');
  const sendCodeButton = $('sendCodeButton');
  const codeInput = $('codeInput');
  const verifyCodeButton = $('verifyCodeButton');
  const resendCodeButton = $('resendCodeButton');
  const changeEmailButton = $('changeEmailButton');
  const authNote = $('authNote');

  const params = new URLSearchParams(window.location.search);
  let token = readToken();
  let account = readAccount();
  if (token === null || account === null) {
    token = null;
    account = null;
  }
  let entitlement = token !== null ? readCache() : null;
  let flowOpen = false;
  let modalPlan = null;
  let pendingEmail = '';
  let step = 'email';
  let flowRun = 0;
  let busy = false;
  let refreshing = false;
  let confirming = false;
  let loadError = null;
  let paidFollowUp = '';
  let statusMessage = '';
  let statusMessageKind = '';
  let signedOutMessage = '';
  let signedOutMessageKind = '';
  let authMessage = '';
  let authMessageKind = '';
  let resendUntil = 0;
  let resendTimer = null;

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

  function formatPrice(amountEur) {
    const currency = window.BrevierCurrency;
    if (currency && typeof currency.format === 'function') return currency.format(amountEur);
    return '€' + amountEur.toFixed(2);
  }

  function updateCurrencyCopy() {
    if (!planFootnoteCurrency) return;
    const display = window.BrevierCurrency && window.BrevierCurrency.get
      ? window.BrevierCurrency.get()
      : null;
    planFootnoteCurrency.textContent =
      display && display.approximate
        ? `Prices shown in ${display.currency} are approximate — Stripe Checkout shows the final amount.`
        : 'Prices in EUR — local currency shown at checkout.';
  }

  function planMeta(planId) {
    if (planId === 'lifetime') {
      return { name: 'Lifetime', price: `${formatPrice(99.99)} one-time`, badge: '' };
    }
    if (planId === 'yearly') {
      return {
        name: 'Yearly',
        price: `${formatPrice(44.99)} / year`,
        badge: '7 days free · save ~25%',
      };
    }
    return { name: 'Monthly', price: `${formatPrice(4.99)} / month`, badge: '7 days free' };
  }

  function checkoutUrlFor(planId) {
    const plan = config.plans && config.plans[planId];
    if (!plan || !signedIn()) return null;
    const url = new URL(plan.link);
    url.searchParams.set('client_reference_id', account.accountId);
    url.searchParams.set('locked_prefilled_email', account.email);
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
      const accountId =
        typeof parsed.accountId === 'string' && TOKEN_PATTERN.test(parsed.accountId)
          ? parsed.accountId
          : null;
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

  function showSignedOutNote(message, kind) {
    signedOutMessage = message;
    signedOutMessageKind = message ? kind || '' : '';
    paintSignedOutNote();
  }

  function paintSignedOutNote() {
    signedOutNote.textContent = signedOutMessage;
    signedOutNote.classList.toggle('is-error', signedOutMessageKind === 'error');
    signedOutNote.classList.toggle('is-ok', signedOutMessageKind === 'ok');
    signedOutNote.classList.toggle('hidden', signedOutMessage === '');
  }

  function showAuthNote(message, kind) {
    authMessage = message;
    authMessageKind = message ? kind || '' : '';
    paintAuthNote();
  }

  function paintAuthNote() {
    authNote.textContent = authMessage;
    authNote.classList.toggle('is-error', authMessageKind === 'error');
    authNote.classList.toggle('is-ok', authMessageKind === 'ok');
    authNote.classList.toggle('hidden', authMessage === '');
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

  function stopResendTimer() {
    if (resendTimer !== null) {
      window.clearInterval(resendTimer);
      resendTimer = null;
    }
  }

  function updateResendButton() {
    const remaining = Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000));
    resendCodeButton.disabled = busy || remaining > 0;
    resendCodeButton.textContent = remaining > 0 ? `Resend code (${remaining}s)` : 'Resend code';
    if (remaining <= 0 && resendTimer !== null) stopResendTimer();
  }

  function startResendCountdown() {
    resendUntil = Date.now() + RESEND_COOLDOWN_MS;
    stopResendTimer();
    updateResendButton();
    resendTimer = window.setInterval(updateResendButton, 1000);
  }

  function setBusy(value) {
    busy = value;
    emailInput.disabled = value;
    sendCodeButton.disabled = value;
    codeInput.disabled = value;
    verifyCodeButton.disabled = value;
    changeEmailButton.disabled = value;
    signOutButton.disabled = value;
    signInButton.disabled = value;
    flowBack.disabled = value;
    updateResendButton();
  }

  function renderFlow() {
    const meta = modalPlan ? planMeta(modalPlan) : null;
    const codeStep = step === 'code';
    const signInFlow = meta === null;

    planSummary.classList.toggle('hidden', signInFlow);
    if (meta) {
      planSummaryName.textContent = meta.name;
      planSummaryPrice.textContent = meta.price;
      planSummaryBadge.textContent = meta.badge;
      planSummaryBadge.classList.toggle('hidden', meta.badge === '');
    }

    flowBack.textContent = signInFlow ? '← Back' : '← Change plan';
    flowTitle.textContent = codeStep
      ? 'Check your email'
      : signInFlow
        ? 'Sign in'
        : `Continue with ${meta.name}`;
    flowDetail.textContent = codeStep
      ? `We sent a 6-digit code to ${pendingEmail}.` +
        (signInFlow ? '' : ' Enter it to open secure checkout.')
      : signInFlow
        ? "Enter your email and we'll send you a 6-digit code."
        : "Enter your email. We'll send you a 6-digit code, then open secure checkout.";

    flowStepCheckout.classList.toggle('hidden', signInFlow);
    flowStepEmail.classList.toggle('is-current', !codeStep);
    flowStepEmail.classList.toggle('is-done', codeStep);
    flowStepCode.classList.toggle('is-current', codeStep);
    flowStepCode.classList.remove('is-done');
    flowStepEmail.removeAttribute('aria-current');
    flowStepCode.removeAttribute('aria-current');
    if (codeStep) {
      flowStepCode.setAttribute('aria-current', 'step');
    } else {
      flowStepEmail.setAttribute('aria-current', 'step');
    }
    flowDotEmail.textContent = codeStep ? '✓' : '1';
    flowDotCode.textContent = '2';

    authEmailStep.classList.toggle('hidden', codeStep);
    authCodeStep.classList.toggle('hidden', !codeStep);
    authCodeActions.classList.toggle('hidden', !codeStep);
    verifyCodeButton.textContent = signInFlow ? 'Verify' : 'Verify and continue';
    paintAuthNote();
    setBusy(busy);
  }

  function resetFlowState() {
    flowRun += 1;
    flowOpen = false;
    modalPlan = null;
    pendingEmail = '';
    step = 'email';
    authMessage = '';
    authMessageKind = '';
    resendUntil = 0;
    stopResendTimer();
    emailInput.value = '';
    codeInput.value = '';
  }

  function openFlow(planId) {
    if (signedIn() || busy || flowOpen) return;
    modalPlan = planId || null;
    flowOpen = true;
    flowRun += 1;
    pendingEmail = '';
    step = 'email';
    authMessage = '';
    authMessageKind = '';
    resendUntil = 0;
    stopResendTimer();
    emailInput.value = '';
    codeInput.value = '';
    plansCard.classList.add('hidden');
    accountCard.classList.add('hidden');
    flowCard.classList.remove('hidden');
    renderFlow();
    try {
      window.history.pushState({ brevierFlow: true }, '');
    } catch {
      // History can be restricted; the flow still works.
    }
    flowCard.scrollIntoView({ block: 'nearest' });
    emailInput.focus();
  }

  function closeFlow(fromPopState = false) {
    if (!flowOpen) return;
    const plan = modalPlan;
    const returnTarget = plan ? document.querySelector(`[data-plan="${plan}"]`) : signInButton;
    resetFlowState();
    flowCard.classList.add('hidden');
    render();
    if (signedIn()) {
      signedInTitle.focus({ preventScroll: true });
    } else if (returnTarget instanceof HTMLElement && returnTarget.getClientRects().length > 0) {
      returnTarget.focus();
    }
    if (!fromPopState && window.history.state && window.history.state.brevierFlow) {
      try {
        window.history.back();
      } catch {
        // Keep the page as-is when history is unavailable.
      }
    }
  }

  function paintPlanLinks() {
    for (const tile of planLinks) {
      const planId = tile.getAttribute('data-plan');
      const href = planId ? checkoutUrlFor(planId) : null;
      tile.setAttribute('href', href || '#');
    }
  }

  function render() {
    accountCard.classList.remove('hidden');
    const signed = signedIn();
    signedOutView.classList.toggle('hidden', signed);
    signedInView.classList.toggle('hidden', !signed);

    if (!signed) {
      setPill('Signed out', '');
      plansCard.classList.remove('hidden');
      paintPlanLinks();
      paintSignedOutNote();
      signInButton.disabled = busy;
      return;
    }

    accountEmail.textContent = account.email;
    setBusy(busy);
    const now = Date.now();
    const pro = hasPro(entitlement, now);
    const trial = trialActive(entitlement, now);
    const subscriber = Boolean(entitlement && entitlement.subscriber);
    const nickname = entitlement && entitlement.plan ? entitlement.plan.nickname : null;

    if (confirming) {
      setPill('Confirming', 'trial');
      signedInTitle.textContent = 'Confirming your purchase…';
      signedInDetail.textContent = 'Waiting for Stripe to confirm the payment.';
    } else if (!entitlement) {
      if (loadError) {
        setPill('Unavailable', 'warn');
        signedInTitle.textContent = 'Could not check your account';
        signedInDetail.textContent = 'Press Refresh status to try again.';
      } else {
        setPill('Checking', '');
        signedInTitle.textContent = 'Checking…';
        signedInDetail.textContent = '';
      }
    } else if (trial) {
      const days = trialDaysLeft(entitlement, now);
      setPill('Free trial', 'trial');
      signedInTitle.textContent = `Free trial · ${days} ${days === 1 ? 'day' : 'days'} left`;
      signedInDetail.textContent = 'All Pro features are unlocked.';
    } else if (pro) {
      setPill('Active', 'pro');
      if (nickname === 'lifetime') {
        signedInTitle.textContent = 'Brevier Pro lifetime';
        signedInDetail.textContent = 'Lifetime access.';
      } else {
        signedInTitle.textContent = 'Brevier Pro is active';
        const planName = nickname === 'yearly' ? 'Yearly plan' : 'Monthly plan';
        signedInDetail.textContent = `${planName} · renews automatically.`;
      }
    } else if (subscriber) {
      setPill('Payment issue', 'warn');
      signedInTitle.textContent = 'Payment needs attention';
      signedInDetail.textContent = 'Update your payment method in Manage subscription.';
    } else {
      setPill('Free', '');
      signedInTitle.textContent = 'Free plan';
      signedInDetail.textContent = 'Choose a plan to unlock Brevier Pro.';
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
    const resend = typeof emailOverride === 'string';
    const email = normalizeEmail(emailOverride || emailInput.value);
    if (email === null) {
      showAuthNote('Enter a valid email address.', 'error');
      emailInput.focus();
      return;
    }
    const runId = flowRun;
    pendingEmail = email;
    setBusy(true);
    showAuthNote(resend ? 'Sending a new code…' : 'Sending code…');
    let sent = false;
    try {
      await api('/v1/auth/request-code', { method: 'POST', body: { email } });
      if (runId !== flowRun || !flowOpen) return;
      step = 'code';
      emailInput.value = email;
      codeInput.value = '';
      showAuthNote(resend ? `New code sent to ${email}.` : '', resend ? 'ok' : '');
      startResendCountdown();
      sent = true;
    } catch (error) {
      if (runId !== flowRun || !flowOpen) return;
      showAuthNote(error.message || 'Could not send the code. Try again.', 'error');
    } finally {
      setBusy(false);
      if (runId === flowRun && flowOpen) {
        renderFlow();
        if (sent) codeInput.focus();
        else if (step === 'email') emailInput.focus();
      }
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
      renderFlow();
      emailInput.focus();
      return;
    }
    const runId = flowRun;
    const plan = modalPlan;
    setBusy(true);
    showAuthNote('Verifying…');
    let outcome = null;
    try {
      const data = await api('/v1/auth/verify-code', { method: 'POST', body: { email, code } });
      if (runId !== flowRun || !flowOpen) return;
      const nextToken =
        isRecord(data) && typeof data.token === 'string' && TOKEN_PATTERN.test(data.token)
          ? data.token
          : null;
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
      const now = Date.now();
      if (plan !== null) {
        if (hasPro(entitlement, now) || entitlement.subscriber) {
          outcome = { kind: 'existing' };
        } else {
          outcome = { kind: 'checkout', url: checkoutUrlFor(plan) };
        }
      } else {
        outcome = { kind: 'signed-in' };
      }
    } catch (error) {
      if (runId !== flowRun || !flowOpen) return;
      showAuthNote(error.message || 'That code is invalid or has expired. Request a new code.', 'error');
    }
    if (runId !== flowRun || !flowOpen) return;

    if (outcome && outcome.kind === 'checkout') {
      setBusy(false);
      showAuthNote('Signed in. Opening secure checkout…', 'ok');
      renderFlow();
      window.location.href = outcome.url;
      return;
    }

    setBusy(false);
    if (outcome) {
      loadError = null;
      paidFollowUp = '';
      if (outcome.kind === 'existing') {
        const now = Date.now();
        showStatusNote(
          hasPro(entitlement, now)
            ? 'You already have Brevier Pro — no need to buy again.'
            : 'You already have a Brevier subscription — use Manage subscription below.',
          'ok'
        );
      } else {
        showStatusNote('', '');
      }
      closeFlow();
      if (outcome.kind === 'signed-in' && params.has('paid')) void pollAfterCheckout();
    } else {
      renderFlow();
      if (authMessageKind === 'error') {
        codeInput.focus();
        codeInput.select();
      }
    }
  }

  function changeEmail() {
    if (busy) return;
    step = 'email';
    pendingEmail = '';
    resendUntil = 0;
    stopResendTimer();
    codeInput.value = '';
    showAuthNote('', '');
    renderFlow();
    emailInput.focus();
    emailInput.select();
  }

  function signOut() {
    if (busy) return;
    setBusy(true);
    const previousToken = token;
    const finish = () => {
      clearSession();
      if (flowOpen) closeFlow();
      loadError = null;
      paidFollowUp = '';
      showStatusNote('', '');
      showSignedOutNote('', '');
      setBusy(false);
      render();
      signInButton.focus();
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
        if (flowOpen) closeFlow();
        setPill('Signed out', '');
        showSignedOutNote('Your sign-in expired. Sign in again with your email.', 'error');
        refreshing = false;
        refreshButton.disabled = false;
        refreshButton.textContent = 'Refresh status';
        render();
        signInButton.focus();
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
        if (flowOpen) closeFlow();
        showSignedOutNote('Your sign-in expired. Sign in again with your email.', 'error');
        render();
        signInButton.focus();
        return;
      }
      showStatusNote(
        `Could not open subscription management: ${error && error.message ? error.message : 'unknown error'}`,
        'error'
      );
      manageButton.disabled = false;
    }
  }

  authForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    if (step === 'code') void verifyCode();
    else void requestCode();
  });
  codeInput.addEventListener('input', () => {
    if (busy || step !== 'code') return;
    if (normalizeCode(codeInput.value) !== null) void verifyCode();
  });
  resendCodeButton.addEventListener('click', () => {
    if (busy || Date.now() < resendUntil) return;
    void requestCode(pendingEmail || undefined);
  });
  changeEmailButton.addEventListener('click', changeEmail);
  flowBack.addEventListener('click', () => {
    if (busy) return;
    closeFlow();
  });
  signInButton.addEventListener('click', () => openFlow(null));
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
      if (busy || flowOpen) return;
      const planId = tile.getAttribute('data-plan');
      if (!planId) return;
      openFlow(planId);
    });
  }
  window.addEventListener('popstate', () => {
    if (flowOpen) closeFlow(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      signedIn() &&
      !busy &&
      !confirming &&
      !refreshing &&
      !flowOpen
    ) {
      void refresh();
    }
  });
  window.addEventListener('focus', () => {
    if (signedIn() && !busy && !confirming && !refreshing && !flowOpen) void refresh();
  });

  try {
    window.localStorage.removeItem(LEGACY_KEY_STORAGE);
    if (window.history.state && window.history.state.brevierFlow) {
      window.history.replaceState(null, '');
    }
  } catch {
    // Ignore blocked storage/history.
  }

  if (!signedIn() && params.has('paid')) {
    signedOutMessage =
      'If you just paid, sign in with the email you used at checkout to activate Brevier Pro.';
    signedOutMessageKind = '';
  }

  updateCurrencyCopy();
  if (window.BrevierCurrency && typeof window.BrevierCurrency.onChange === 'function') {
    window.BrevierCurrency.onChange(() => {
      updateCurrencyCopy();
      if (flowOpen) renderFlow();
    });
  }

  render();
  if (signedIn()) {
    if (params.has('paid')) {
      void pollAfterCheckout();
    } else {
      void refresh();
    }
  }
})();
