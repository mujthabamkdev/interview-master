# Role-content reference check — December 8, 2026

All **15 distinct HTTPS references** in `shared/role-packs.ts` returned HTTP 200 on December 8, 2026. A public, unauthenticated GET followed redirects and inspected the final URL, page title and relevant topic text. This verifies reachability and source identity on that date. It does not establish factual approval of the 51 authored prompts, rubric calibration, equivalent unseen depth or permission to reuse third-party material.

## Checked references

- [Angular signals overview](https://angular.dev/guide/signals): Angular documentation, showing version 22. The page covers signal state and computed values.
- [Microsoft technical interviewing](https://careers.microsoft.com/v2/global/en/hiring-tips/technical-interviewing): official Microsoft Careers guidance for technical interviews, including problem solving and testing.
- [Playwright best practices](https://playwright.dev/docs/best-practices) and [test retries](https://playwright.dev/docs/test-retries): official documentation for observable behavior, isolated tests and retry/flakiness handling. These are moving documentation pages; no historical version is inferred.
- [Google SRE handling overload](https://sre.google/sre-book/handling-overload/): book chapter 21, including admission control and retry behavior. Its HTML title names client-side throttling; the body identifies the expected overload chapter.
- [Google SRE canarying releases](https://sre.google/workbook/canarying-releases/): workbook chapter 16, covering canary evaluation and release safety.
- [Atlassian engineering interview guide](https://www.atlassian.com/company/careers/resources/interviewing/engineering): official employer guidance, including technical decisions and trade-offs. It does not establish another employer's process.
- [GOV.UK measuring success](https://www.gov.uk/service-manual/measuring-success) and [learning about users and their needs](https://www.gov.uk/service-manual/user-research/start-by-learning-user-needs): the intended Service Manual measurement index and user-research guide. The measurement index links to further guidance; this check does not validate every linked page.
- [NIST/SEMATECH statistical methods handbook](https://www.itl.nist.gov/div898/handbook/): the intended handbook index. The outer page is a frames landing page; chapter-level experimental-design guidance still needs review.
- [OPM structured interviews](https://www.opm.gov/policy-data-oversight/assessment-and-selection/structured-interviews/): official structured-interview guidance on job-related competencies and consistent assessment.
- [PostgreSQL transactions](https://www.postgresql.org/docs/current/tutorial-transactions.html) and [Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html): both `/current/` references identify **PostgreSQL 19**, sections 3.4 and 14.1 respectively. Their moving alias is not a pinned content version.
- [RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110): redirects to the RFC Editor's [canonical RFC information page](https://www.rfc-editor.org/info/rfc9110/), which identifies RFC 9110 and provides the HTTP semantics text.
- [W3C modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/): the intended WAI-ARIA Authoring Practices pattern, including dialog keyboard and focus behavior.

## Remaining review

The pack-level review checklist remains incomplete. `sourceLinksVerified` is part of that unfinished content-review record and is not promoted by this repository check. A qualified reviewer must still inspect the exact supporting sections, resolve any moving-version mismatch, assess original-prompt accuracy/fairness/anchors, and check applicable rights and attribution for any reused material. The repository's Apache-2.0 declaration does not determine the license of a referenced site. No external reviewer was contacted, and no source body is added to the repository.

CR-05 and HURU-F05 remain open. Recheck references when accepting or revising a pack; this dated result is not a continuing availability guarantee.
