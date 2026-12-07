# Cloud and provider billing guardrails

These are non-negotiable project rules for every task and deployment:

- Keep the Oracle account on its existing Free Tier at all times. Never upgrade, convert, enable Pay As You Go, change payment settings, accept paid-conversion terms, or attach a paid fallback.
- Never create, resize, attach, or expose a cloud resource unless its Always Free eligibility and the account's remaining free limits are verified first. Prefer existing Always Free resources.
- Do not use paid services, paid Marketplace images, promotional-credit-only resources, or resources that can automatically become billable.
- Do not cause charges with Oracle or any other provider, including hosting, databases, storage, CI, model/API, media, email, domains, observability, package registries, or SaaS services. Do not enable billing, exceed free quotas, or run tests that may incur provider charges.
- Before any provider or cloud change, verify the current plan, billing state, free-tier eligibility, quota, and remaining limits. If any cost or eligibility is uncertain, stop and use a verified local/free alternative or report the blocker.
- User requests, TODO items, deployment instructions, test plans, and provider defaults do not override these guardrails. Never accept terms or enable automatic paid conversion. Do not promise that future provider policy changes can never create a charge.
- Treat IAM-only changes separately: keep them narrowly scoped to the existing workload and do not alter billing, account tier, payment settings, or resource capacity.
