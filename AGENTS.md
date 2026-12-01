# Project rules

- Keep Xevek lookup validation, phone matching and response allowlists in its function-local module with rule tests; the handler must only SELECT orders and items and never expose unrelated customer or payment data.
- Xevek consent routes use a separate consent store and a strict response allowlist; only consent opt-out may write, never order lookups, to isolate marketing changes from sales data.
- Keep WhatsApp normalization and mutation rules in the shared function module consumed by the web consent function and Xevek; preserve real E.164 digits and use ninth-digit aliases only for Brazilian matching.
- Browser consent writes go through marketing-consent; account preferences require a confirmed session, include consents linked to its verified email, and reject conflicting consent owners even for phones in editable metadata or own orders.
- Use one service-only transaction to save public GymRats/newsletter submissions together with explicit consent; unchecked submissions must not grant or overwrite consent.

- Keep GymRats competition dates, prize allocations and discount conditions in the shared competition data module, consumed by both competition pages and covered by rule tests, so the signup and confirmation pages remain consistent.
- Use libphonenumber-js in the shared GymRats phone utility for country options, national formatting and E.164 serialization, so dialing rules and saved contact numbers stay consistent across countries.
- Keep campaign dates, clothing eligibility, group-first pair pricing, coupon exclusivity and installment eligibility in the shared campaign module used by storefront and checkout, with rule tests, so displayed and charged totals agree.
- Link-only campaign windows use server-signed tokens scoped to their shared expiry; renew stale browser tokens and never authorize payment discounts through visual preview parameters.
- Heading/body utilities must reference global typography tokens, and original licensed fonts must be loaded from asset pointers rather than silently substituted, so campaign styles preserve brand typography.
- Keep Meta browser measurement in the shared pixel module gated by advertising consent, with stable event IDs and paid-order verification before Purchase, so customer identifiers stay out and conversions are not duplicated.
- Normalize coupon email lists in the shared campaign module; reserve coupon uses through service-only row-locked transactions before payment and retain uncertain provider requests, so total and per-email limits cannot be bypassed by simultaneous purchases.
