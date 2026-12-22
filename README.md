# herdr-minimal-fullwidth

A sidebar-free Herdr layout: space chips above full-width, framed terminals; **Desk**, per-terminal **Yazi**, source-pinned **Review**, sticky attention cards and ProcessWire-aware worktree actions. Extracted from a working personal layout, not a replacement implementation.

![herdr-minimal-fullwidth](preview.png)

## Requirements

Observed compatibility: **Herdr App 0.1.16**, **herdr-core 0.1.21**, **Herdr Annotator 0.2.0**. These are tested baselines, not invented minimum versions. Linux was exercised; macOS/Windows-specific rendering and remote machines were not exercised in this extraction.

Install separately, before installing this layout:

- [Herdr App and core](https://herdr.dev), Git, Node.js (installer/tests), Python 3.
- **Yazi and matching `ya`**, on each machine where you browse.
- **[Herdr Annotator](https://github.com/jakub-tucek/herdr-annotator)**: complete installation, including the Rust helper, mod, updater and installation receipt. Its documented `python3 scripts/install.py` installation **without `--layout`** preserves your current layout. Building it needs Rust. `gh` authentication is only needed for its GitHub features; AI runner features are optional. Copying only `mods/annotator` is insufficient.
- **[pw-runtime](https://github.com/gebeer/pw-runtime)** and its **`pw-worktree`** mod. Follow that project's README. Its `./install.sh` also installs agent skill links and, when Herdr is set up, links the worktree mod; review those effects before running it. For a non-default app home, deploy its `herdr/pw-worktree` to that home's `mods/pw-worktree` explicitly. Do not replace it with Herdr's standard worktree mod: it adds `pw-runtime guard` on creation and `pw-runtime down` before removal. Those calls intentionally do nothing outside opted-in PW worktrees.

The installer checks local prerequisites and refuses incomplete installations. Remote prerequisites are your responsibility; upstream error handling remains in place. No independent dependencies are vendored here. Shipped Herdr mods, icons, fonts and themes come from Herdr itself.

## Install — copies, never symlinks

Read [RECIPE.md](RECIPE.md), the code and [security notes](#security-and-limits) first. Keep this checkout **outside** Herdr's app home.

```sh
# Default destination: ~/.config/herdr-app
node scripts/install.mjs
# Or use the home where you installed both dependencies:
HERDR_APP_HOME=/path/to/herdr-home node scripts/install.mjs
```

This copies the layout, its settings preview and six namespaced mods. It merges **only** the `layout:herdr-minimal-fullwidth` shortcut section; unrelated global, terminal and other-layout keys remain intact. Existing keys get a timestamped backup. An existing package filename/mod, malformed keys, symlinked destination or conflicting binding is refused **before copying**. It never installs dependencies, switches layouts or restarts anything. Resolve a key conflict explicitly; there is no force flag. Keep a backup before updates; an I/O failure can leave partial copies to remove before retrying.

When you approve switching, in your intended app home:

```sh
herdr-app do layout.switch --name herdr-minimal-fullwidth
# Back to Herdr's normal interface:
herdr-app do layout.switch --name main
```

Prefix those commands with `HERDR_APP_HOME=...` for a non-default home. Do not run them against someone else's window.

**Why copies?** Yazi uses `layout.set`, which saves live structure and terminal IDs into the installed layout. The canonical template in this repository has no terminal IDs and starts on `work-body`. A symlink would let normal browsing dirty the public source. Panel choice is explicitly `panels: []` in this layout, not inherited from hidden global onboarding state; no broken Files/Changes buttons appear in a fresh home.

### Update / remove / rollback

Switch to `main` first. Back up `keys.json` and these installed copies outside app home:

- `layouts/herdr-minimal-fullwidth.json` and `.svg`
- `mods/herdr-minimal-fullwidth`, `mods/herdr-minimal-fullwidth-tabs`, `mods/herdr-minimal-fullwidth-menu`, `mods/herdr-minimal-fullwidth-toast`, `mods/herdr-minimal-fullwidth-pane`, `mods/herdr-minimal-fullwidth-pane-menu`

Move only those copies out, then rerun the installer from the updated checkout. Identical existing bindings are accepted; changed bindings require an explicit merge. Never move/remove dependency mods or shipped assets. Herdr's `layouts/.state/` is app-owned click state, not package source; don't edit it.

To uninstall, switch to `main`, remove the same package copies and only this layout's section in `keys.json`. Restore backed-up copies to roll back. Restore a full keys backup only if no unrelated keys have changed since; otherwise merge just this section. Hidden Yazi browsers live with their source terminals, not the window/layout: use `q` inside them before removal if you want them stopped. Never sweep other terminals.

## Everyday controls

| Control | Action |
|---|---|
| Click the ID in a pane header / right-click → Copy pane ID | Copy the terminal address (`t9c`) for `hc read` / `hc send` |
| Alt+1…0 | Select space 1…10 |
| Right-click space chip | Peek tabs, terminals, direct children; add tab/pane |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Alt+H/J/K/L; Alt+Left/Right | Move between panes |
| Alt+Shift+H/J/K/L | Swap panes |
| Alt+Up/Down | Previous / next agent |
| Ctrl+Shift+Z | Toggle pane zoom; arrival zooms a split target |
| Ctrl+Shift+D | Desk; Esc returns to previous terminal/Yazi |
| Ctrl+Alt+arrows in Desk | Spatial selection; Enter arrives |
| Ctrl+Alt+X in Desk / × | Ask to close, repeat to close (native last-tab/space safety prompts still apply) |
| Ctrl+Shift+Y | Open/hide the focused source's Yazi |
| Ctrl+Shift+W / X | Hide visible Yazi or dismiss Desk; otherwise close tab/pane |
| Alt+N / attention counter | Next blocked/done agent, blocked first, oldest first |
| Review | Open/reuse source-pinned Annotator tab |
| + | Installed agents, machine chooser, PW-aware worktree new/open/remove |

The complete mergeable fragment is [keys.json](keys.json), including palette/settings, tab/space creation, splits, tab selection and renaming. Terminal-specific personal bindings take precedence over layout bindings; inspect yours if a shortcut does not fire. Key hints now check this layout's section before global bindings.

[Behavior details](docs/behavior.md) cover status, snapshot, focus and lifecycle rules. [RECIPE.md](RECIPE.md) describes rebuilding the layout.

## Security and limits

Mods are trusted JavaScript, not sandboxed plugins: these run programs (`hc`, `ya`, Git, Annotator and PW helpers), inspect live terminal metadata and read terminal screen text for Peek/Desk. Native overlays can create/end terminals, spaces and worktrees. Yazi can operate on real files. Closing its source interrupts browser operations.

Review explicitly captures the underlying terminal before hiding Yazi. Saving comments never sends them. Review & send requires confirmation and targets that source session; with no agent in the source tab, there is no recipient. Annotator's GitHub actions, update checks and optional AI features have their own network/security behavior; no automatic GitHub posting or model tasks are added here. Desk snapshots are local to the mod's memory, screen-only, once per opening, with at most three reads in flight; Peek takes blocked/done snapshots once per popup. Review storage belongs to Annotator, not this repository.

Browsers are one per source terminal, created lazily, routed to its machine, and ended with its core parent. Reopening targets the source's current cwd; hidden browsing does **not** auto-follow it. A slow launch cannot take over after navigation. No strict DDS acknowledgement, prewarming or multi-window coordination is introduced. Cloned UI does not automatically inherit future Herdr changes.

Toolbar `launcher.js`/`review.js` are retained MIT integration helpers from Annotator **0.2.0**, integration revision `34db7684bffca2ec74271e97ac8dc66130d9a846`; launcher accepts captured focus for Yazi. Updating Annotator does not update these copies: compare them during upgrades.

## Validate

No npm install or dependencies for the test runner:

```sh
node tests/install.test.mjs
node mods/herdr-minimal-fullwidth/state.test.mjs
node mods/herdr-minimal-fullwidth/desk.test.mjs
node --test mods/herdr-minimal-fullwidth-tabs/review.test.mjs
node mods/herdr-minimal-fullwidth-menu/main.test.mjs
node mods/herdr-minimal-fullwidth-tabs/yazi.test.mjs
node mods/herdr-minimal-fullwidth-toast/main.test.mjs
```

The real E2Es require Linux, Node, headless **Weston**, `herdr-app`, `hc`, Python 3, `pi`, `yazi`, `ya`, and the installed external dependencies above. `HERDR_TEST_DEPENDENCIES=/path/to/app-home` selects read-only dependency mod inputs (default `~/.config/herdr-app`). Tests make a private HOME, app home, core session and XDG runtime/config/cache/state directories; do not set XDG_DATA_HOME or use the real display. Pi is started idle with no task/model call; review delivery uses disposable OSC terminals, never real agents. Only test-owned processes are stopped. Old focused unit tests are retained; new deployment/parity checks use real files/native host APIs, not a new mock framework.

`tests/parity.mjs` adds callback/observation hooks **only to deployed scratch copies**, and delays a real Yazi launch to test navigation races. This exercises genuine View methods and helper/core execution, not physical key/pointer input. The canonical source is not instrumented. Screenshots/logs remain under `/tmp`; `HERDR_TEST_PREVIEW=/absolute/preview.png` optionally exports the inert demo frame. See [VALIDATION.md](VALIDATION.md) for exact evidence and untested areas.

Apache-2.0; retained third-party code and MIT helper notice are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
