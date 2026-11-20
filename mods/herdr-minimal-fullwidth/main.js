// The sidebar-free "herdr-minimal-fullwidth" layout's parts, picked by props().part:
// "status"    the bottom bar: Settings, Add machine, what needs you, machines.
//             Also handles `herdr-minimal-fullwidth.next` (key): go to the next agent waiting on you.
// "attention" cards for agents that turned blocked or done; each stays until you react.
// "desk"      all spaces grouped by machine, snapshots and a Needs you strip.
// "peek"      a space's terminals as cards (right-click a space in the top row),
//             with + Tab / + Pane to start a terminal or agent there.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, agents, panes, machines, theme, run, props, keys, shared, window, updates, hc, knownAgents, closeOverlay, nextCommand } from "herdr";
import { arrive, entries, nextUp, mark, icon, short, duration, mono, snapshot, updateCards, inLine } from "./lib.js";

import { Desk, deskActive, leaveDesk, toggleDesk } from "./desk.js";

export default class Workspaces extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "status";
    if (this.part === "status") {
      // Every shown copy gets key commands; only the status bar acts on them.
      cx.spawn(async () => {
        for (;;) {
          const command = await nextCommand();
          if (command === "next") this.next();
          if (command === "desk") toggleDesk();
        }
      });
    }
    if (this.part === "desk") this.desk = new Desk(cx);
    if (this.part === "attention") { this.cards = new Map(); this.last = null; }
    if (this.part === "peek") { this.adding = null; this.loadSnapshots(cx); this.loadAgents(cx); }
  }

  render(cx) {
    if (this.part === "desk") return this.desk.render(cx);
    if (this.part === "attention") return this.attention();
    if (this.part === "peek") return this.peek();
    return this.status();
  }

  next() {
    const agent = nextUp();
    if (!agent) return;
    if (deskActive()) leaveDesk(false);
    arrive(agent.address);
  }

  // ---- status bar -------------------------------------------------------

  // The palette key as bound (from the shipped workspace-status mod).
  hint() {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find(k => k.section === `layout:${shared("layout")}` && k.action === "app.palette")
      ?? keys().find(k => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  status() {
    const t = theme();
    const space = spaces().find((s) => s.active);
    const list = agents();
    const count = (s) => list.filter((a) => a.status === s).length;
    const [blocked, done, working] = [count("blocked"), count("done"), count("working")];
    const label = (ic, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${ic}.svg`).size(13)).child(text);
    const button = (id, ic, text, action) => h_flex().id(id).h(22).px(6).gap(6).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(action)
      .child(svg(`mods/workspace-chrome/${ic}.svg`).size(13)).child(text);
    const parts = [
      blocked && h_flex().gap(6).items_center().child(mark(t, "blocked")).child(`${blocked} needs you`),
      done && h_flex().gap(6).items_center().child(mark(t, "done")).child(`${done} done`),
      working && div().child(`${working} working`),
    ].filter(Boolean);
    const machine = (m) => h_flex().gap(5).items_center()
      .child(div().size(6).rounded(3).bg(m.layout === "ready" ? t.done : m.layout === "loading" ? t.working : t.dim))
      .child(m.name ?? "This computer");
    return h_flex().size_full().px(8).gap(12).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(button("settings", "settings", "Settings", () => run("app.settings"))
        .when(Boolean(updates().app.ready), (el) => el.child(div().size(6).rounded_full().bg(t.accent))))
      .child(button("machine-add", "plus", "Add machine", () => run("mod.open", { name: "machine-add" })))
      .child(div().w(1).h(14).bg(t.border))
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .child(div().flex_1())
      .child(h_flex().id("attention-count").h(22).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .when(blocked > 0, (el) => el.bg(t.blocked + "1f").text_color(t.foreground))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.next())
        .children(parts.length ? parts.flatMap((p, i) => (i ? [div().text_color(t.dim).child("·"), p] : [p])) : [div().text_color(t.dim).child("all quiet")]))
      .child(h_flex().gap(10).text_color(t.dim).children(machines().map(machine)))
      .child(div().id("palette").text_color(t.dim).cursor_pointer().on_click(() => run("app.palette")).child(this.hint()));
  }

  // ---- attention cards ---------------------------------------------------

  // Rules in state.js (updateCards). Shown in line: blocked first, oldest first,
  // the same order the next key (Alt+N) and the status-bar counter follow.
  attention() {
    const list = agents();
    this.last = updateCards(this.cards, this.last, list);
    if (deskActive()) return div();
    const t = theme();
    const rows = list.filter((a) => this.cards.has(a.address)).sort(inLine).map((a) => {
      const card = this.cards.get(a.address);
      return h_flex().id(`card-${a.address}`).w(300).h(40).px(14).gap(10).items_center().cursor_pointer()
        .hover((s) => s.bg(t.hover))
        // No delete here: the card goes once the agent is really focused (updateCards).
        .on_click(() => arrive(a.address))
        .child(div().size(8).rounded(4).flex_none().bg(t[card.status]))
        .child(div().flex_1().truncate().text_size(13).text_color(t.foreground)
          .child(`${short(a.space_name)} · ${a.program?.name ?? a.app ?? "Agent"}`));
    });
    if (!rows.length) return div();
    return v_flex().children(rows);
  }

  // ---- space peek -------------------------------------------------------

  space() { return spaces().find((s) => s.id === props()?.space) ?? null; }

  // Text snapshots (hc read) for agents that need you or finished, once per open.
  loadSnapshots(cx) {
    this.snaps = {};
    const space = this.space();
    if (!space) return;
    for (const tab of space.tabs) {
      for (const p of entries(tab)) {
        if (p.status !== "blocked" && p.status !== "done") continue;
        cx.spawn(async (cx) => {
          try { this.snaps[p.terminal] = snapshot((await hc(["read", p.terminal])).stdout); }
          catch { return; }
          cx.notify();
        });
      }
    }
  }

  // What + Tab / + Pane can start: a terminal, or an installed agent on the space's machine.
  loadAgents(cx) {
    this.programs = [{ name: "Terminal", run: null, icon: "icons/shell.svg", tint: true }];
    const space = this.space();
    if (!space) return;
    cx.spawn(async (cx) => {
      try { this.programs.push(...(await knownAgents({ on: space.machine })).filter((a) => a.installed)); }
      catch { return; }
      cx.notify();
    });
  }

  // A new tab in the space, or a pane split off a tab's last pane.
  add(space, tab, program) {
    closeOverlay(props().overlay);
    run("space.select", { id: space.id });
    const argv = program.run ? { argv: program.run } : {};
    if (!tab) { run("tab.new", { space: space.id, ...(program.run ? { name: program.name } : {}), ...argv }); return; }
    const own = panes().filter((p) => p.tab === tab.id);
    if (!own.length) return;
    run("tab.select", { id: tab.id });
    run("pane.split", { direction: "right", pane: own[own.length - 1].pane, ...argv });
  }

  plus(t, id, label, open) {
    return div().id(id).h(20).px(7).rounded(5).flex().items_center().text_size(11.5).cursor_pointer()
      .text_color(open ? t.foreground : t.muted).bg(open ? t.selected : t.popover)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.adding = open ? null : id; cx.notify(); })
      .child(label);
  }

  // × that ends something: the first click asks ("Close?"), the second does it. Herdr ends
  // terminals with a hangup first and only forces them if they don't quit.
  closer(t, id, action) {
    const asking = this.confirming === id;
    const stop = (_e, cx) => cx.stop_propagation();
    return div().id(`close-${id}`).flex_none().h(18).px(asking ? 6 : 3).rounded(5).flex().items_center().cursor_pointer()
      .text_size(11).text_color(asking ? t.foreground : t.dim).when(asking, (el) => el.bg(t.blocked + "40"))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.confirming = asking ? null : id;
        if (asking) action();
        cx.notify();
      })
      .child(asking ? "Close?" : svg("mods/pane/close.svg").size(11));
  }

  programRow(t, space, tab) {
    return h_flex().gap(6).items_center().overflow_hidden().children(this.programs.map((program, i) =>
      h_flex().id(`start-${tab?.id ?? "space"}-${i}`).flex_none().h(24).px(8).gap(6).items_center().rounded(6).cursor_pointer()
        .border(1).border_color(t.border).text_size(12).text_color(t.foreground).hover((s) => s.bg(t.hover))
        .on_click(() => this.add(space, tab, program))
        .children([icon(program, 13, t.muted)].filter(Boolean)).child(program.name)));
  }

  card(t, space, tab, p) {
    const now = Date.now();
    const since = p.status === "working" ? tab.working_since : tab.changed_at;
    const when = p.status && p.status !== "idle" && since && !p.parent ? ` · ${duration(now - since)}` : "";
    const cwd = (space.machine ? `${space.machine}:` : "") + (p.cwd ?? "");
    const snap = this.snaps[p.terminal];
    const border = p.status === "blocked" || p.status === "done" ? t[p.status] + "90" : t.border;
    return v_flex().id(`peek-${p.pane}`).w(264).p(10).gap(4).rounded(8).bg(t.background).border(1).border_color(border)
      .cursor_pointer().hover((s) => s.border_color(t.input))
      .on_click(() => { closeOverlay(props().overlay); if (deskActive()) leaveDesk(false); arrive(p.terminal); })
      .child(h_flex().gap(7).items_center()
        .children([icon(p.program, 14, t.muted)].filter(Boolean))
        .child(div().font_semibold().text_size(12.5).text_color(t.foreground).child(p.program?.name ?? "Terminal"))
        .child(div().flex_1())
        .when(Boolean(p.status), (el) => el.child(h_flex().gap(5).items_center().text_size(11).text_color(t.muted)
          .children([mark(t, p.status)].filter(Boolean)).child(`${p.status}${when}`)))
        .child(this.closer(t, p.pane, () => (p.parent ? run("terminal.kill", { terminal: p.terminal }) : run("pane.close", { pane: p.pane })))))
      .child(div().truncate().text_ellipsis_middle().font_family(mono()).text_size(11.5).text_color(t.foreground).child(cwd))
      .when(Boolean(p.branch), (el) => el.child(div().truncate().font_family(mono()).text_size(11).text_color(t.dim).child(`⎇ ${p.branch}`)))
      .when(Boolean(p.title), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(p.title)))
      .when(Boolean(p.parent), (el) => el.child(div().text_size(11).text_color(t.dim).child(`↳ sub-agent of ${p.parent}`)))
      .when(Boolean(snap?.length), (el) => el.child(v_flex().mt(3).p(7).rounded(6).bg(t.canvas).font_family(mono()).text_size(11).text_color(t.muted)
        .children(snap.map((l) => div().truncate().child(l)))));
  }

  peek() {
    const t = theme();
    const space = this.space();
    if (!space) return div();
    const groups = space.tabs.map((tab) => {
      const cards = entries(tab).map((p) => this.card(t, space, tab, p));
      const rows = [];
      for (let i = 0; i < cards.length; i += 2) rows.push(h_flex().gap(8).items_start().children(cards.slice(i, i + 2)));
      const id = `pane-${tab.id}`;
      return v_flex().gap(6)
        .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
          .child(`TAB ${tab.name.toUpperCase()}`).children([mark(t, tab.status)].filter(Boolean))
          .child(div().flex_1()).child(this.plus(t, id, "+ Pane", this.adding === id))
          .child(this.closer(t, tab.id, () => run("tab.close", { id: tab.id, confirmed: true }))))
        .when(this.adding === id, (el) => el.child(this.programRow(t, space, tab)))
        .children(rows);
    });
    return v_flex().p(12).gap(10).bg(t.popover)
      .child(h_flex().gap(8).items_center()
        .child(div().font_semibold().text_size(13).text_color(t.foreground).child(`${space.index <= 10 ? space.index % 10 + " · " : ""}${space.name}`))
        .child(div().font_family(mono()).text_size(11).text_color(t.dim).child(space.machine ?? "This computer"))
        .child(div().flex_1()).child(this.plus(t, "space", "+ Tab", this.adding === "space")))
      .when(this.adding === "space", (el) => el.child(this.programRow(t, space, null)))
      .children(groups);
  }
}
