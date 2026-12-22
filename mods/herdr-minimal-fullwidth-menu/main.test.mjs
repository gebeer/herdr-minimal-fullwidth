import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./main.js", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "").replace("export default class", "class");
const copy = value => JSON.parse(JSON.stringify(value));

function fixture(current = null) {
  const w = {
    machines: [{ name: null, layout: "ready" }, { name: "testhost", layout: "ready" },
      { name: "offline", layout: "unavailable" }, { name: "starting", layout: "loading" }],
    calls: [], closed: [],
  };
  // Keep real callbacks while ignoring native styling, as in the other mod tests.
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
        if (key.startsWith("on_")) data.handlers[key] = args[0];
        return proxy;
      };
    } });
    return proxy;
  };
  const sandbox = {
    View: class {}, div: element, h_flex: element, v_flex: element, svg: element, image: element,
    spaces: () => [{ id: "space", active: true, machine: current }], machines: () => w.machines,
    theme: () => ({}), props: () => ({ overlay: "menu" }), keys: () => [],
    closeOverlay: id => w.closed.push(id), run: (name, args) => w.calls.push([name, copy(args)]),
    openOverlay: spec => w.calls.push(["overlay", copy(spec)]), panes: () => [],
  };
  vm.runInNewContext(source + "\nglobalThis.Menu = NewMenu;", sandbox);
  w.menu = new sandbox.Menu();
  w.menu.agents = [];
  w.cx = { notify() {}, stop_propagation() {} };
  w.click = node => node.handlers.on_click({}, w.cx);
  w.key = key => w.menu.render().handlers.on_key_down({ key, modifiers: {} }, w.cx);
  w.find = (node, name) => {
    if (!node || typeof node === "string") return;
    if (node.name === name) return node;
    for (const child of node.nodes) { const found = w.find(child, name); if (found) return found; }
  };
  return w;
}

// Only installed agents render; numeric shortcuts still match the visible list.
{
  const w = fixture("testhost");
  w.menu.agents = [
    { key: "missing", name: "Missing", installed: false },
    { key: "pi", name: "Pi", installed: true, run: ["pi"] },
  ];
  assert.equal(w.find(w.menu.render(), "missing"), undefined);
  assert.ok(w.find(w.menu.render(), "pi"));
  w.key("1");
  assert.deepEqual(w.calls, [["tab.new", { name: "Pi", space: "space", argv: ["pi"] }]]);
  w.menu.agents = [w.menu.agents[0]];
  w.menu.checked = true;
  const content = node => typeof node === "string" ? node : node.nodes.map(content).join(" ");
  assert.match(content(w.menu.render()), /No installed agents/);
  w.menu.checked = false;
  assert.match(content(w.menu.render()), /Checking installed agents/);
  w.menu.failed = true;
  assert.match(content(w.menu.render()), /Could not load agents/);
}

// New space reveals the chooser without closing the popup or launching a terminal.
{
  const w = fixture();
  w.click(w.find(w.menu.render(), "space"));
  assert.equal(w.menu.choosing, true);
  assert.equal(w.closed.length, 0);
  assert.equal(w.calls.length, 0);
  w.key("enter");
  assert.deepEqual(w.calls, [["space.new", { machine: "" }]]);
  assert.deepEqual(w.closed, ["menu"]);
}

// Enter defaults to the current machine; switching to local is always explicit.
{
  const w = fixture("testhost");
  w.menu.chooseMachine();
  w.key("enter");
  assert.deepEqual(w.calls, [["space.new", { machine: "testhost" }]]);
  w.calls = [];
  w.key("up");
  w.key("enter");
  assert.deepEqual(w.calls, [["space.new", { machine: "" }]]);
}

// Arrow keys wrap across ready machines only; pointer activation uses the row's target.
{
  const w = fixture();
  w.menu.chooseMachine();
  w.key("up");
  assert.equal(w.menu.machine, "testhost");
  w.key("down");
  assert.equal(w.menu.machine, null);
  w.click(w.find(w.menu.render(), "machine-1"));
  assert.deepEqual(w.calls, [["space.new", { machine: "testhost" }]]);
}

// Disabled and stale rows cannot create a space or silently fall back to local.
{
  const w = fixture();
  w.menu.chooseMachine();
  const view = w.menu.render();
  w.click(w.find(view, "machine-2"));
  w.click(w.find(view, "machine-3"));
  w.machines[1].layout = "unavailable";
  w.click(w.find(view, "machine-1"));
  assert.equal(w.calls.length, 0);
  assert.equal(w.closed.length, 0);
  w.machines.forEach(m => { m.layout = "unavailable"; });
  w.key("enter");
  w.key("down");
  assert.equal(w.calls.length, 0);
}

// Losing the selected remote connection never changes Enter's target to local.
{
  const w = fixture("testhost");
  w.menu.chooseMachine();
  w.machines[1].layout = "unavailable";
  w.key("enter");
  assert.equal(w.menu.machine, "testhost");
  assert.equal(w.calls.length, 0);
  w.key("down");
  w.key("enter");
  assert.deepEqual(w.calls, [["space.new", { machine: "" }]]);
}

// Back returns to the unchanged menu; terminal creation still targets the active space.
{
  const w = fixture("testhost");
  w.menu.chooseMachine();
  w.key("left");
  assert.equal(w.menu.choosing, false);
  w.click(w.find(w.menu.render(), "terminal"));
  assert.deepEqual(w.calls, [["tab.new", { space: "space" }]]);
}
// Worktree rows open pw-worktree when installed, else the shipped mod; Remove needs a linked worktree.
for (const mod of ["pw-worktree", "worktree"]) {
  const w = fixture();
  w.click(w.find(w.menu.render(), "worktree"));
  assert.equal(w.calls.length, 0, "no dialog before detection");
  w.menu.worktreeMod = mod;
  w.click(w.find(w.menu.render(), "worktree-remove"));
  assert.equal(w.calls.length, 0);
  w.menu.linked = true;
  w.click(w.find(w.menu.render(), "worktree-remove"));
  w.click(w.find(w.menu.render(), "worktree"));
  assert.deepEqual(w.calls.map(c => [c[1].mod, c[1].props.action]), [[mod, "remove"], [mod, "new"]]);
  assert.deepEqual(w.calls[0][1].props, { space: "space", action: "remove" });
}
console.log("herdr-minimal-fullwidth-menu tests passed");
