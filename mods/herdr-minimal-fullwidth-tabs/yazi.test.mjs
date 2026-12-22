// Real E2E: isolated app home, core session and Weston display. No mocks.
import assert from 'node:assert/strict';
import { deploy } from '../../tests/deploy.mjs';
import { prepareParity, runParity } from '../../tests/parity.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const canonical = readFileSync(join(project, 'layouts/herdr-minimal-fullwidth.json'), 'utf8');
const sandbox = mkdtempSync(join(tmpdir(), 'yazi-e2e-'));
const home = join(sandbox, 'app');
const runtime = join(sandbox, 'run');
mkdirSync(runtime, { mode: 0o700 });
mkdirSync(join(home, 'mods'), { recursive: true });
mkdirSync(join(home, 'layouts'));
const env = { ...process.env, HC_SESSION: 'yazi-e2e',
  HERDR_APP_HOME: home, XDG_RUNTIME_DIR: runtime, HERDR_TELEMETRY: '0',
  XDG_CONFIG_HOME: join(sandbox, 'config'), XDG_CACHE_HOME: join(sandbox, 'cache'),
  XDG_STATE_HOME: join(sandbox, 'state') };
for (const name of ['DISPLAY', 'ZED_HEADLESS', 'HC_TERMINAL_ID', 'HC_SOCKET']) delete env[name];
env.WAYLAND_DISPLAY = 'yazi-e2e';
deploy(project, sandbox, home, env);
const layout = JSON.parse(readFileSync(join(home, 'layouts/herdr-minimal-fullwidth.json'), 'utf8'));
function find(node, id) {
  if (node.id === id) return node;
  for (const child of node.children || []) { const found = find(child, id); if (found) return found; }
}
find(layout, 'work-area').active = 'work-body';
find(layout, 'work').children.push({ id: 'probe', type: 'block', size: { px: 1 }, content: { mod: 'e2e-probe' } });
writeFileSync(join(home, 'layouts/herdr-minimal-fullwidth.json'), JSON.stringify(layout));
writeFileSync(join(home, 'settings.json'), JSON.stringify({ telemetry: false, sounds: { enabled: false }, appearance: 'dark' }));
writeFileSync(join(home, 'shared.json'), JSON.stringify({ 'frame.welcomed': 'skipped' }));
// The actual installer has already merged the layout-scoped shortcut fragment.

// Inspect real host data and the exact shared discovery code used by Peek/Desk.
const probe = join(home, 'mods/e2e-probe');
mkdirSync(probe);
for (const file of ['lib.js', 'state.js']) cpSync(join(project, 'mods/herdr-minimal-fullwidth', file), join(probe, file));
writeFileSync(join(probe, 'mod.json'), '{"place":"none"}');
writeFileSync(join(probe, 'main.js'), `
import { View, div } from "gpui-kit";
import { spaces, agents, shared, panes, terminals, focused, layout, nextCommand, appHome, readTextFile, writeTextFile } from "herdr";
import { entries } from "./lib.js";
export default class Probe extends View {
  init(_props, cx) {
    this.sequence = 0;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        const path = appHome() + "/e2e.json";
        const data = { command, sequence: ++this.sequence, focus: focused(), layout: layout(), panes: panes(),
          spaces: spaces(), agents: agents(), checks: { desk: shared("e2e.desk"), menu: shared("e2e.menu"), review: shared("e2e.review"), worktree: shared("e2e.worktree"), pwCalls: shared("e2e.pwCalls") },
          terminals: terminals(), entries: spaces().flatMap(s => s.tabs.flatMap(t => entries(t))) };
        await writeTextFile(path, JSON.stringify(data), await readTextFile(path));
      }
    });
  }
  render() { return div(); }
}
`);
function command(binary, args) {
  const result = spawnSync(binary, args, { env, encoding: 'utf8', timeout: 15000 });
  if (result.status !== 0) throw Error(`${binary} ${args.join(' ')}: ${result.stderr || result.stdout || result.error}`);
  if (binary === 'herdr-app' && args[0] === 'shot') return result.stdout.trim();
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}
const app = (...args) => command('herdr-app', args);
const core = (...args) => command('hc', args);
const act = (name, args = {}) => app('do', name, JSON.stringify(args));
async function eventually(check, description) {
  const deadline = Date.now() + 15000;
  let lastError;
  do {
    try { const result = await check(); if (result) return result; } catch (error) { lastError = error; }
    // Bounded assertions on asynchronous native UI/core state, not fixed startup sleeps.
    await delay(100);
  } while (Date.now() < deadline);
  throw Error(`Timed out: ${description}${lastError ? `; ${lastError.message}` : ''}`);
}
let sequence = 0;
async function snapshot() {
  act('e2e-probe.dump');
  return eventually(() => {
    const data = JSON.parse(readFileSync(join(home, 'e2e.json'), 'utf8'));
    if (data.sequence <= sequence) return false;
    sequence = data.sequence;
    return data;
  }, 'live probe snapshot');
}
const browsers = data => data.terminals.filter(t => t.state === 'live' && t.labels?.['mod.herdr-minimal-fullwidth.yazi.owner']);
async function browserFor(owner) {
  return eventually(async () => {
    const data = await snapshot();
    const browser = browsers(data).find(t => t.labels['mod.herdr-minimal-fullwidth.yazi.owner'] === owner);
    return browser && data.focus?.terminal === browser.address && browser;
  }, `visible browser for ${owner}`);
}
const area = data => find(data.layout, 'work-area').active;
const alive = address => core('ls', '--json').terminals.some(t => t.address === address && t.state === 'live');
const cwd = browser => core('get', browser.address, '--json').foreground?.cwd;
let log = '';
const compositor = spawn('weston', ['--backend=headless', '--shell=kiosk-shell.so', '--renderer=pixman',
  '--no-config', '--idle-time=0', '--width=1280', '--height=800', '--fake-seat', '--socket=yazi-e2e'],
  { env, stdio: ['ignore', 'pipe', 'pipe'] });
compositor.on('error', error => { log += String(error); });
compositor.stdout.on('data', data => { log += data; });
compositor.stderr.on('data', data => { log += data; });
let window;
try {
  await eventually(() => existsSync(join(runtime, env.WAYLAND_DISPLAY)), 'isolated Weston display (requires weston)');
  for (const name of ['herdr-minimal-fullwidth', 'herdr-minimal-fullwidth-tabs', 'herdr-minimal-fullwidth-menu', 'herdr-minimal-fullwidth-toast', 'herdr-minimal-fullwidth-pane', 'herdr-minimal-fullwidth-pane-menu', 'herdr-minimal-fullwidth-review']) {
    const check = spawnSync('herdr-app', ['check', join(home, 'mods', name)], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(check.status, 0, `${name}: ${check.stderr || check.stdout}`);
  }
  prepareParity(home);
  window = spawn('herdr-app', [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  window.stdout.on('data', data => { log += data; });
  window.stderr.on('data', data => { log += data; });
  const ready = await eventually(() => app('status'), 'isolated Herdr startup');
  for (const id of ready.overlays) act('overlay.close', { id });
  act('layout.switch', { name: 'herdr-minimal-fullwidth' });
  await eventually(() => app('status').layout === 'herdr-minimal-fullwidth', 'custom layout');
  assert.equal(area(await snapshot()), 'work-body', 'Fresh install starts on work-body');
  assert.equal(find((await snapshot()).layout, 'yazi-view'), undefined, 'No stale browser terminal block');
  const aDir = join(sandbox, "a site's files"), nextDir = join(aDir, 'templates'), bDir = join(sandbox, 'agent-project');
  mkdirSync(nextDir, { recursive: true }); mkdirSync(bDir);
  const a = act('space.new', { name: 'Yazi E2E', folder: aDir, argv: ['/bin/bash', '--noprofile', '--norc'] });
  await eventually(async () => (await snapshot()).focus?.terminal === a.terminal, 'source A focus');
  const aPane = (await snapshot()).panes.find(p => p.terminal === a.terminal).pane;
  assert.equal(browsers(await snapshot()).length, 0, 'No browser on Space creation');
  act('herdr-minimal-fullwidth-tabs.toggle');
  const browserA = await browserFor(a.terminal);
  await eventually(() => cwd(browserA) === aDir, 'cold source CWD');
  const child = core('get', browserA.address, '--json');
  assert.equal(child.parent, a.terminal); assert.equal(child.die_with_parent, true);
  act('herdr-minimal-fullwidth-tabs.toggle');
  await eventually(async () => (await snapshot()).focus?.terminal === a.terminal, 'hide restores source focus');
  assert.ok(alive(browserA.address), 'Hide preserves browser');
  core('send', a.terminal, `cd -- '${nextDir.replaceAll("'", "'\\''")}'`);
  await eventually(async () => (await snapshot()).focus?.cwd === nextDir, 'source CWD change');
  act('herdr-minimal-fullwidth-tabs.toggle');
  assert.equal((await browserFor(a.terminal)).address, browserA.address, 'Reuse after CWD change');
  await eventually(() => cwd(browserA) === nextDir, 'real targeted DDS navigation');
  act('herdr-minimal-fullwidth-tabs.toggle');
  await eventually(async () => (await snapshot()).focus?.terminal === a.terminal, 'source focus');
  const b = act('terminal.open', { place: 'right', folder: bDir, argv: ['pi'] });
  await eventually(async () => {
    const data = await snapshot();
    return data.focus?.terminal === b.terminal && data.terminals.some(t => t.address === b.terminal && t.program?.agent);
  }, 'real agent pane startup and focus');
  assert.equal(browsers(await snapshot()).length, 1, 'No browser on adding agent pane');
  act('herdr-minimal-fullwidth-tabs.toggle');
  const browserB = await browserFor(b.terminal);
  await eventually(() => cwd(browserB) === bDir, 'agent pane browser CWD');
  assert.notEqual(browserB.address, browserA.address);
  assert.notEqual(browserB.labels['mod.herdr-minimal-fullwidth.yazi.client'], browserA.labels['mod.herdr-minimal-fullwidth.yazi.client']);
  assert.equal(cwd(browserA), nextDir, 'Opening B does not move A');
  const helper = core('run', '--json', '--bg', '--parent', b.terminal, '--no-notify', '--', 'sleep', '60');
  const discovery = await eventually(async () => {
    const data = await snapshot(); return data.entries.some(e => e.terminal === helper.address) && data;
  }, 'real child discovery');
  assert.ok(!discovery.entries.some(e => [browserA.address, browserB.address].includes(e.terminal)), 'No Yazi sub-agent cards');
  act('herdr-minimal-fullwidth-tabs.toggle');
  await eventually(async () => (await snapshot()).focus?.terminal === b.terminal, 'hide B');
  act('herdr-minimal-fullwidth.desk');
  await eventually(async () => area(await snapshot()) === 'desk-view', 'Desk opens');
  act('herdr-minimal-fullwidth-tabs.close-pane');
  await eventually(async () => area(await snapshot()) === 'work-body', 'close shortcut dismisses Desk');
  assert.ok(alive(a.terminal) && alive(b.terminal), 'Desk close leaves sources alive');
  act('pane.focus', { pane: aPane });
  await eventually(async () => (await snapshot()).focus?.terminal === a.terminal, 'focus A again');
  act('herdr-minimal-fullwidth-tabs.toggle');
  assert.equal((await browserFor(a.terminal)).address, browserA.address, 'A retains its own browser');
  act('herdr-minimal-fullwidth.desk');
  await eventually(async () => area(await snapshot()) === 'desk-view', 'Desk from Yazi');
  act('herdr-minimal-fullwidth.desk');
  assert.equal((await browserFor(a.terminal)).address, browserA.address, 'Desk returns to exact Yazi browser');
  act('herdr-minimal-fullwidth-tabs.close-tab');
  await eventually(async () => (await snapshot()).focus?.terminal === a.terminal, 'close-tab shortcut only hides Yazi');
  assert.ok(alive(browserA.address) && alive(a.terminal));
  act('herdr-minimal-fullwidth-tabs.toggle');
  await browserFor(a.terminal);
  app('shot', '/tmp/yazi-per-terminal-e2e.png');
  core('keys', browserA.address, 'q');
  await eventually(async () => area(await snapshot()) === 'work-body' && !alive(browserA.address), 'q ends browser only');
  assert.ok(alive(a.terminal));
  act('pane.focus', { pane: aPane });
  await eventually(async () => (await snapshot()).focus?.terminal === a.terminal, 'source focus after q');
  act('herdr-minimal-fullwidth-tabs.toggle');
  const replacement = await browserFor(a.terminal);
  assert.notEqual(replacement.address, browserA.address, 'Recreate after q');
  act('pane.close', { pane: aPane });
  await eventually(() => !alive(a.terminal) && !alive(replacement.address), 'native owner cleanup');
  assert.ok(alive(b.terminal) && alive(browserB.address), 'Owner A close preserves B');
  act('space.close', { id: a.space, confirmed: true });
  await eventually(() => !alive(b.terminal) && !alive(browserB.address), 'Space close ends remaining browser');
  assert.deepEqual(app('status').errors, []);
  await runParity({ app, core, act, eventually, snapshot, env, sandbox });
  assert.equal(readFileSync(join(project, 'layouts/herdr-minimal-fullwidth.json'), 'utf8'), canonical, 'Real Yazi layout.set never mutates canonical source');
  console.log('PASS: on-demand shell/agent browsers, live CWD navigation and reuse, hide/focus, child-card filtering, Desk close, q/recreate, owner/Space cleanup.');
  console.log('Native screenshot: /tmp/yazi-per-terminal-e2e.png');
} catch (error) {
  try {
    writeFileSync('/tmp/yazi-per-terminal-e2e-failure.json', JSON.stringify({
      status: app('status'), data: await snapshot(), core: core('ls', '--json'),
    }, null, 2));
    app('shot', '/tmp/yazi-per-terminal-e2e-failure.png');
  } catch {}
  throw error;
} finally {
  try { act('window.close'); } catch {}
  if (window && window.exitCode === null) {
    await Promise.race([new Promise(resolve => window.once('exit', resolve)), delay(3000)]);
    if (window.exitCode === null) window.kill('SIGTERM');
  }
  // This environment names only our throwaway core; never stop the user's core.
  try { core('server', 'stop'); } catch {}
  compositor.kill('SIGTERM');
  writeFileSync('/tmp/yazi-per-terminal-e2e.log', log);
  rmSync(sandbox, { recursive: true, force: true });
}
