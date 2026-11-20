import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = ["state.js", "lib.js", "desk-nav.js", "desk.js"].map(file =>
  readFileSync(new URL(file, import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "").replace(/^export \{.*;\n/gm, "").replace(/^export /gm, "")
).join("\n");
const copy = value => JSON.parse(JSON.stringify(value));

function fixture() {
  const w = {
    root: { id: "root", children: [{ id: "work-area", active: "work-body", children: [
      { id: "work-body" }, { id: "desk-view" }, { id: "yazi-view", content: { terminal: "browser" } },
    ] }] },
    spaces: [{ id: "s", name: "Local", machine: null, index: 1, active: true, tabs: [{ id: "tab", name: "1", panes: 2 }] },
      { id: "remote/s", name: "Remote", machine: "remote", index: 2, tabs: [{ id: "remote/tab", name: "2", panes: 1 }] }],
    panes: [{ pane: "p1", terminal: "t1", tab: "tab", cwd: "/one", program: { name: "Shell" } },
      { pane: "p2", terminal: "t2", tab: "tab", cwd: "/two", status: "working", program: { name: "Pi" } },
      { pane: "remote/p", terminal: "remote/t", tab: "remote/tab", cwd: "/remote", program: { name: "Shell" } }],
    terminals: ["t1", "t2", "remote/t", "browser"].map(address => ({ address, state: "live" })),
    machines: [{ name: null, layout: "ready" }, { name: "remote", layout: "ready" }],
    agents: [], focus: { space: "s", tab: "tab", terminal: "t1", pane: "p1" },
    shared: {}, calls: [], reads: [], timers: [], tasks: [], bindings: [], focused: 0, rendering: false,
  };
  const element = () => {
    const data = { nodes: [], handlers: {} };
    let proxy;
    proxy = new Proxy(data, { get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === "id") data.name = args[0];
        if (key === "child") data.nodes.push(args[0]);
        if (key === "children") data.nodes.push(...args[0]);
        if (key === "when" && args[0]) args[1](proxy);
        if (key === "on_action") data.handlers[`action:${args[0]}`] = args[1];
        else if (key.startsWith("on_")) data.handlers[key] = args.at(-1);
        return proxy;
      };
    } });
    return proxy;
  };
  w.read = async () => ({ code: 0, stdout: "screen tail" });
  const sandbox = {
    div: element, h_flex: element, v_flex: element, svg: element, image: element,
    Button: { new(id) { return element().id(id); } },
    spaces: () => w.spaces, panes: () => w.panes, terminals: () => w.terminals, machines: () => w.machines,
    agents: () => w.agents, focused: () => w.focus, layout: () => w.root, theme: () => ({}), settings: () => ({}),
    shared: key => w.shared[key], setShared: (key, value) => { w.shared[key] = copy(value); },
    hc: args => { w.reads.push(copy(args)); return w.read(args); },
    run: (name, args) => {
      w.calls.push([name, copy(args)]);
      if (name === "layout.select") w.root.children[0].active = args.child;
      if (name === "space.select") w.focus.space = args.id;
      if (name === "tab.select") w.focus.tab = args.id;
    },
  };
  vm.runInNewContext(source + "\nglobalThis.api = { Desk, toggleDesk, leaveDesk, entries, deskActive, planDesk, neighbor };", sandbox);
  w.api = sandbox.api;
  w.cx = {
    bind_keys(bindings) { w.bindings.push(...copy(bindings)); return bindings.length; },
    focus_handle: () => ({ focus() { assert.equal(w.rendering, false, "Native focus is illegal during render"); w.focused++; } }),
    timer: { after(_ms, task) { w.timers.push(task); } },
    spawn(task) { w.tasks.push(Promise.resolve().then(() => task(w.cx))); },
    notify() {}, stop_propagation() {},
  };
  w.desk = new w.api.Desk(w.cx);
  w.render = () => { w.rendering = true; try { return w.desk.render(w.cx); } finally { w.rendering = false; } };
  w.flush = async () => { w.timers.splice(0).forEach(task => task()); await Promise.all(w.tasks.splice(0)); };
  w.find = (node, id) => {
    if (!node || typeof node === "string") return;
    if (node.name === id) return node;
    for (const child of node.nodes) { const found = w.find(child, id); if (found) return found; }
  };
  return w;
}

// Toggle / Escape restore the exact terminal, without changing zoom or terminal state.
{
  const w = fixture();
  w.api.toggleDesk();
  const tree = w.render();
  await w.flush();
  assert.equal(w.focused, 1);
  assert.ok(w.find(tree, "desk-terminal-remote/t"));
  tree.handlers.on_key_down({ key: "escape" }, w.cx);
  assert.equal(w.api.deskActive(), false);
  assert.deepEqual(w.calls.at(-1), ["pane.focus", { terminal: "t1" }]);
  assert.ok(!w.calls.some(([name]) => /close|kill|zoom|settle/.test(name)));
}

// Return to Yazi if it is still alive; otherwise return safely to the workspace.
for (const live of [true, false]) {
  const w = fixture();
  w.root.children[0].active = "yazi-view";
  w.focus.terminal = "browser";
  w.api.toggleDesk();
  if (!live) w.terminals = w.terminals.filter(t => t.address !== "browser");
  w.api.toggleDesk();
  assert.equal(w.root.children[0].active, live ? "yazi-view" : "work-body");
  assert.ok(live || !w.calls.some(([name, args]) => name === "pane.focus" && args.terminal === "browser"));
}

// Clicking a card exits Desk, uses the existing arrival logic, and zooms the chosen pane.
{
  const w = fixture();
  w.api.toggleDesk();
  const tree = w.render();
  w.find(tree, "desk-terminal-t2").handlers.on_click();
  assert.equal(w.api.deskActive(), false);
  assert.ok(w.calls.some(([name, args]) => name === "agent.focus" && args.terminal === "t2"));
  assert.deepEqual(w.calls.at(-1), ["pane.zoom", { pane: "p2" }]);
  await w.flush();
}
{
  const w = fixture();
  w.api.toggleDesk();
  w.desk.go("remote/s", "remote/tab", "remote/t");
  assert.ok(w.calls.some(([name, args]) => name === "pane.focus" && args.pane === "remote/p"));
  assert.equal(w.focus.space, "remote/s");
  assert.equal(w.focus.tab, "remote/tab");
}

// Stale cards do nothing; external navigation exits without pulling focus back.
{
  const w = fixture();
  w.api.toggleDesk();
  w.desk.go("removed", "tab", "t1");
  assert.equal(w.api.deskActive(), true);
  w.focus.space = "remote/s";
  w.focus.tab = "remote/tab";
  w.render();
  assert.equal(w.api.deskActive(), false);
  assert.ok(!w.calls.some(([name]) => name === "pane.focus"));
}

// Snapshots are screen-only, once per opening, and never requested from offline machines.
{
  const w = fixture();
  w.machines[1].layout = "unavailable";
  w.api.toggleDesk();
  w.render();
  await w.flush();
  w.render();
  await w.flush();
  assert.deepEqual(w.reads, [["read", "--lines", "0", "t1"], ["read", "--lines", "0", "t2"]]);
  w.api.toggleDesk();
  w.api.toggleDesk();
  w.render();
  await w.flush();
  assert.equal(w.reads.length, 4);
}

// Reads are bounded to three concurrent requests and errors leave other cards usable.
{
  const w = fixture();
  for (let i = 3; i < 8; i++) w.panes.push({ pane: `p${i}`, terminal: `t${i}`, tab: "tab" });
  let active = 0, max = 0;
  w.read = async args => {
    max = Math.max(max, ++active);
    await Promise.resolve();
    active--;
    if (args.at(-1) === "t2") throw new Error("connection lost");
    return { code: 0, stdout: "snapshot" };
  };
  w.api.toggleDesk();
  w.render();
  await w.flush();
  assert.equal(max, 3);
  assert.equal(w.reads.length, 8);
  assert.equal(w.desk.snaps.t2, null);
  assert.deepEqual(copy(w.desk.snaps.t7), ["snapshot"]);
}

// A late read from an earlier opening cannot overwrite fresh snapshots.
{
  const w = fixture(), waiting = [];
  w.read = () => new Promise(resolve => waiting.push(resolve));
  w.api.toggleDesk();
  w.render();
  await Promise.resolve();
  const old = waiting.splice(0);
  w.api.toggleDesk();
  w.api.toggleDesk();
  w.render();
  await Promise.resolve();
  waiting.splice(0).forEach(resolve => resolve({ code: 0, stdout: "new" }));
  old.forEach(resolve => resolve({ code: 0, stdout: "old" }));
  await w.flush();
  assert.deepEqual(copy(w.desk.snaps.t1), ["new"]);
}

// Peek and Desk share direct sub-agent discovery, without duplicating adopted panes.
{
  const w = fixture();
  w.terminals.push({ address: "worker", state: "live", parent: "t1", cwd: "/launch", foreground: { cwd: "/now" } },
    { address: "t2", state: "live", parent: "t1" }, { address: "finished", state: "finished", parent: "t1" });
  const list = w.api.entries(w.spaces[0].tabs[0]);
  assert.deepEqual(copy(list.map(p => p.terminal)), ["t1", "t2", "worker"]);
  assert.equal(list[2].cwd, "/now");
}

// Needs you is blocked-first and actionable, not a second set of dismissible toasts.
{
  const w = fixture();
  w.agents = [
    { address: "t1", space: "s", space_name: "Local", tab: "tab", status: "done", seq: 1 },
    { address: "t2", space: "s", space_name: "Local", tab: "tab", status: "blocked", seq: 9 },
  ];
  w.api.toggleDesk();
  const tree = w.render();
  const order = [];
  const walk = node => { if (typeof node === "string") return; if (typeof node.name === "string" && node.name.startsWith("desk-needs-")) order.push(node.name); node.nodes.forEach(walk); };
  walk(tree);
  assert.deepEqual(order, ["desk-needs-t2", "desk-needs-t1"]);
  w.find(tree, "desk-needs-t1").handlers.on_click();
  assert.equal(w.api.deskActive(), false);
  await w.flush();
}
// Spatial navigation follows columns, stacked terminals, machine groups and Needs you.
{
  const w = fixture();
  const tab = (id, addresses) => ({ id, entries: addresses.map(terminal => ({ terminal })) });
  const plan = w.api.planDesk([
    { name: null, spaces: [{ id: "a", tabs: [tab("a", ["a1", "a2"])] },
      { id: "b", tabs: [tab("b", ["b1"])] }, { id: "c", tabs: [tab("c", ["c1"])] }] },
    { name: "remote", spaces: [{ id: "r", tabs: [tab("r", ["r1"])] }] },
  ], [{ address: "n1" }, { address: "n2" }], 1200);
  const next = (id, direction) => w.api.neighbor(plan.targets, id, direction);
  assert.equal(next("terminal-a1", "right"), "terminal-b1");
  assert.equal(next("terminal-b1", "left"), "terminal-a1");
  assert.equal(next("terminal-a1", "down"), "terminal-a2");
  assert.equal(next("terminal-a2", "down"), "terminal-c1");
  assert.equal(next("terminal-c1", "down"), "terminal-r1");
  assert.equal(next("terminal-r1", "up"), "terminal-c1");
  assert.equal(next("terminal-a1", "up"), "needs-n1");
  assert.equal(next("terminal-a1", "left"), "terminal-a1");
  assert.equal(next("terminal-r1", "down"), "terminal-r1");
  assert.equal(w.api.neighbor([], "gone", "up"), undefined);
}

// All bindings are local to Desk. Movement only selects; Enter navigates explicitly.
{
  const w = fixture();
  assert.deepEqual(w.bindings.map(b => b.keystroke), ["ctrl-alt-left", "ctrl-alt-right", "ctrl-alt-up", "ctrl-alt-down", "enter", "ctrl-alt-x"]);
  assert.ok(w.bindings.every(b => b.context === "WorkspaceDesk"));
  w.desk.height = 200;
  w.api.toggleDesk();
  const tree = w.render();
  assert.equal(w.desk.selected, "terminal-t1");
  const before = w.calls.length;
  tree.handlers["action:Desk-down"]({}, w.cx);
  assert.equal(w.desk.selected, "terminal-t2");
  tree.handlers["action:Desk-down"]({}, w.cx);
  assert.equal(w.desk.selected, "terminal-remote/t");
  assert.equal(w.calls.length, before, "Selecting must not focus a real agent");
  const target = w.desk.plan.targets.find(t => t.id === w.desk.selected);
  assert.ok(w.desk.scroll <= target.y && w.desk.scroll + w.desk.height >= target.y + target.height);
  tree.handlers["action:Desk-open"]({}, w.cx);
  assert.equal(w.api.deskActive(), false);
  assert.ok(w.calls.some(([name, args]) => name === "pane.focus" && args.pane === "remote/p"));
  await w.flush();
}

// Close button and shortcut share confirmation without opening or focusing a terminal.
for (const address of ["t1", "remote/t"]) {
  const w = fixture();
  w.api.toggleDesk();
  let tree = w.render();
  let stopped = 0;
  const cx = { ...w.cx, stop_propagation() { stopped++; } };
  w.find(tree, `desk-close-terminal-${address}`).handlers.on_click({}, cx);
  assert.equal(stopped, 1);
  assert.equal(w.desk.selected, `terminal-${address}`);
  assert.equal(w.desk.confirming, address);
  assert.ok(!w.calls.some(([name]) => /close|kill|focus/.test(name)));
  tree = w.render();
  tree.handlers["action:Desk-close"]({}, w.cx);
  assert.deepEqual(w.calls.at(-1), ["pane.close", { pane: address === "t1" ? "p1" : "remote/p" }]);
  assert.equal(w.desk.confirming, null);
  assert.equal(w.api.deskActive(), true);
  await w.flush();
}

// Needs you can close a pane-less sub-agent; adopted agents close their real pane.
for (const adopted of [false, true]) {
  const w = fixture();
  w.terminals.push({ address: "worker", state: "live", parent: "t1" });
  w.agents.push({ address: "worker", status: "blocked", space: "s", tab: "tab", space_name: "Local" });
  if (adopted) w.panes.push({ pane: "worker-pane", terminal: "worker", tab: "tab", parent: "t1" });
  w.api.toggleDesk();
  const tree = w.render();
  w.find(tree, "desk-close-needs-worker").handlers.on_click({}, w.cx);
  w.find(w.render(), "desk-close-needs-worker").handlers.on_click({}, w.cx);
  assert.deepEqual(w.calls.at(-1), adopted ? ["pane.close", { pane: "worker-pane" }] : ["terminal.kill", { terminal: "worker" }]);
  await w.flush();
}

// Escape/movement cancel confirmation; removed terminals, mod-only tabs and hidden Desk are safe.
{
  const w = fixture();
  w.api.toggleDesk();
  const tree = w.render(), close = () => tree.handlers["action:Desk-close"]({}, w.cx);
  close();
  tree.handlers.on_key_down({ key: "escape" }, w.cx);
  assert.equal(w.desk.confirming, null);
  assert.equal(w.api.deskActive(), true);
  close();
  tree.handlers["action:Desk-down"]({}, w.cx);
  assert.equal(w.desk.confirming, null);
  close();
  w.terminals = w.terminals.filter(t => t.address !== "t2");
  close();
  assert.equal(w.desk.confirming, null);
  w.desk.plan.targets.push({ id: "tab-mod", space: "s", tab: "mod" });
  w.desk.selected = "tab-mod";
  close();
  w.api.leaveDesk();
  w.desk.close("t1", w.cx);
  assert.ok(!w.calls.some(([name]) => /close|kill/.test(name)));
  await w.flush();
}

// Resize keeps the selected identity visible; disappearing cards get a valid fallback.
{
  const w = fixture();
  w.desk.height = 200;
  w.api.toggleDesk();
  let tree = w.render();
  w.desk.move("down", w.cx);
  tree.handlers.on_size_change({ width: 650 }, w.cx);
  tree = w.render();
  assert.equal(w.desk.selected, "terminal-t2");
  w.panes = w.panes.filter(p => p.terminal !== "t2");
  w.render();
  assert.equal(w.desk.selected, "terminal-t1");
  w.api.leaveDesk();
  await w.flush();
}

// Wheel and scrollbar scrolling clamp correctly and releasing the thumb ends dragging.
{
  const w = fixture();
  w.desk.height = 200;
  w.api.toggleDesk();
  const tree = w.render(), viewport = w.find(tree, "desk-viewport");
  viewport.handlers.on_scroll_wheel({ delta: { y: -9999 } }, w.cx);
  assert.equal(w.desk.scroll, w.desk.plan.height - 200);
  viewport.handlers.on_scroll_wheel({ delta: { y: 9999 } }, w.cx);
  assert.equal(w.desk.scroll, 0);
  const bar = w.find(tree, "desk-scrollbar");
  bar.handlers.on_mouse_down({ local_position: { y: 150 } }, w.cx);
  assert.ok(w.desk.scroll > 0);
  viewport.handlers.on_mouse_up();
  const offset = w.desk.scroll;
  bar.handlers.on_mouse_move({ local_position: { y: 50 } }, w.cx);
  assert.equal(w.desk.scroll, offset);
  w.api.leaveDesk();
  await w.flush();
}

// Mod-only tabs remain reachable and empty machines contribute their visible height.
{
  const w = fixture();
  const plan = w.api.planDesk([{ name: null, spaces: [{ id: "s", tabs: [{ id: "mod", entries: [] }] }] },
    { name: "empty", spaces: [] }], [], 650);
  assert.ok(plan.targets.some(t => t.id === "tab-mod"));
  assert.ok(plan.height > plan.targets[0].y + plan.targets[0].height);
}

// Alt+N and the status counter share the same action and leave Desk before arrival.
{
  const main = readFileSync(new URL("main.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "").replace("export default class", "class");
  const calls = [];
  let agent = { address: "worker" };
  const sandbox = { View: class {}, nextUp: () => agent, deskActive: () => true,
    leaveDesk: restore => calls.push(["leave", restore]), arrive: address => calls.push(["arrive", address]) };
  vm.runInNewContext(main + "\nglobalThis.WorkspacesView = Workspaces;", sandbox);
  const view = new sandbox.WorkspacesView();
  view.next();
  assert.deepEqual(calls, [["leave", false], ["arrive", "worker"]]);
  agent = null;
  view.next();
  assert.equal(calls.length, 2);
}
console.log("Desk checks passed");
