/*
 * Brevier Pro billing configuration for the static website.
 * Keep in sync with src/shared/billing.ts, then run `npm run billing:check`.
 */
(function () {
  'use strict';
  window.BREVIER_BILLING = {
    apiOrigin: 'https://brevier-api.brevier-payments.workers.dev',
    accountUrl: 'https://konstbet.github.io/brevier-site/account/',
    plans: {
      monthly: {
        price: 4.99,
        trialDays: 7,
        link: 'https://buy.stripe.com/cNicMZf8u0yi5LofNJ0RG00',
      },
      yearly: {
        price: 44.99,
        trialDays: 7,
        link: 'https://buy.stripe.com/7sYfZb2lI3Kub5I6d90RG01',
      },
      lifetime: {
        price: 99.99,
        trialDays: 0,
        link: 'https://buy.stripe.com/eVqcMZ6BYep8a1E30X0RG02',
      },
    },
  };
})();
