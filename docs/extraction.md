# Source inventory and extraction decisions

The original app home is a read-only reference; no live files or runtime sessions are package source.

| Original family | Package | Retained files |
|---|---|---|
| workspaces | herdr-minimal-fullwidth | main, lib, state, desk, desk-nav; state/desk tests |
| yazi-tabs | herdr-minimal-fullwidth-tabs | main, yazi, launcher, review; Yazi/review tests; four window SVGs; MIT notice |
| workspace-new-menu | herdr-minimal-fullwidth-menu | main, manifest, existing tests |
| workspace-toast | herdr-minimal-fullwidth-toast | main, manifest, existing real E2E |
| layouts/workspaces.json | layouts/herdr-minimal-fullwidth.json | Same structure/look, except transient Yazi block removed, work-body selected, no-panel choice explicit and preview added |
| keys.json | keys.json | All original global navigation/UI actions plus this layout's overrides, merged into one layout-scoped fragment; no personal terminal editing/paste preferences or other layouts |

Every custom mod/command/asset/overlay target was renamed consistently. Desk shared state and Yazi ownership/client/legacy labels are package-namespaced. Existing personal browsers are neither adopted nor killed, so installing alongside the old layout is safe. Imported Annotator helpers and `annotator.*` integration keys intentionally retain their upstream names. Herdr's installed-agent/panel caches remain upstream keys, but `props.panels=[]` takes precedence for this layout.

Only functional portability changes:

1. Remove session-specific Yazi terminal binding and active view from canonical layout.
2. Make the current no-panels choice explicit in the toolbar props; honor that before shared defaults.
3. Read layout-scoped shortcut hints before global hints.
4. Deploy copies with explicit collision/dependency/key checks; never link canonical runtime-mutable templates.

No navigation, attention, Desk snapshot policy, Review/source pinning, PW actions, Yazi DDS/lifetime/race logic or native safety prompt was replaced. Existing unit tests were adapted by renaming and sanitizing demo machine names. New tests cover actual deployment and the real isolated session; test-only instrumentation is outside production code.

Excluded: generated `.d.ts`/jsconfig, settings/telemetry preferences, shared/view/seen/window/machine/program data, layout click state, legacy yazi layout/art, personal terminal preferences, custom fonts/themes, unchanged external Annotator/PW software. The atom-one-dark theme is supplied by Herdr, not a custom package asset.

See README for full dependency installations and THIRD_PARTY_NOTICES for upstream attribution. Runtime `.state` and installed layout mutations never belong in this repository.
