import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import * as review from "./review.js";

function harness(machine = null) {
  const prefix = machine ? `${machine}/` : "";
  const state = {
    commands: [],
    shared: {},
    jobs: [],
    failure: false,
    repo: "/checkout",
    tabs: [{ id: `${prefix}t1`, active: true }],
    panes: [{ pane: `${prefix}p1`, tab: `${prefix}t1`, terminal: `${prefix}a1`, cwd: "/checkout", app: "antigravity" }],
    agents: [{ address: `${prefix}a1`, space: `${prefix}s1`, tab: `${prefix}t1`, pane: `${prefix}p1`, app: "antigravity" }],
    terminals: [],
  };
  const owner = {};
  const cx = { notify() {}, spawn(fn) { state.jobs.push(() => fn(cx)); } };
  const context = {
    ...review,
    spaces: () => [{ id: `${prefix}s1`, active: true, machine, folder: state.repo, tabs: state.tabs }],
    panes: () => state.panes,
    focused: () => ({ space: `${prefix}s1`, tab: `${prefix}t1`, pane: `${prefix}p1`, terminal: `${prefix}a1`, cwd: state.repo }),
    agents: () => state.agents,
    terminals: () => state.terminals,
    shared: key => state.shared[key],
    setShared: (key, value) => { state.shared[key] = value; },
    run: (name, args) => state.commands.push({ name, args }),
    exec: async (binary, argv) => {
      state.commands.push({ binary, argv });
      if (state.failure) throw new Error("offline");
      const n = state.commands.filter(c => c.binary).length + 1;
      return { code: 0, stdout: JSON.stringify({ tab: `t${n}`, pane: `p${n}` }) };
    },
  };
  const source = readFileSync(new URL("./launcher.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "").replace("export function openReview", "function openReview");
  vm.runInNewContext(source, context);
  return {
    state,
    owner,
    click: focus => context.openReview(owner, cx, focus),
    drain: async () => { while (state.jobs.length) await state.jobs.shift()(); },
  };
}

for (const machine of [null, "remote"]) {
  test(`direct review pins source terminal and registers in shared("review.tabs") (${machine ?? "local"})`, async () => {
    const h = harness(machine);
    h.click();
    h.click();
    await h.drain();
    assert.equal(h.state.commands.length, 2, "duplicate click creates one tab");
    const args = JSON.parse(h.state.commands[0].argv[2]);
    const prefix = machine ? `${machine}/` : "";
    assert.equal(args.mod, "herdr-minimal-fullwidth-review");
    assert.equal(args.props.mode, "response");
    assert.deepEqual(args.props.source, {
      terminal: `${prefix}a1`,
      pane: `${prefix}p1`,
      space: `${prefix}s1`,
      tab: `${prefix}t1`,
      cwd: "/checkout",
      machine,
      app: "antigravity",
    });
    assert.equal(h.state.commands[1].name, "pane.focus");
    assert.equal(h.state.commands[1].args.pane, `${prefix}p2`);
    assert.equal(h.state.shared["review.tabs"][`${prefix}a1`].tab, `${prefix}t2`);
  });
}

test("missing terminal does not create a tab; failed launch allows explicit retry", async () => {
  const h = harness();
  h.state.panes = [];
  h.state.agents = [];
  h.click({ space: "s1", tab: "t1", pane: null, terminal: null });
  await h.drain();
  assert.equal(h.state.commands.length, 0);
  assert.equal(h.owner.reviewError, "Focus a terminal or agent");

  h.state.panes = [{ pane: "p1", tab: "t1", terminal: "a1", cwd: "/checkout", app: "pi" }];
  h.state.failure = true;
  h.click();
  await h.drain();
  assert.match(h.owner.reviewError, /offline/);
  assert.equal(h.owner.openingReview, false);

  h.state.failure = false;
  h.click();
  await h.drain();
  assert.equal(h.owner.reviewError, null);
  assert.equal(h.state.commands.at(-1).name, "pane.focus");
});

test("reuses Review tab per source.terminal without clobbering other terminals", async () => {
  const h = harness();
  h.state.panes.push({ pane: "pB", tab: "t1", terminal: "aB", cwd: "/other", app: "claude-code" });
  h.click({ space: "s1", tab: "t1", pane: "p1", terminal: "a1", cwd: "/checkout" });
  await h.drain();
  h.state.tabs.push({ id: "t2" });
  h.state.panes.push({ tab: "t2", pane: "p2", mod: "herdr-minimal-fullwidth-review" });

  // Clicking again for a1 reuses t2/p2.
  h.click({ space: "s1", tab: "t1", pane: "p1", terminal: "a1", cwd: "/checkout" });
  await h.drain();
  assert.equal(h.state.commands.filter(c => c.binary).length, 1);
  assert.equal(h.state.commands.at(-1).args.pane, "p2");

  // Reviewing aB opens a separate Review tab and preserves a1's registration.
  h.click({ space: "s1", tab: "t1", pane: "pB", terminal: "aB", cwd: "/other" });
  await h.drain();
  h.state.tabs.push({ id: "t3" });
  h.state.panes.push({ tab: "t3", pane: "p3", mod: "herdr-minimal-fullwidth-review" });
  assert.equal(h.state.commands.filter(c => c.binary).length, 2);
  assert.equal(h.state.shared["review.tabs"]["a1"].tab, "t2");
  assert.equal(h.state.shared["review.tabs"]["aB"].tab, "t3");

  // Closing t2 prunes a1 cleanly and lets a1 open a new Review tab.
  h.state.tabs = h.state.tabs.filter(t => t.id !== "t2");
  h.state.panes = h.state.panes.filter(p => p.tab !== "t2");
  h.click({ space: "s1", tab: "t1", pane: "p1", terminal: "a1", cwd: "/checkout" });
  await h.drain();
  assert.equal(h.state.commands.filter(c => c.binary).length, 3);
  assert.equal(h.state.shared["review.tabs"]["aB"].tab, "t3");
});

test("Yazi supplies the source pane even before Herdr's focus update lands", () => {
  const calls = [];
  const sourcePane = { pane: "p1", terminal: "source-agent", cwd: "/live", tab: "tab1" };
  const source = readFileSync(new URL("./main.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "").replace("export default class Tabs", "class Tabs");
  const context = {
    View: class {},
    focused: () => ({ space: "s1", tab: "tab1", pane: null, terminal: "browser", cwd: "/browser" }),
    panes: () => [sourcePane],
    openReview: (_owner, _cx, focus) => calls.push(focus),
  };
  vm.runInNewContext(source + "\nglobalThis.Tabs = Tabs;", context);
  const tabs = new context.Tabs();
  let hidden = false;
  tabs.yazi = { returnTerminal: "source-agent", active: () => true, hide: () => { hidden = true; } };
  tabs.review({});
  assert.equal(hidden, true);
  assert.equal(calls[0].terminal, "source-agent");
  assert.equal(calls[0].pane, "p1");
  assert.equal(calls[0].cwd, "/live");
  assert.ok(source.includes('Button.new("panel-yazi")'));
  assert.ok(source.includes('Button.new("panel-review")'));
  assert.ok(source.includes('if (command === "review") this.review(cx)'));
});
