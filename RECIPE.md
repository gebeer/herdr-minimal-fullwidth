# herdr-minimal-fullwidth

A quiet, full-width terminal workspace: numbered space chips at the top, framed terminal panes below, and a small status strip. Desk gives an all-space overview, Yazi browses files for each source terminal, and Review opens a source-pinned native diff review. Persistent attention cards replace duplicate agent toasts.

![herdr-minimal-fullwidth](preview.png)

## What you see

Top to bottom:

1. **44px chrome toolbar**. Scrollable numbered space chips, shortened names and status marks. Remote machines have small labels. Right edge: +, Desk, Yazi, Review, native window controls where needed. No sidebar or normal tab list. Selected chips use raised/background/border theme colors; compact inactive chips show only number/status when crowded.
2. **Full-width work area**, canvas behind 8px padded framed panes. Each terminal has an always-visible top header (30px, shipped `pane`), 1px border/accent focus, 10px radius and 8px gaps, including a lone terminal. Terminal padding [14,12]. Switchable full-width Desk or Yazi replaces this content, not the toolbar/status.
3. **Floating attention cards**, bottom right, 300×40px per row: status dot, space · program; sticky until acknowledged/status change.
4. **30px status**, chrome background and top border: Settings/update dot, Add machine, active machine/branch, urgency counts, machine readiness and palette hint.

Use theme tokens (canvas/chrome/background/raised/accent/muted/dim/border), paper in light appearance and shipped atom-one-dark in dark appearance. Inherit Herdr fonts. Hide the system titlebar; macOS traffic lights [12,16]. Layout settings show `layouts/herdr-minimal-fullwidth.svg`; the root preview is a real inert demo screenshot.

## How it behaves

Working animates a native spinner; blocked/done show colored dots; idle is quiet. Attention cards persist until actual focus/status changes, blocked before done, oldest first. Alt+N and the counter use the same ordering; arrival zooms a split target. Other notifications, including errors/login Copy/actions, remain visible; sounds remain native.

Alt+1…0 selects spaces; right-click opens a Peek of tabs, terminal panes and direct children. Peek creates tabs/panes and offers two-step close. + lists installed agents on that machine, supports digit selection and a machine chooser for New space; unavailable machines cannot create work. Worktree actions must open **pw-worktree**, preserving PW guard/down hooks.

Desk (Ctrl+Shift+D) shows all spaces grouped by machine, Needs you, terminal metadata and four-line snapshots. Snapshot only on open, screen-only, three concurrent reads maximum. Spatial Ctrl+Alt+arrows selects/reveals targets without wrapping; Enter arrives; ×/Ctrl+Alt+X asks then closes. Retain native final-tab/space safety confirmation. Esc/toggle/back restores previous focus or live Yazi. External tab/space navigation exits without restoring stale focus. Close-tab/pane shortcuts dismiss Desk, not its underlying work. Direct child agents remain visible; owned Yazi children do not.

Yazi (Ctrl+Shift+Y) creates a core child lazily **per source terminal**, on its machine, in its live cwd. Warm open targets that browser with `ya emit-to ... cd`; no automatic follow while browsing. Hide preserves it and restores source focus. `q` ends only the browser; reopening recreates. Source/space termination cleans up child lifetime. Ctrl+Shift+W/X hides Yazi instead of killing work; outside Yazi/Desk it closes normally. A slow launch must not steal focus after navigation.

Review captures the source before hiding Yazi, opens/reuses a full Annotator tab pinned to checkout/source agent. Saving line comments never sends. Explicit Review & send confirmation sends saved comments/general note only to that source; no source-tab agent means no recipient. Preserve full upstream Review rather than a placeholder. Branch comparisons can require a base or switching to Uncommitted.

Preserve all layout navigation/creation/zoom/swap shortcuts in `keys.json`; do not replace the person's global or terminal bindings. Scoped bindings must still appear in key hints. See [docs/behavior.md](docs/behavior.md) for the detailed lifecycle contract.

## Built from

- `layouts/herdr-minimal-fullwidth.json`: root row → work column → tabs block, work-area stack, status block. Stack starts on work-body, includes desk-view and a floating attention block. Yazi adds its terminal block dynamically. No initial terminal/session IDs or Files/Changes panels.
- `mods/herdr-minimal-fullwidth`: `props.part` status/attention/desk/peek. `state.js` orders sticky cards; `lib.js` shares discovery/arrival; `desk.js` owns focus/snapshot/close lifecycle; `desk-nav.js` plans geometry and spatial neighbors.
- `mods/herdr-minimal-fullwidth-tabs`: cloned toolbar with space chips and buttons; `props.spaces=true`, `props.panels=[]`. `yazi.js` owns browser lifecycle. Retain `launcher.js`/`review.js` Annotator integration and MIT notice.
- `mods/herdr-minimal-fullwidth-menu`: installed-agent + menu and ready-machine chooser, PW worktree integration.
- `mods/herdr-minimal-fullwidth-toast`: cloned notification rendering with only native agent-attention duplicates filtered.
- `mods/herdr-minimal-fullwidth-pane`: cloned pane header that shows the terminal address first; click copies it.
- `mods/herdr-minimal-fullwidth-pane-menu`: cloned terminal right-click menu (`terminal_menu`) with **Copy pane ID**.
- External full `annotator` and `pw-worktree` are explicit checked dependencies. Do not vendor/fork them here. Compatibility baseline App 0.1.16/core 0.1.21/Annotator 0.2.0; helper integration revision is recorded in README.
- Native gpui-kit/gpui-base/herdr APIs: spaces/panes/agents/terminals/machines/focused/layout/theme/keys/settings/props/shared, focus handles/context bindings, native animation, `nextCommand`, overlays, app `run`, `exec`, `hc`. Commands navigate/zoom/swap/close, create tabs/panes/spaces, select work-area child and persist `layout.set`.
- Programs: Git, hc, Yazi/ya, Annotator helper/updater, pw-runtime; native agent discovery inspects installed launchers. Shipped pane/menu/new-menu fallback/machine-add dialogs, shell/program icons and workspace-chrome assets remain Herdr-owned. Four window-control SVGs are package assets.

## Watch out

Never symlink the canonical layout into app home: `layout.set` writes runtime IDs back into it. Deploy copies with collision checks. Never export `layouts/.state`, shared/view/window/program/machine settings, terminal IDs or private history. No user settings or custom font/theme is required.

Explicit `panels: []` is essential: a fresh `workspace.panels` otherwise defaults to Files/Changes buttons with no backing panels. Keep that choice layout-local. Names must be namespaced consistently across folders, layout refs, commands, overlays, assets, labels and tests. Keep Annotator's integration state shared with its own mod. Do not sweep previous layout browsers.

Mods execute real programs, can read terminal content and change worktrees. Review updates/network/AI features retain upstream security boundaries. Do not auto-send feedback, post to GitHub or bypass permissions. Test using inert OSC terminals, private helper state, an isolated core/display and disposable repos, never a real agent/site/display. No strict DDS acknowledgement or multi-window coordination is part of this layout.

## Done when

- Copy installation preserves unrelated keys, backs them up and refuses collisions/conflicts/incomplete dependencies/symlinks; canonical source stays clean when the deployed layout mutates.
- All six mods pass `herdr-app check` in a private environment and render without errors; startup shows no stale terminal or spurious Files/Changes buttons.
- A real isolated session exercises shell/agent source browsers, mixed cwd/reuse, hiding/focus, Desk return, safe close, q/recreate, child filtering/lifetime and slow-launch navigation.
- Inert working/blocked/done/idle terminals render correctly; sticky attention survives native duplicate suppression while other notifications remain usable; Desk snapshots/navigation/confirmed close operate.
- Review opens from terminal/Yazi, reuses its tab, saves a line comment without sending, and explicitly delivers comment/general note only to a disposable source. A shell-only source has no recipient.
- PW create/open/remove invokes real guard/down on disposable checkouts; return to `main` works. Report separately anything not exercised (physical inputs, remote platforms, opted-in DDEV provisioning), never claim it passed.
