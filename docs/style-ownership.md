# Incremental root style ownership (HURU-U12)

The root currently loads ten stylesheets in the order below. These are ordinary Angular component styles, not CSS cascade `@layer`s. Later rules win only when origin, importance and specificity allow it. Do not reorder the files as a cleanup shortcut.

1. `app.component.css`: original structure, typography defaults, forms and page layouts. Generic action colors and geometry overlap subsequent themes.
2. `workspace-theme.css`: workspace cards, hero, navigation and onboarding layout; duplicates generic button radius.
3. `spoken-interview.css`: spoken room structure and transcript presentation.
4. `redesign.css`: staged setup, responsive profile and dock layouts; overlaps button padding at mobile widths.
5. `voice-first.css`: live room, answer/dock control layout and viewport-specific geometry; supplies an earlier call-control focus rule.
6. `interviewer-app.css`: conversation presentation, introduction and entry layout; repeats button color/radius variants.
7. `reference-theme.css`: navigation, compact workspace, tool controls and disclosure rules; repeats generic primary/secondary action colors and hover states.
8. `studio-theme.css`: authoritative root palette and typography tokens, current shell and surface presentation; repeats workspace/login action colors. Earlier files also declare typography, surface, border, accent and secondary tokens.
9. `simple-workspace.css`: focused setup, sessions surface and narrow live-call wrapping. Session-specific high-specificity action variants deliberately remain here.
10. `button-theme.css`: final shared action hierarchy, radius/border/shadow tokens, generic primary/secondary states, disabled treatment, two-tone keyboard focus, touch targets, reduced motion and forced colors.

## Bounded consolidation

Generic primary/secondary action palette states belong to `button-theme.css`. Remove earlier fully dominated declarations only, preserving layout declarations, selector specificity, order, palette and typography. Non-disabled hover and disabled states need separate proof because their selectors differ. Keep page-specific variants and layout rules in their current owners; shared dropdown/calendar styles are owned by `ui-controls`, not this root migration.

All ten files intentionally remain. Removing a whole theme requires broader route and state coverage; this increment does not claim that legacy CSS has disappeared. Future migrations should select one family, prove the cascade, move its ownership, and repeat the same browser fixture.

## Local proof

After a frontend build, run `node tests/style-ownership-browser.mjs before`, make the bounded CSS change, rebuild, then run `node tests/style-ownership-browser.mjs after`. The fixture uses the in-memory Huru server on 4374, blocks external browser requests, forbids devices/synthesis and writes snapshots only under `/private/tmp/styleownership`. It compares settled computed styles for visible actions and controls on today, setup, live text drill and saved report, plus dropdown and calendar dialog states, with hover, focus and disabled samples at 1280, 768 and 320 pixels, with both motion preferences and enlarged root font at 320. JSON equality is a preservation check, not a claim of exhaustive visual or accessibility coverage.

The change removes sixteen dominated rules: four base palette rules, four reference palette rules, seven studio palette rules and one workspace radius rule. Final action values already existed in `button-theme.css`; there is no new CSS API or stylesheet ordering change.

Validation on the coordinated build: all 144 before/after computed-style snapshots match exactly (six viewport/motion combinations, six surfaces, normal/hover/focus/disabled samples). `/private/tmp/styleownership/comparison.json` records equality and zero external requests. `node --check tests/style-ownership-browser.mjs` and `git diff --check` pass. Full application build and integration checks are coordinated by the parent task, avoiding simultaneous writes to `dist`.
