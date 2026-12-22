# Validation evidence

**2026-12-22:** Annotator was replaced by `mods/herdr-minimal-fullwidth-review`. All README tests passed again (Herdr App 0.1.21, Node 24, headless Weston), including install into a scratch home with real Review open/reuse/comment/send from terminal and Yazi. The Annotator-specific notes below describe the original extraction.

Baseline: Herdr App 0.1.16, core 0.1.21, Annotator 0.2.0, Linux, Node 26.13.1. All commands below passed during extraction; no live app/config/core was used as a test target.

| Check | Evidence |
|---|---|
| `node tests/install.test.mjs` | Actual installer, copy-not-link deployment; canonical template unchanged after deployed layout mutation; unrelated keys preserved and backed up; layout section merged; conflicting/malformed keys, collisions/symlinks, source/app-home overlap and missing dependencies refused before copying |
| `node mods/herdr-minimal-fullwidth/state.test.mjs` | Retained sticky-card/order/name/snapshot checks |
| `node mods/herdr-minimal-fullwidth/desk.test.mjs` | Retained Desk focus/return, snapshot concurrency/failure/staleness, discovery, geometry/navigation/scrolling/close checks |
| `node --test mods/herdr-minimal-fullwidth-tabs/review.test.mjs` | Seven retained launcher tests, including local/remote ID qualification, reuse/failures and explicit Yazi source focus |
| `node mods/herdr-minimal-fullwidth-menu/main.test.mjs` | Retained installed-agent selection, machine readiness and PW menu targeting checks |
| `node mods/herdr-minimal-fullwidth-tabs/yazi.test.mjs` | Actual package installed into clean scratch HOME/app/core/XDG state; all four production mods passed native `herdr-app check`; startup work-body/no stale Yazi block; no Files/Changes buttons; native frame; real shell + idle Pi browsers, mixed cwd/reuse/DDS, hide/source focus, child filtering, Desk safe-close/Yazi return, q/recreate, owner/space lifetime |
| Same real E2E, `tests/parity.mjs` | Real OSC idle/working/blocked/done terminals; native all-space Desk snapshots, spatial/arrival/zoom/two-step split-close callbacks; installed-agent menu/machine chooser; real Review from terminal and Yazi, tab reuse, saved line comment without auto-send, explicit line-comment + general-note delivery only to disposable source; shell-only review has no target; PW new/open/remove through actual menu callbacks, with real `pw-runtime guard` and `down` success in order on disposable ordinary Git checkout; delayed real Yazi launch does not steal subsequent navigation; switch back to main |
| `node mods/herdr-minimal-fullwidth-toast/main.test.mjs` | Native blocked/done attention duplicates suppressed while sticky cards remain/clear on focus; info/error/login notices and action props retained; login Copy control rendered |

The new native parity hooks are injected only into deployed throwaway copies to invoke the same real View callbacks and observe host/helper results. No new mock host, model calls, real agent messages, GitHub posting or real-site operations. Existing old focused unit harnesses remain as inherited checks. New external helper state, cached updater check, app data and reviews live in private test HOME/XDG paths. Dependency installations are read-only inputs. Tests do not set XDG_DATA_HOME and never invoke Claude.

Weston was absent from PATH. A distro Weston package was downloaded/extracted into temporary storage for an isolated headless compositor; no system installation, sudo or user's display was used. Each E2E stopped only its own window/core/compositor.

## Rendered output inspected

- Root `preview.png`: real 1280×800 dark inert demo, framed lone terminal, all four statuses, attention cards, toolbar/status; no personal terminal contents.
- `layouts/herdr-minimal-fullwidth.svg`: bundled static settings preview, referenced by canonical layout.
- `/tmp/hmf-desk.png`: real dark overview, Needs you, all four statuses, snapshots/selection.
- `/tmp/hmf-review.png`: real native Annotator full-width diff in the layout.
- `/tmp/hmf-new-machine-menu.png`: real ready-machine chooser.
- `/tmp/yazi-per-terminal-e2e.png`: real Yazi full-width view.
- `/tmp/herdr-minimal-fullwidth-toast-{blocked,done,info,error,login}-e2e.png`: native toast/attention frames (light appearance exercised separately).

App statuses ended with `errors: []`. The log may include software-renderer/Mesa diagnostics from the headless display; these did not produce a mod error or failed assertion.

## Explicit limits

- Physical pointer/key event injection was **not** performed. Desk/menu/Review callback paths and native context-binding definitions were exercised; actual compositor key delivery remains a manual check. Compact/crowded chips and all Peek interactions are retained, not exhaustively driven in the new E2E.
- No real SSH machine was contacted. Remote qualification/routing has retained focused tests, not real remote parity proof. macOS traffic lights/Windows controls, physical GPU output and multi-window behavior were not exercised.
- PW hooks executed the real CLI's **non-opted-in no-op** path in disposable repos. Opted-in ProcessWire/DDEV database/files/runtime provisioning/removal was not exercised; it belongs to the external pw-runtime dependency. No real site/runtime was touched.
- Optional Annotator GitHub/AI/update-install flows were not exercised. The fixture used a fresh cached upstream update check, no network posting. A fresh Branch comparison required selecting Uncommitted because the fixture had no default base; the real source-pinned comment/send path then passed.
- Preserved native nuance: closing a last pane from Desk can open Herdr's extra tab/space confirmation after the custom two-step confirmation. This was observed, not “fixed” during extraction.
- Installation into the user's app home, switching their real layout, commits, remotes, pushes and publication were intentionally not performed.

## Export audit

Canonical JSON contains no runtime terminal IDs/Yazi block, shared state or personal settings. Four custom families, relative imports/assets/commands and namespace changes were checked; `review.js` still byte-matches its original upstream integration copy. No generated declarations/jsconfig, machine state, credentials, private review data, absolute personal home paths or unrelated history are included. Root licensing retains Apache-2.0 clone attribution and the Annotator MIT notice. The original config tree still has only its pre-existing layout modification.
