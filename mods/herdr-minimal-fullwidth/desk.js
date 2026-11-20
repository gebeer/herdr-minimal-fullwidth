import { div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { spaces, agents, machines, panes, terminals, focused, layout, shared, setShared, run, hc, theme } from "herdr";
import { arrive, entries, icon, mark, short, mono, snapshot, inLine } from "./lib.js";
import { planDesk, neighbor, CARD_HEIGHT, TAB_HEIGHT, SPACE_HEADER, MACHINE_HEADER } from "./desk-nav.js";

const KEY = "herdr-minimal-fullwidth.desk";
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}
export const deskActive = () => find(layout(), "work-area")?.active === "desk-view";

export function leaveDesk(restore = true) {
  const origin = shared(KEY), f = focused();
  const same = restore && origin?.space === f?.space && origin?.tab === f?.tab;
  const browser = find(layout(), "yazi-view")?.content?.terminal;
  const live = address => terminals().some(t => t.address === address && t.state === "live");
  const back = same && origin?.view === "yazi-view" && live(browser) ? "yazi-view" : "work-body";
  run("layout.select", { stack: "work-area", child: back });
  if (same && origin?.terminal && live(origin.terminal)) run("pane.focus", { terminal: origin.terminal });
}

export function toggleDesk() {
  if (deskActive()) { leaveDesk(); return; }
  const area = find(layout(), "work-area");
  if (!area?.children?.some(n => n.id === "desk-view")) return;
  const f = focused();
  setShared(KEY, { serial: (shared(KEY)?.serial ?? 0) + 1, view: area.active,
    terminal: f?.terminal, space: f?.space, tab: f?.tab });
  run("layout.select", { stack: "work-area", child: "desk-view" });
}

export class Desk {
  constructor(cx) {
    this.handle = cx.focus_handle();
    this.snaps = {};
    this.width = 1200;
    this.height = 800;
    this.scroll = 0;
    cx.bind_keys([...["left", "right", "up", "down"].map(direction => ({
      keystroke: `ctrl-alt-${direction}`, action: `Desk-${direction}`, context: "WorkspaceDesk",
    })), { keystroke: "enter", action: "Desk-open", context: "WorkspaceDesk" },
      { keystroke: "ctrl-alt-x", action: "Desk-close", context: "WorkspaceDesk" }]);
  }

  reveal() {
    const target = this.plan?.targets.find(t => t.id === this.selected);
    if (!target) return;
    if (target.y < this.scroll + 8) this.scroll = Math.max(0, target.y - 8);
    if (target.y + target.height > this.scroll + this.height - 8) this.scroll = target.y + target.height - this.height + 8;
    this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, this.plan.height - this.height)));
  }

  move(direction, cx) {
    if (!deskActive() || !this.plan) return;
    this.selected = neighbor(this.plan.targets, this.selected, direction);
    this.confirming = null;
    this.handle.focus();
    this.reveal();
    cx.notify();
  }

  activate() {
    const target = this.plan?.targets.find(t => t.id === this.selected);
    if (!target || !deskActive()) return;
    if (!target.needs) { this.go(target.space, target.tab, target.address); return; }
    if (!agents().some(a => a.address === target.address)) return;
    leaveDesk(false);
    arrive(target.address);
  }

  close(address, cx) {
    if (!deskActive() || !address) return;
    if (!terminals().some(t => t.address === address && t.state === "live")) { this.confirming = null; cx.notify(); return; }
    this.handle.focus();
    if (this.confirming !== address) this.confirming = address;
    else {
      this.confirming = null;
      const pane = panes().find(p => p.terminal === address);
      if (pane) run("pane.close", { pane: pane.pane });
      else run("terminal.kill", { terminal: address });
    }
    cx.notify();
  }

  closer(t, address, id) {
    const asking = this.confirming === address;
    return Button.new(`desk-close-${id}`).absolute().right(10).top(9).h(24).px(5).rounded(5)
      .bg(asking ? t.blocked : t.chrome).text_color(asking ? t.background : t.muted).text_size(11)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(asking ? "Confirm close terminal" : "Close terminal · Ctrl+Alt+X")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.selected = id; this.close(address, cx); })
      .child(asking ? "Close?" : svg("mods/pane/close.svg").size(12));
  }

  scrollTo(offset, cx) {
    this.scroll = Math.max(0, Math.min(offset, Math.max(0, this.plan.height - this.height)));
    cx.notify();
  }

  // One screen-only read per terminal per opening. No scrollback reads or polling.
  load(cx, origin, list) {
    this.open = origin?.serial;
    this.selected = origin?.terminal ? `terminal-${origin.terminal}` : null;
    this.scroll = 0;
    this.dragOffset = null;
    this.confirming = null;
    this.snaps = {};
    cx.timer.after(0, () => { if (deskActive() && shared(KEY)?.serial === origin?.serial) this.handle.focus(); });
    const ready = new Set(machines().filter(m => m.layout === "ready").map(m => m.name));
    const queue = [];
    for (const space of list) for (const tab of space.tabs) for (const p of entries(tab)) {
      if (ready.has(space.machine)) queue.push(p.terminal);
      else this.snaps[p.terminal] = null;
    }
    const pending = [...new Set(queue)];
    const serial = this.open;
    for (let i = 0; i < Math.min(3, pending.length); i++) cx.spawn(async cx => {
      while (pending.length && deskActive() && shared(KEY)?.serial === serial) {
        const address = pending.shift();
        let lines = null;
        try {
          const r = await hc(["read", "--lines", "0", address]);
          if (r.code === 0) lines = snapshot(r.stdout, 4);
        } catch { /* A disconnected machine must not break the rest of the Desk. */ }
        if (this.open !== serial) return;
        this.snaps[address] = lines;
        cx.notify();
      }
    });
  }

  go(spaceId, tabId, address) {
    const space = spaces().find(s => s.id === spaceId);
    const tab = space?.tabs.find(t => t.id === tabId);
    if (!tab || (address && !entries(tab).some(p => p.terminal === address))) return;
    leaveDesk(false);
    if (address) arrive(address);
    else { run("space.select", { id: space.id }); run("tab.select", { id: tab.id }); }
  }

  terminal(t, space, tab, p) {
    const status = p.status ?? "idle", lines = this.snaps[p.terminal];
    const selected = this.selected === `terminal-${p.terminal}`;
    const color = selected ? t.accent : status === "blocked" || status === "done" ? t[status] : t.border;
    const cwd = (space.machine ? `${space.machine}:` : "") + (p.cwd || "cwd unavailable");
    return div().relative().w_full().min_w(0).flex_none().h(CARD_HEIGHT)
      .child(Button.new(`desk-terminal-${p.terminal}`).size_full().min_w(0).p(12).rounded(8)
      .bg(selected ? t.selected : t.background).border(selected ? 2 : 1).border_color(color).text_color(t.foreground)
      .selected(selected)
      .hover(s => s.border_color(t.input).bg(t.raised))
      .accessibility_label(`Open ${p.program?.name ?? "terminal"} in ${space.name}, ${cwd}`)
      .on_click(() => this.go(space.id, tab.id, p.terminal))
      .child(v_flex().w_full().min_w(0).gap(5)
        .child(h_flex().gap(7).items_center().min_w(0).pr(58)
          .children([icon(p.program, 15, t.muted)].filter(Boolean))
          .child(div().font_semibold().text_size(13).truncate().child(short(p.program?.name ?? "Terminal")))
          .child(div().flex_1())
          .children([mark(t, status)].filter(Boolean))
          .child(div().text_size(11).text_color(t[status] ?? t.dim).child(status)))
        .child(div().w_full().truncate().text_ellipsis_middle().font_family(mono()).text_size(11.5).child(cwd))
        .child(h_flex().min_w(0).gap(8).text_size(11).text_color(t.dim)
          .when(Boolean(p.branch), el => el.child(div().truncate().child(`⎇ ${p.branch}`)))
          .child(div().flex_1().truncate().child(p.parent ? `↳ sub-agent · ${p.title ?? p.terminal}` : p.title || p.terminal)))
        .child(v_flex().w_full().min_w(0).h(64).mt(3).p(7).rounded(5).bg(t.canvas).font_family(mono()).text_size(10.5).text_color(t.muted)
          .children(lines?.length ? lines.map(line => div().truncate().child(line)) :
            [div().text_color(t.dim).child(lines === undefined ? "Snapshot pending…" : lines === null ? "Snapshot unavailable" : "No screen output")]))))
      .child(this.closer(t, p.terminal, `terminal-${p.terminal}`));
  }

  space(t, space, width, height) {
    return v_flex().w(width).h(height).min_w(0).flex_none().p(12).gap(10).rounded(12).bg(t.chrome)
      .border(1).border_color(space.active ? t.accent : t.border)
      .child(h_flex().h(SPACE_HEADER).flex_none().gap(8).items_center().min_w(0)
        .child(div().size(25).rounded(6).flex().items_center().justify_center().bg(space.active ? t.selected : t.surface)
          .text_color(space.active ? t.accent : t.dim).text_size(11).child(space.index <= 10 ? String(space.index % 10) : "·"))
        .child(div().font_semibold().text_size(15).text_color(t.foreground).truncate().child(short(space.name)))
        .children([mark(t, space.status)].filter(Boolean))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(`${space.tabs.length} ${space.tabs.length === 1 ? "tab" : "tabs"}`)))
      .children(space.tabs.map(tab => {
        const list = tab.entries;
        const selected = this.selected === `tab-${tab.id}`;
        return v_flex().gap(7).min_w(0).flex_none()
          .child(Button.new(`desk-tab-${tab.id}`).w_full().h(TAB_HEIGHT).flex_none().px(2).text_size(10.5).text_color(selected ? t.accent : t.muted)
            .selected(selected).when(selected, el => el.bg(t.selected))
            .hover(s => s.text_color(t.foreground)).accessibility_label(`Open tab ${tab.name} in ${space.name}`)
            .on_click(() => this.go(space.id, tab.id))
            .child(h_flex().w_full().items_center().gap(6)
              .child(`TAB ${short(tab.name).toUpperCase()}`).children([mark(t, tab.status)].filter(Boolean))
              .child(div().flex_1()).child(`${list.length} ${list.length === 1 ? "terminal" : "terminals"}`)))
          .children(list.map(p => this.terminal(t, space, tab, p)))
          .when(!list.length, el => el.child(div().h(33).flex_none().p(8).text_size(12).text_color(t.dim).child("No terminal panes · open the tab above")));
      }));
  }

  render(cx) {
    if (!deskActive()) return div();
    const origin = shared(KEY), f = focused(), list = spaces(), t = theme();
    if (origin && (f?.space !== origin.space || f?.tab !== origin.tab)) { leaveDesk(false); return div(); }
    const opening = this.open !== origin?.serial || !this.loaded;
    if (opening) { this.loaded = true; this.load(cx, origin, list); }
    const waiting = agents().filter(a => a.status === "blocked" || a.status === "done").sort(inLine);
    const groups = machines().map(m => ({ ...m, spaces: list.filter(s => s.machine === m.name)
      .map(s => ({ ...s, tabs: s.tabs.map(tab => ({ ...tab, entries: entries(tab) })) })) }));
    const plan = this.plan = planDesk(groups, waiting, this.width);
    const missing = !plan.targets.some(t => t.id === this.selected);
    if (missing) this.selected = plan.targets[0]?.id;
    if (opening || missing || this.resized) { this.reveal(); this.resized = false; }
    this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, plan.height - this.height)));
    const maxScroll = Math.max(0, plan.height - this.height);
    const thumbHeight = Math.min(this.height, Math.max(24, this.height * this.height / plan.height));
    const thumbTop = maxScroll ? this.scroll / maxScroll * (this.height - thumbHeight) : 0;
    const drag = (e, cx) => this.scrollTo((e.local_position.y - this.dragOffset) / Math.max(1, this.height - thumbHeight) * maxScroll, cx);
    const count = list.reduce((n, s) => n + s.tabs.reduce((n, tab) => n + entries(tab).length, 0), 0);
    return v_flex().id("desk-root").key_context("WorkspaceDesk").track_focus(this.handle).size_full().min_h(0).bg(t.canvas)
      .on_action("Desk-left", (_e, cx) => { cx.stop_propagation(); this.move("left", cx); })
      .on_action("Desk-right", (_e, cx) => { cx.stop_propagation(); this.move("right", cx); })
      .on_action("Desk-up", (_e, cx) => { cx.stop_propagation(); this.move("up", cx); })
      .on_action("Desk-down", (_e, cx) => { cx.stop_propagation(); this.move("down", cx); })
      .on_action("Desk-open", (_e, cx) => { cx.stop_propagation(); this.activate(); })
      .on_action("Desk-close", (_e, cx) => {
        cx.stop_propagation();
        this.close(this.plan?.targets.find(t => t.id === this.selected)?.address, cx);
      })
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; this.scroll = 0; this.resized = true; cx.notify(); } })
      .on_key_down((e, cx) => { if (e.key === "escape") {
        cx.stop_propagation();
        if (this.confirming) { this.confirming = null; cx.notify(); }
        else leaveDesk();
      } })
      .child(h_flex().flex_none().px(24).py(18).gap(12).items_center()
        .child(v_flex().gap(3).child(div().text_size(25).font_semibold().text_color(t.foreground).child("Desk"))
          .child(div().text_size(12).text_color(t.muted).child(`${list.length} spaces · ${count} terminals · Ctrl+Alt+arrows select · Enter open · Ctrl+Alt+X close`)))
        .child(div().flex_1())
        .child(Button.new("desk-back").h(30).px(12).rounded(7).bg(t.chrome).border(1).border_color(t.border).text_size(12).text_color(t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(() => leaveDesk()).child("Back to work · Esc")))
      .child(div().id("desk-viewport").relative().flex_1().min_h(0).overflow_hidden()
        .on_size_change((size, cx) => { if (size.height !== this.height) { this.height = size.height; this.reveal(); cx.notify(); } })
        .on_scroll_wheel((e, cx) => { cx.stop_propagation(); this.scrollTo(this.scroll - e.delta.y, cx); })
        .on_mouse_up("left", () => { this.dragOffset = null; })
        .on_hover(hovered => { if (!hovered) this.dragOffset = null; })
        .child(v_flex().absolute().top(-this.scroll).left(0).right(0).h(plan.height).px(24).pb(24).gap(22)
        .child(v_flex().h(plan.needsHeight).flex_none().gap(10)
          .child(h_flex().h(16).flex_none().gap(8).items_center().text_size(11).font_semibold().text_color(waiting.length ? t.foreground : t.dim)
            .child("NEEDS YOU").child(div().text_color(t.dim).child(waiting.length ? String(waiting.length) : "All quiet")))
          .when(waiting.length > 0, el => el.child(h_flex().flex_wrap().gap(10).children(waiting.map(a => {
            const space = list.find(s => s.id === a.space), tab = space?.tabs.find(tab => tab.id === a.tab);
            const p = (tab && entries(tab).find(p => p.terminal === a.address)) ?? terminals().find(p => p.address === a.address);
            const selected = this.selected === `needs-${a.address}`;
            return div().relative().w(plan.needsWidth).h(72).flex_none()
              .child(Button.new(`desk-needs-${a.address}`).size_full().px(12).rounded(8)
              .bg(selected ? t.selected : t.chrome).border(selected ? 2 : 1).border_color(selected ? t.accent : t[a.status])
              .selected(selected)
              .hover(s => s.bg(t.hover)).accessibility_label(`Open ${a.program?.name ?? "agent"} in ${a.space_name}, ${a.status}`)
              .on_click(() => {
                if (!agents().some(current => current.address === a.address)) return;
                leaveDesk(false);
                arrive(a.address);
              })
              .child(v_flex().w_full().min_w(0).gap(5)
                .child(h_flex().gap(7).items_center().min_w(0).pr(58).text_size(12).text_color(t.foreground)
                  .children([mark(t, a.status)].filter(Boolean)).child(div().truncate().child(`${short(a.space_name)} · ${short(a.program?.name ?? "Agent")}`)))
                .child(div().truncate().text_ellipsis_middle().font_family(mono()).text_size(11).text_color(t.muted).child(p?.foreground?.cwd || p?.cwd || "cwd unavailable"))
                .child(div().text_size(10.5).text_color(t[a.status]).child(a.status === "blocked" ? "Waiting for you" : "Finished · not yet seen"))))
              .child(this.closer(t, a.address, `needs-${a.address}`));
          })))))
        .children(plan.groups.map(group => v_flex().gap(12).flex_none()
          .child(h_flex().h(MACHINE_HEADER).flex_none().gap(8).items_center().text_color(t.muted)
            .child(svg(`mods/workspace-chrome/${group.name ? "server" : "monitor"}.svg`).size(14))
            .child(div().font_semibold().text_size(12).child(group.name ?? "This computer"))
            .child(div().size(6).rounded(3).bg(group.layout === "ready" ? t.done : t.dim))
            .child(div().text_size(11).text_color(t.dim).child(group.layout === "ready" ? `${group.spaces.length} spaces` : group.layout))
            .child(div().flex_1().h(1).ml(6).bg(t.border)))
          .child(v_flex().gap(16).children(group.rows.map(row => h_flex().h(row.height).flex_none().items_start().gap(16)
            .children(row.spaces.map((space, i) => this.space(t, space, plan.panelWidth, row.heights[i]))))))
          .when(!group.spaces.length, el => el.child(div().h(20).flex_none().text_size(12).text_color(t.dim).child("No spaces on this machine"))))))
        .when(maxScroll > 0, el => el.child(div().id("desk-scrollbar").absolute().right(2).top(0).bottom(0).w(10).rounded(5).bg(t.chrome)
          .on_mouse_down("left", (e, cx) => {
            cx.stop_propagation();
            const y = e.local_position.y;
            this.dragOffset = y >= thumbTop && y <= thumbTop + thumbHeight ? y - thumbTop : thumbHeight / 2;
            drag(e, cx);
          })
          .on_mouse_move((e, cx) => { if (this.dragOffset !== null && this.dragOffset !== undefined) drag(e, cx); })
          .child(div().absolute().left(2).right(2).top(thumbTop).h(thumbHeight).rounded(3).bg(t.input)))));

  }
}
