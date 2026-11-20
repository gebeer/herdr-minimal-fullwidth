# Behavior contract

The package preserves the extracted layout, not just its initial picture.

## Workspace and navigation

- Root row → work column → 44px toolbar, work-area stack, 30px status. No normal sidebar/tab list. Active space chips show names shortened to 15 characters, index/status, with machine labels between remote groups. Crowded inactive chips collapse to index/status. Alt+1…0 selects the first ten; wheel over the bar changes tabs. Right-click a chip opens Peek.
- Work-body has 8px padding/gap. Shipped `pane` headers are always visible at the top, 30px high, including lone panes; cards have radius 10, 1px border/accent focus, gap 8. Terminal padding is 14px vertical/12px horizontal. Canvas background; paper light / atom-one-dark dark; no system titlebar, macOS lights at [12,16]. Shipped defaults supply fonts/theme/assets.
- Status: Settings/update dot, Add machine, current machine/branch, attention counter, machine readiness dots, palette shortcut. The machine-aware + menu lists only installed agents on the active machine, caches the previous list while checking, supports numeric selection and lets New space choose a ready machine. Offline/loading machines remain visible but cannot create spaces. PW new/open/remove actions retain the external `pw-worktree` integration, not a standard worktree fallback.
- Arrival from Peek/Desk/attention focuses the right terminal/agent and zooms its pane if its tab has multiple panes. Ctrl+Shift+Z unzooms. Pane-less agents use native agent focus. Direct live child terminals appear in their parent's tab; owned Yazi children are excluded.

## Attention and notifications

Working spins; blocked/done get their status color dot; idle has no urgency mark. Floating cards are sticky, not timed: they remain until the agent is really focused or changes status/disappears. Cards show space · program. Blocked precedes done, oldest change first; card order, counter and Alt+N use that order. They hide during Desk. A card click is not optimistically deleted before native focus arrives.

The layout's toast mod suppresses only native attention notifications carrying an `agent.focus` action with a terminal argument. Other info/error/login notifications retain native-style rendering, actions and login Copy control. Sounds are unchanged. This does not suppress real errors just because they mention agents.

## Desk and Peek

Desk groups every space by machine, then tabs, terminal panes and direct children, with a Needs you strip ordered like attention. Cards show program, cwd, branch/title, status and up to four text lines. Active space and selected target have distinct accent outlines. Mod-only tabs have a clickable heading, not a fake terminal snapshot.

- Snapshots: once per opening, screen-only `hc read --lines 0`, at most three in flight, never scrollback/live streams. Metadata remains live; reopen for new screen text. Unavailable machines keep cards/groups but unavailable snapshots. Late results cannot replace the next opening's snapshots.
- Ctrl+Alt+arrows selects a spatial neighbor without wrapping, reveals it by scrolling, and cancels close confirmation. Enter arrives; clicks arrive directly. Wheel and thumb scroll; resizing replans targets. Needs you and mod-only tab targets participate. Bindings use native `WorkspaceDesk` context, not global overrides.
- × or Ctrl+Alt+X asks “Close?”, then repeats to close. Escape/arrows cancel. Native final-tab/space confirmation can still appear; it is not bypassed. Pane-less children are killed directly; pane closes use Herdr's normal hangup/cleanup.
- Esc, toggle or Back to work restores the exact previous terminal/Yazi if alive. Changing tab/space elsewhere exits Desk without restoring stale focus. Ctrl+Shift+W/X only dismiss it.

Peek is a two-column popup per space. Each tab shows terminal/child cards and + Tab / + Pane choices (terminal or an installed agent on that machine). It takes blocked/done snapshots once on opening. Terminal/tab × controls require a second click. Clicking arrives/zooms. Creating a pane uses that tab's last pane; new tabs start in that space.

## Yazi lifecycle

- Lazy browser **per source terminal**, not space/cwd. First open uses that terminal's live cwd, even in mixed-cwd splits, and its machine. A core parent relationship owns lifetime. Labels and mod folder names are package-namespaced so the previous personal layout can coexist without adopting its sessions.
- Warm open uses the same browser and `ya emit-to <client> cd <source's current cwd>`. No automatic cwd following during browsing, no strict DDS acknowledgement, no multi-window coordination/prewarming.
- Hide preserves the browser and restores source focus. Changing tab/space preserves browsers and returns the view to work-body. `q` exits only the browser; next open recreates it. Browser creation is idempotent while opening; a completed slow launch cannot take over after pane/tab/space/view navigation.
- Ctrl+Shift+W/X hides visible Yazi rather than closing the underlying source. In Desk it only dismisses Desk. Otherwise normal tab/pane close applies.
- Closing a source ends its browser through core parent lifetime; closing a space ends its sources' browsers. Parking a pane, switching layouts or closing the window does not end the core parent. Finish browser transfers before closing the source.
- Restart/hot reload returns to terminals; a later toggle rediscovers surviving owned browsers. Old legacy per-space browsers are neither adopted nor swept. Source templates contain no live terminal IDs; installed layout copies may acquire them via `layout.set`.

## Review and PW boundaries

Review opens/reuses a full Annotator tab for checkout and source session. Opening from Yazi captures the underlying source pane before hiding it because native focus updates lag. Source pinning never picks an agent in another tab. No source-tab agent means no sending. Annotator supports Uncommitted/Last commit/Branch; a fresh Branch comparison may require selecting an available base or Uncommitted.

Select a diff line/range, write feedback, Ctrl+Enter saves. Saving never sends. Review & send opens a confirmation with the destination and optional general note; Send review delivers only there. Blocked permission/question states are not bypassed. Full Annotator installation is a prerequisite, not a copied mod-only approximation. Optional GitHub/AI/update features retain upstream behavior.

PW actions execute real `pw-runtime guard` after creation and `pw-runtime down` before removal. The latter must succeed before closing/removing work. Outside opted-in worktrees they are intentional no-ops; missing runtime on a remote machine is handled by the dependency's existing behavior. Real ProcessWire/DDEV runtime provisioning belongs to pw-runtime, not this layout.
