// Derived from Herdr's tabs (Apache-2.0); modified for this package. See THIRD_PARTY_NOTICES.md.
import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { spaces, panes, focused, run, openOverlay, theme, window, shared, layout, settings, nextCommand, props } from "herdr";
import { YaziPanel, find } from "./yazi.js";
import { openReview } from "./launcher.js";

// Space chips (props.spaces, the "herdr-minimal-fullwidth" layout): names stop at 15 characters.
const short = (name, max = 15) => (name.length > max ? name.slice(0, max - 1) + "…" : name);
const hasMark = (status) => status === "working" || status === "blocked" || status === "done";

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    this.yazi = new YaziPanel();
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "toggle") this.yazi.toggle(cx);
        if (command === "review") this.review(cx);
        if (command === "close-tab") this.yazi.close("tab.close");
        if (command === "close-pane") this.yazi.close("pane.close");
      }
    });
  }

  review(cx) {
    let focus = focused();
    if (this.yazi.active()) {
      // Focus updates lag this callback; capture the source pane explicitly.
      const pane = panes().find(p => p.terminal === this.yazi.returnTerminal);
      if (pane) focus = { ...focus, pane: pane.pane, terminal: pane.terminal, cwd: pane.cwd, tab: pane.tab };
      this.yazi.hide();
    }
    openReview(this, cx, focus);
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // niri-style row: one chip per space (number = Alt+N), a machine label before
  // each remote machine's spaces. Tabs aren't listed here: right-click peeks a space.
  spaceRow(t, stop) {
    const list = spaces();
    // shortcut: chip widths are estimated from text length; measure them if chips get cut off.
    const need = 304 + list.reduce((w, s) => w + 44 + short(s.name).length * 7.2, 0);
    const compact = Boolean(this.width) && need > this.width;
    const out = [];
    let machine = null;
    list.forEach((s, i) => {
      if (s.machine && s.machine !== machine) {
        out.push(div().flex_none().ml(4).pl(10).border_l(1).border_color(t.border).text_size(11).text_color(t.dim).child(s.machine));
      }
      machine = s.machine;
      const status = s.status;
      const head = h_flex().id(`space-${s.id}`).h(28).px(compact && !s.active ? 7 : 9).gap(6).items_center().rounded(7).flex_none()
        .cursor_pointer().text_size(12.8).text_color(s.active ? t.foreground : t.muted)
        .when(s.active, el => el.bg(t.raised).border(1).border_color(t.border))
        .when(!s.active, el => el.hover(st => st.bg(t.hover).text_color(t.foreground)))
        .on_mouse_down("left", stop)
        .on_click(() => run("space.select", { id: s.id }))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({ mod: "herdr-minimal-fullwidth", kind: "popup", width: 560, props: { part: "peek", space: s.id } });
        })
        .child(div().text_size(11).font_semibold().text_color(s.active ? t.accent : t.dim).child(i < 10 ? String((i + 1) % 10) : "·"))
        .when(!(compact && !s.active), el => el.child(div().child(short(s.name))))
        .when(status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(hasMark(status) && status !== "working", el => el.child(div().size(7).rounded(4).flex_none().bg(t[status])));
      out.push(head);
    });
    return out;
  }

  render() {
    const yaziOn = this.yazi.sync();
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const spacesMode = Boolean(props()?.spaces);
    const deskOn = find(layout(), "work-area")?.active === "desk-view";
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      // Inside the active space's chip, tabs sit on its raised background.
      const base = spacesMode ? t.raised : t.chrome, on = spacesMode ? t.selected : t.raised;
      return h_flex().id(`tab-${c.id}`).h(spacesMode ? 24 : 29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .border(1).border_color(c.active ? (spacesMode ? on : t.border) : base).bg(c.active ? on : base).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    // The layout's explicit choice must not depend on another layout's onboarding state.
    const enabled = props()?.panels ?? shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (yaziOn) this.yazi.hide();
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    const activeTabId = space?.tabs?.find(c => c.active)?.id;
    const reviewOn = Boolean(activeTabId && panes().some(p => p.tab === activeTabId && p.mod === "herdr-minimal-fullwidth-review"));
    return h_flex().id("tabs-root").size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().children(spacesMode ? this.spaceRow(t, stop) : shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: spacesMode ? "herdr-minimal-fullwidth-menu" : "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(spacesMode, el => el.child(Button.new("panel-desk").h(26).px(8).flex_none().rounded(6)
        .text_size(12).bg(deskOn ? t.selected : t.chrome).text_color(deskOn ? t.foreground : t.muted)
        .selected(deskOn).accessibility_label("Toggle Desk workspace overview").tooltip("Desk · Ctrl+Shift+D")
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop).on_click(() => run("herdr-minimal-fullwidth.desk")).child("Desk")))
      .child(Button.new("panel-yazi").h(26).px(8).flex_none().rounded(6)
        .text_size(12).bg(yaziOn ? t.selected : t.chrome).text_color(yaziOn ? t.foreground : t.muted)
        .selected(yaziOn).accessibility_label("Toggle Yazi file browser")
        .tooltip("Toggle Yazi · Ctrl+Shift+Y").hover(s => s.bg(t.hover))
        .on_mouse_down("left", stop).on_click((_e, cx) => this.yazi.toggle(cx)).child("Yazi"))
      .child(Button.new("panel-review").h(26).px(8).flex_none().rounded(6)
        .text_size(12).bg(reviewOn ? t.selected : t.chrome).text_color(this.reviewError ? t.ansi1 : reviewOn ? t.foreground : t.muted)
        .selected(reviewOn).accessibility_label("Open source-pinned review")
        .tooltip(this.reviewError ?? "Review last response & diff · Ctrl+Shift+R")
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.review(cx)).child(this.openingReview ? "…" : "Review"))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/herdr-minimal-fullwidth-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/herdr-minimal-fullwidth-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/herdr-minimal-fullwidth-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
