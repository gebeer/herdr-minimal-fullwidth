// Derived from Herdr's new-menu (Apache-2.0); modified for this package. See THIRD_PARTY_NOTICES.md.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, spaces, machines, panes, knownAgents, run, exec, openOverlay, closeOverlay, props, window, keys, shared, setShared, appHome, readTextFile } from "herdr";

// The last agents each machine reported, shown at once while knownAgents() checks again.
const KNOWN = "new-menu.agents";

function shortcut(name) {
  const k = keys().find(b => b.section === `layout:${shared("layout")}` && b.action === name)
    ?? keys().find(b => b.section === "global" && b.action === name);
  if (!k?.keys.trim()) return "";
  const mac = window()?.platform === "macos";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd" };
  return k.keys.trim().split(/\s+/).map(stroke => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") { key = "-"; parts.pop(); }
    const held = new Set(parts.map(m => alias[m.toLowerCase()] ?? m.toLowerCase()));
    if (/^[A-Z]$/.test(key)) held.add("shift");
    const label = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1).toLowerCase();
    return [...Object.keys(names).filter(m => held.has(m)).map(m => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

export default class NewMenu extends View {
  init(_props, cx) {
    const machine = spaces().find(s => s.active)?.machine;
    const where = machine ?? "";
    this.agents = shared(KNOWN)?.[where] ?? [];
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async cx => {
      try {
        this.agents = await knownAgents({ on: machine });
        setShared(KNOWN, { ...shared(KNOWN), [where]: this.agents });
      }
      catch { this.failed = true; }
      this.checked = true;
      cx.notify();
    });
    // pw-worktree is optional; rows wait for this so a quick click can't skip its guard.
    cx.spawn(async cx => {
      try { await readTextFile(`${appHome()}/mods/pw-worktree/mod.json`); this.worktreeMod = "pw-worktree"; }
      catch { this.worktreeMod = "worktree"; }
      cx.notify();
    });
    // "Remove worktree…" is live only in a linked worktree, as in Herdr's space menu:
    // the space's first terminal's folder, else where the space was made.
    const space = spaces().find(s => s.active);
    const tabs = new Set((space?.tabs ?? []).map(t => t.id));
    const folder = space && (panes().find(p => tabs.has(p.tab) && p.cwd)?.cwd || space.folder);
    if (folder) cx.spawn(async cx => {
      try {
        const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: folder, on: machine });
        const [top, common] = r.stdout.trim().split("\n");
        this.linked = r.code === 0 && common !== `${top}/.git`;
      } catch {}
      cx.notify();
    });
  }
  row(id, icon, name, action, hint = "", enabled = true, close = true) {
    const t = theme();
    return h_flex().id(id).h(31).px(9).gap(10).rounded(7).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.hover(s => s.bg(t.selected)))
      .on_click((_e, cx) => { if (enabled) { if (close) closeOverlay(props().overlay); action(); cx.notify(); } })
      .child(icon).child(div().flex_1().child(name)).child(div().text_size(11).text_color(t.dim).child(hint));
  }
  chooseMachine() {
    this.choosing = true;
    this.machine = spaces().find(s => s.active)?.machine ?? null;
  }
  createSpace(machine) {
    // Recheck at activation: a connection may have dropped since the row was drawn.
    if (!machines().some(m => m.name === machine && m.layout === "ready")) return;
    closeOverlay(props().overlay);
    run("space.new", { machine: machine ?? "" });
  }
  machineMenu() {
    const t = theme(), list = machines();
    const ready = list.filter(m => m.layout === "ready");
    const current = spaces().find(s => s.active)?.machine ?? null;
    return v_flex().id("machine-menu").track_focus(this.handle).w_full().min_h(0)
      .h(Math.min(491, 72 + list.length * 31)).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        if (e.key === "left" || e.key === "backspace") this.choosing = false;
        else if (e.key === "enter" && ready.length) this.createSpace(this.machine);
        else if ((e.key === "up" || e.key === "down") && ready.length) {
          const at = ready.findIndex(m => m.name === this.machine);
          const next = e.key === "down" ? at + 1 : (at < 0 ? ready.length - 1 : at - 1);
          this.machine = ready[(next + ready.length) % ready.length].name;
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(this.row("back", div().w(14).child("‹"), "New space on", () => { this.choosing = false; }, "", true, false))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().children(list.map((m, i) =>
        this.row(`machine-${i}`, div().w(14).child(m.name === this.machine ? "›" : ""), m.name ?? "This computer",
          () => this.createSpace(m.name), m.layout === "ready" ? (m.name === current ? "current" : "") : (m.layout === "loading" ? "connecting…" : "unavailable"),
          m.layout === "ready", false)
          .when(m.layout === "ready" && m.name === this.machine, el => el.bg(t.selected)))))
      .child(div().px(9).pt(5).text_size(11).text_color(t.dim).child("↑↓ choose · Enter create · Esc cancel"));
  }
  render() {
    if (this.choosing) return this.machineMenu();
    const t = theme();
    const space = spaces().find(s => s.active);
    const installed = this.agents.filter(a => a.installed);
    return v_flex().min_h(0).w_full().h(Math.min(491, 198 + Math.max(1, installed.length) * 31)).bg(t.popover).p(5).text_size(12.8)
      .id("new-menu").track_focus(this.handle)
      .on_key_down((e) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        closeOverlay(props().overlay);
        run("tab.new", { name: agent.name, space: space?.id, argv: agent.run });
      })
      .child(this.row("terminal", svg("icons/shell.svg").size(14), "Terminal", () => run("tab.new", { space: space?.id }), shortcut("tab.new")))
      .child(div().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child("Start an agent"))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .children(installed.map((a, i) => this.row(a.key, a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14), a.name,
          () => run("tab.new", { name: a.name, space: space?.id, argv: a.run }), i < 9 ? String(i + 1) : "")))
        .when(installed.length === 0, el => el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Could not load agents" : this.checked ? "No installed agents" : "Checking installed agents…"))))
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(this.row("space", div().w(14).child("+"), "New space…", () => this.chooseMachine(), "›", true, false))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(14), "New worktree…", () => openOverlay({ mod: this.worktreeMod, kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } }), "", Boolean(space && this.worktreeMod)))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(14), "Open worktree\u2026", () => openOverlay({ mod: this.worktreeMod, kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } }), "", Boolean(space && this.worktreeMod)))
      .child(this.row("worktree-remove", svg("mods/workspace-chrome/branch.svg").size(14), "Remove worktree\u2026", () => openOverlay({ mod: this.worktreeMod, kind: "dialog", width: 440, height: 260, props: { space: space?.id, action: "remove" } }), "", Boolean(space && this.linked && this.worktreeMod)));
  }
}
