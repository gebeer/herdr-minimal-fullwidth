// Shared bits of the sidebar-free "herdr-minimal-fullwidth" layout: going to a terminal,
// status marks, and how names and times are shortened.
import { div, svg, image } from "gpui-kit";
import { run, panes, spaces, agents, terminals, settings } from "herdr";
import { inLine } from "./state.js";
export { short, snapshot, updateCards, inLine } from "./state.js";

export const mono = () => settings().font_family ?? settings().font ?? "JetBrains Mono";

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Working spins, blocked and done get a dot, idle shows nothing.
export function mark(t, status) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
  if (status === "blocked" || status === "done") return div().size(7).flex_none().rounded(4).bg(t[status]);
  return null;
}

// A tab's terminal panes and direct sub-agents without panes of their own.
export function entries(tab) {
  const all = panes();
  const own = all.filter(p => p.tab === tab.id && p.terminal);
  const parents = new Set(own.map(p => p.terminal));
  const subs = terminals()
    .filter(x => x.state === "live" && parents.has(x.parent) && !x.labels?.["mod.herdr-minimal-fullwidth.yazi.owner"] &&
      !all.some(p => p.terminal === x.address))
    .map(x => ({ pane: x.address, terminal: x.address, program: x.program, status: x.status ?? null,
      cwd: x.foreground?.cwd ?? x.cwd, branch: null, title: x.title || x.name, parent: x.parent }));
  return [...own, ...subs];
}

// Show a terminal, zooming it when its tab has company ("zoom on arrival").
// A sub-agent (no pane of its own) opens the way Herdr shows sub-agents.
export function arrive(address) {
  const pane = panes().find((p) => p.terminal === address);
  if (!pane) { run("agent.focus", { terminal: address }); return; }
  const space = spaces().find((s) => s.tabs.some((t) => t.id === pane.tab));
  const tab = space?.tabs.find((t) => t.id === pane.tab);
  if (pane.status) run("agent.focus", { terminal: address });
  else {
    run("space.select", { id: space.id });
    run("tab.select", { id: tab.id });
    run("pane.focus", { pane: pane.pane });
  }
  // pane.zoom on a pane that isn't the zoomed one shows it alone (also when another pane is zoomed).
  if (tab && tab.panes > 1 && !pane.zoomed) run("pane.zoom", { pane: pane.pane });
}

// The next agent waiting on you that you're not already looking at.
export function nextUp() {
  return agents().filter((a) => (a.status === "blocked" || a.status === "done") && !a.focused).sort(inLine)[0] ?? null;
}
