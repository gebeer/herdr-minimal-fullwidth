// Extra real-session checks, called by the Yazi E2E. Instrumentation only touches deployed
// scratch copies: commands invoke real native View callbacks, never mock host APIs.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const name = 'herdr-minimal-fullwidth';
function patch(file, before, after) {
  const source = readFileSync(file, 'utf8');
  assert.equal(source.split(before).length, 2, `Unique instrumentation point: ${file}`);
  writeFileSync(file, source.replace(before, after));
}
export function prepareParity(home) {
  const browser = join(home, `mods/${name}-tabs/yazi.js`);
  patch(browser, 'if (!terminal) {', 'if (!terminal) {\n          await exec("sleep", ["0.4"]); // Deterministic slow launch, still a real Yazi/core child.');
  const primary = join(home, `mods/${name}/main.js`);
  patch(primary, 'props, keys, shared, window,', 'props, keys, shared, setShared, window,');
  patch(primary, 'if (this.part === "desk") this.desk = new Desk(cx);', `if (this.part === "desk") {
      this.desk = new Desk(cx);
      cx.spawn(async cx => { for (;;) {
        const c = await nextCommand();
        if (c.startsWith("e2e-select-")) this.desk.selected = "terminal-" + c.slice(11);
        if (c === "e2e-right") this.desk.move("right", cx);
        if (c === "e2e-open") this.desk.activate();
        if (c === "e2e-close") this.desk.close(this.desk.plan?.targets.find(t => t.id === this.desk.selected)?.address, cx);
        if (c === "e2e-back") leaveDesk();
        setShared("e2e.desk", { selected: this.desk.selected, confirming: this.desk.confirming,
          plan: this.desk.plan, snaps: this.desk.snaps });
        cx.notify();
      } });
    }`);
  const menu = join(home, `mods/${name}-menu/main.js`);
  patch(menu, 'keys, shared, setShared }', 'keys, shared, setShared, nextCommand }');
  patch(menu, 'this.handle = cx.focus_handle();', `cx.spawn(async cx => { for (;;) {
      const c = await nextCommand();
      if (c === "e2e-machine") this.chooseMachine();
      if (c.startsWith("e2e-row-")) { closeOverlay(props().overlay); this.e2eActions[c.slice(8)]?.(); }
      setShared("e2e.menu", { choosing: this.choosing, agents: this.agents, checked: this.checked, linked: this.linked, machines: machines() });
      cx.notify();
    } });
    this.handle = cx.focus_handle();`);
  patch(menu, 'const t = theme();\n    return h_flex()', 'this.e2eActions ??= {}; this.e2eActions[id] = enabled ? action : null;\n    const t = theme();\n    return h_flex()');
  const annotator = join(home, 'mods/annotator/main.js');
  patch(annotator, 'handleCommand(command, cx) {', `handleCommand(command, cx) {
    if (command === "e2e-add" && this.data) {
      const file = this.data.snapshot.files.find(f => f.path === "demo.txt");
      const row = file?.rows.find(r => r.new != null && r.kind === "add") ?? file?.rows.find(r => r.new != null);
      this.open = file?.path;
      this.selection = row ? { side: "new", start: row.new, end: row.new } : null;
      this.editor.set_value("Disposable line feedback"); this.saveComment(cx);
    }
    if (command === "e2e-note") this.reviewNote.editor.set_value("Disposable general feedback");
    setShared("e2e.review", { props: props(), data: this.data, busy: this.busy, error: this.error,
      snapshotError: this.snapshotError, target: this.currentSession()?.address, sendOpen: this.reviewSendOpen,
      note: this.reviewNote.editor.value(), draft: this.editor.value(), notice: this.notice });`);
  const worktree = join(home, 'mods/pw-worktree/main.js');
  patch(worktree, 'home, notify }', 'home, notify, nextCommand, shared, setShared }');
  patch(worktree, 'try { r = await exec("pw-runtime", [command], { cwd, on, timeout: 600_000 }); }',
    'try { r = await exec("pw-runtime", [command], { cwd, on, timeout: 600_000 }); setShared("e2e.pwCalls", [...(shared("e2e.pwCalls") ?? []), { command, cwd, code: r.code }]); }');
  patch(worktree, 'this.on = this.space()?.machine;', `cx.spawn(async cx => { for (;;) {
      const c = await nextCommand();
      if (c === "e2e-enter") this.key({ key: "enter" }, cx);
      if (c === "e2e-next") this.key({ key: "down" }, cx);
      if (c === "e2e-create") { this.text = "demo-feature"; this.input.set_value(this.text); this.go(cx); }
      setShared("e2e.worktree", { repo: this.repo, list: this.list, error: this.error, busy: this.busy });
      cx.notify();
    } });
    this.on = this.space()?.machine;`);
}

export async function runParity({ app, core, act, eventually, snapshot, env, sandbox }) {
  const data = () => snapshot();
  const probe = async (mod, key) => {
    act(`${mod}.e2e-dump`);
    return (await data()).checks[key];
  };
  const focus = async terminal => {
    act('pane.focus', { terminal });
    await eventually(async () => (await data()).focus?.terminal === terminal, `focus ${terminal}`);
  };
  const run = (binary, args, cwd) => {
    const r = spawnSync(binary, args, { env, cwd, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, `${binary}: ${r.stderr || r.stdout}`); return r.stdout;
  };
  const repo = join(sandbox, 'demo-site'); mkdirSync(repo);
  run('git', ['init', '-b', 'main', repo]);
  writeFileSync(join(repo, 'demo.txt'), 'Original line\n');
  run('git', ['add', '.'], repo);
  run('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-m', 'test: inert fixture'], repo);
  writeFileSync(join(repo, 'demo.txt'), 'Revised line\n');
  const script = join(sandbox, 'demo.py');
  writeFileSync(script, `import os, sys, threading
fifo, received = sys.argv[1:]
def status():
    with os.fdopen(os.open(fifo, os.O_RDWR)) as commands:
        for state in commands:
            print("\\033]7501;app=demo:state=" + state.strip() + "\\033\\\\", flush=True)
threading.Thread(target=status, daemon=True).start()
print("\\033]7501;app=demo:state=idle\\033\\\\", flush=True)
print("Disposable demo session — no model connected", flush=True)
for line in sys.stdin:
    with open(received, "a") as log: log.write(line)
`);
  const demos = [];
  for (const [label, status] of [['Website', 'idle'], ['Docs', 'working'], ['Checks', 'blocked'], ['Notes', 'done']]) {
    const fifo = join(sandbox, `${label}.fifo`), received = join(sandbox, `${label}.received`);
    run('mkfifo', [fifo]);
    const made = act('space.new', { name: label, folder: repo, argv: ['python3', '-u', script, fifo, received] });
    await eventually(async () => (await data()).agents.some(a => a.address === made.terminal), `${label} OSC terminal`);
    demos.push({ ...made, fifo, received, status });
  }
  const source = demos[0]; await focus(source.terminal);
  for (const fixture of demos.slice(1)) {
    writeFileSync(fixture.fifo, 'working\n');
    if (fixture.status !== 'working') {
      await eventually(async () => (await data()).agents.some(a => a.address === fixture.terminal && a.status === 'working'), 'working transition');
      writeFileSync(fixture.fifo, fixture.status + '\n');
    }
    await eventually(async () => (await data()).agents.some(a => a.address === fixture.terminal && a.status === fixture.status), fixture.status);
  }
  const screen = app('status'); assert.deepEqual(screen.errors, []);
  const layout = (await data()).layout;
  assert.equal(layout.children[0].children[0].content.props.panels.length, 0);
  const frame = layout.children[0].children[1].children.find(c => c.id === 'work-body').children[0].content.pane;
  assert.equal(frame.header.content.mod, 'pane'); assert.equal(frame.header.height, 30); assert.equal(frame.lone, true);
  app('shot', join(sandbox, 'preview.png'));
  if (process.env.HERDR_TEST_PREVIEW) cpSync(join(sandbox, 'preview.png'), process.env.HERDR_TEST_PREVIEW);
  act('mod.open', { name: `${name}-menu` });
  await eventually(async () => (await probe(`${name}-menu`, 'menu'))?.checked, 'real installed-agent menu');
  act(`${name}-menu.e2e-machine`);
  await eventually(async () => (await probe(`${name}-menu`, 'menu'))?.choosing, 'machine chooser');
  assert.ok((await probe(`${name}-menu`, 'menu')).machines.some(m => m.name === null && m.layout === 'ready'));
  app('shot', '/tmp/hmf-new-machine-menu.png'); act('overlay.close');
  act(`${name}.desk`);
  await eventually(async () => Object.keys((await probe(name, 'desk'))?.snaps ?? {}).length === 4, 'Desk screen snapshots');
  const before = await probe(name, 'desk');
  assert.ok(before.plan.targets.some(t => t.needs));
  assert.equal(before.selected, `terminal-${source.terminal}`);
  act(`${name}.e2e-right`);
  await eventually(async () => (await probe(name, 'desk'))?.selected !== before.selected, 'real Desk spatial callback');
  app('shot', '/tmp/hmf-desk.png');
  const moved = await probe(name, 'desk');
  const arrival = moved.plan.targets.find(t => t.id === moved.selected);
  act(`${name}.e2e-open`);
  await eventually(async () => (await data()).focus?.terminal === arrival.address, 'Desk Enter callback arrives');
  await focus(source.terminal);
  act(`${name}-tabs.review`);
  await eventually(async () => (await data()).panes.some(p => p.mod === 'annotator'), 'Review tab');
  const review = (await data()).panes.find(p => p.mod === 'annotator');
  // Upstream's fresh full-review preference is Branch; select Uncommitted for this fixture.
  await eventually(async () => (await probe('annotator', 'review'))?.snapshotError, 'fresh comparison needs base');
  act('annotator.scope');
  await eventually(async () => (await probe('annotator', 'review'))?.data?.snapshot?.files.some(f => f.path === 'demo.txt'), 'real helper diff');
  assert.equal((await probe('annotator', 'review')).props.source_target, source.terminal);
  app('shot', '/tmp/hmf-review.png');
  await focus(source.terminal); act(`${name}-tabs.toggle`);
  await eventually(async () => (await data()).focus?.terminal !== source.terminal && (await data()).focus?.pane === null, 'Yazi before Review');
  act(`${name}-tabs.review`);
  await eventually(async () => (await data()).focus?.pane === review.pane, 'Review from Yazi reuses pinned tab');
  assert.equal((await data()).panes.filter(p => p.mod === 'annotator').length, 1);
  act('annotator.e2e-add');
  await eventually(async () => (await probe('annotator', 'review'))?.data?.comments?.some(c => c.body === 'Disposable line feedback'), 'saved line comment');
  assert.ok(!existsSync(source.received), 'Saving never auto-sends');
  act('annotator.submit');
  await eventually(async () => (await probe('annotator', 'review'))?.sendOpen, 'explicit review confirmation');
  act('annotator.e2e-note');
  await eventually(async () => (await probe('annotator', 'review'))?.note === 'Disposable general feedback', 'general note ready');
  act('annotator.submit');
  await eventually(async () => {
    const reviewState = await probe('annotator', 'review');
    assert.equal(reviewState?.error, null);
    return existsSync(source.received) && readFileSync(source.received, 'utf8').includes('Disposable general feedback');
  }, 'source-pinned real delivery');
  assert.match(readFileSync(source.received, 'utf8'), /Disposable line feedback/);
  assert.ok(demos.slice(1).every(t => !existsSync(t.received)), 'No other terminal receives feedback');
  // An ordinary repository exercises the real PW hook's intentional no-op; no DDEV or real site touched.
  await focus(source.terminal);
  const branch = 'demo-feature';
  act('mod.open', { name: `${name}-menu` });
  await eventually(async () => (await probe(`${name}-menu`, 'menu'))?.checked, 'menu ready');
  act(`${name}-menu.e2e-row-worktree`);
  await eventually(async () => (await probe('pw-worktree', 'worktree'))?.repo?.main === repo, 'New worktree uses source checkout');
  act('pw-worktree.e2e-create');
  const checkout = join(env.HOME, '.herdr/worktrees/demo-site', branch);
  await eventually(() => existsSync(join(checkout, 'demo.txt')), 'PW worktree creation');
  await eventually(async () => (await data()).panes.some(p => p.cwd === checkout), 'new worktree space');
  const pane = (await data()).panes.find(p => p.cwd === checkout);
  const linkedSpace = (await data()).spaces.find(s => s.tabs.some(t => t.id === pane.tab));
  await focus(source.terminal);
  act('mod.open', { name: `${name}-menu` });
  await eventually(async () => (await probe(`${name}-menu`, 'menu'))?.checked, 'menu ready for open');
  act(`${name}-menu.e2e-row-worktree-open`);
  await eventually(async () => (await probe('pw-worktree', 'worktree'))?.list?.length === 2, 'Open worktree list');
  // Select the linked checkout through the real dialog key handler (main checkout is first).
  act('pw-worktree.e2e-next'); act('pw-worktree.e2e-enter');
  await eventually(async () => (await data()).focus?.space === linkedSpace.id, 'reuse linked checkout space');
  act('mod.open', { name: `${name}-menu` });
  await eventually(async () => (await probe(`${name}-menu`, 'menu'))?.linked, 'linked checkout enables Remove');
  act(`${name}-menu.e2e-row-worktree-remove`);
  await eventually(async () => (await probe('pw-worktree', 'worktree'))?.repo?.linked, 'Remove worktree loaded');
  act('pw-worktree.e2e-enter');
  await eventually(() => !existsSync(checkout), 'PW down and worktree removal');
  assert.deepEqual((await data()).checks.pwCalls, [{ command: 'guard', cwd: checkout, code: 0 }, { command: 'down', cwd: checkout, code: 0 }], 'Both hooks actually executed through the real pw-runtime CLI');
  await focus(source.terminal);
  // Closing a tab's last pane also gets Herdr's native tab/space confirmation; use a split here.
  const closable = act('terminal.open', { place: 'right', folder: repo, argv: ['/bin/bash', '--noprofile', '--norc'] });
  await focus(closable.terminal);
  await focus(source.terminal);
  act(`${name}.desk`);
  await eventually(async () => (await probe(name, 'desk'))?.plan?.targets?.length > 0, 'Desk reopened');
  act(`${name}.e2e-select-${source.terminal}`); act(`${name}.e2e-open`);
  await eventually(async () => (await data()).panes.find(p => p.terminal === source.terminal)?.zoomed, 'Desk arrival zooms split source');
  act('pane.zoom');
  act(`${name}.desk`);
  await eventually(async () => (await probe(name, 'desk'))?.plan?.targets?.some(t => t.address === closable.terminal), 'Desk split close target');
  act(`${name}.e2e-select-${closable.terminal}`);
  act(`${name}.e2e-close`);
  assert.equal((await probe(name, 'desk')).confirming, closable.terminal);
  assert.ok(core('ls', '--json').terminals.some(t => t.address === closable.terminal && t.state === 'live'));
  act(`${name}.e2e-close`);
  await eventually(() => !core('ls', '--json').terminals.some(t => t.address === closable.terminal && t.state === 'live'), 'confirmed Desk close');
  act(`${name}.e2e-back`);
  const noAgent = act('space.new', { name: 'Shell review', folder: repo, argv: ['/bin/bash', '--noprofile', '--norc'] });
  await focus(noAgent.terminal);
  act(`${name}-tabs.review`);
  await eventually(async () => (await data()).panes.filter(p => p.mod === 'annotator').length === 2, 'separate shell Review');
  const shellReview = (await data()).panes.find(p => p.mod === 'annotator' && p.pane !== review.pane);
  await eventually(async () => (await data()).focus?.pane === shellReview.pane, 'shell review focus');
  await eventually(async () => {
    const state = await probe('annotator', 'review');
    return state?.props?.source_target === null && !state?.target;
  }, 'no agent means no send target');
  await focus(noAgent.terminal);
  act(`${name}-tabs.toggle`);
  act('space.select', { id: source.space });
  await eventually(async () => (await data()).terminals.some(t => t.state === 'live' && t.labels?.['mod.herdr-minimal-fullwidth.yazi.owner'] === noAgent.terminal), 'slow real browser launches');
  assert.equal((await data()).focus?.space, source.space, 'Late launch never steals navigation');
  assert.equal((await data()).layout.children[0].children[1].active, 'work-body');
  assert.deepEqual(app('status').errors, []);
  act('layout.switch', { name: 'main' });
  await eventually(() => app('status').layout === 'main', 'return to main');
  console.log('PASS: real all-status Desk snapshots/spatial/confirmed-close callbacks, menu/machine chooser, Review terminal/Yazi reuse and explicit source-only comment+note delivery, PW create/open/remove (non-opted-in no-op hooks), return to main. Native physical keys/clicks not simulated.');
}
