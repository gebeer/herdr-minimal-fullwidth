// Real E2E: private Herdr/core and headless Weston; no model calls or mocks.
import assert from 'node:assert/strict';
import { deploy } from '../../tests/deploy.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sandbox = mkdtempSync(join(tmpdir(), 'toast-e2e-'));
const home = join(sandbox, 'app'), runtime = join(sandbox, 'run');
mkdirSync(runtime, { mode: 0o700 });
mkdirSync(join(home, 'mods'), { recursive: true });
mkdirSync(join(home, 'layouts'));
const env = { ...process.env, HC_SESSION: 'toast-e2e', HERDR_APP_HOME: home,
  XDG_RUNTIME_DIR: runtime, XDG_CONFIG_HOME: join(sandbox, 'config'),
  XDG_CACHE_HOME: join(sandbox, 'cache'), XDG_STATE_HOME: join(sandbox, 'state'),
  WAYLAND_DISPLAY: 'toast-e2e', HERDR_TELEMETRY: '0' };
for (const key of ['DISPLAY', 'ZED_HEADLESS', 'HC_TERMINAL_ID', 'HC_SOCKET', 'NIRI_SOCKET']) delete env[key];
deploy(project, sandbox, home, env);
const layout = JSON.parse(readFileSync(join(home, 'layouts/herdr-minimal-fullwidth.json'), 'utf8'));
assert.equal(layout.toast, 'herdr-minimal-fullwidth-toast');
const area = layout.children[0].children.find(n => n.id === 'work-area');
area.active = 'work-body';
area.children = area.children.filter(n => n.id !== 'yazi-view');
layout.children[0].children.push({ id: 'probe', type: 'block', size: { px: 1 }, content: { mod: 'toast-probe' } });
writeFileSync(join(home, 'layouts/herdr-minimal-fullwidth.json'), JSON.stringify(layout));
writeFileSync(join(home, 'settings.json'), JSON.stringify({ telemetry: false, sounds: { enabled: false } }));
writeFileSync(join(home, 'shared.json'), JSON.stringify({ 'frame.welcomed': 'skipped' }));

// Observe real notification props in the sandbox only; production filtering/rendering is unchanged.
const toast = join(home, 'mods/herdr-minimal-fullwidth-toast/main.js');
writeFileSync(toast, 'import { shared, setShared } from "herdr";\n' + readFileSync(toast, 'utf8')
  .replace('export default class Toast extends View {', `export default class Toast extends View {
  init() { setShared("toast-test.notes", [...(shared("toast-test.notes") ?? []), props()]); }`));
const probe = join(home, 'mods/toast-probe');
mkdirSync(probe);
writeFileSync(join(probe, 'mod.json'), '{"place":"none"}');
writeFileSync(join(probe, 'main.js'), `
import { View, div } from "gpui-kit";
import { agents, props, shared, notify, nextCommand, appHome, readTextFile, writeTextFile } from "herdr";
export default class Probe extends View {
  init(_props, cx) {
    this.sequence = 0;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "info" || command === "error" || command === "login") {
          this.posted = notify({ title: "Toast E2E " + command,
            body: command === "login" ? "testhost needs login; run hc machine login testhost" : "Keep this visible",
            level: command === "info" ? "info" : "error",
            action: { name: "app.settings", args: { section: "alerts" } } });
        }
        const path = appHome() + "/probe.json";
        await writeTextFile(path, JSON.stringify({ sequence: ++this.sequence, posted: this.posted,
          agents: agents(), notes: shared("toast-test.notes") ?? [] }), await readTextFile(path));
      }
    });
  }
  render() { return div(); }
}
`);
// A real terminal reporting OSC 7501, driven through a FIFO instead of model tokens.
const fifo = join(sandbox, 'status.fifo'), script = join(sandbox, 'agent.py');
assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
writeFileSync(script, `import os, sys
with os.fdopen(os.open(sys.argv[1], os.O_RDWR)) as commands:
    print("\\033]7501;state=idle\\033\\\\", flush=True)
    for state in commands:
        print("\\033]7501;state=" + state.strip() + "\\033\\\\", flush=True)
`);
function command(binary, args) {
  const result = spawnSync(binary, args, { env, encoding: 'utf8', timeout: 15000 });
  if (result.status !== 0) throw Error(`${binary} ${args.join(' ')}: ${result.stderr || result.stdout || result.error}`);
  return binary === 'herdr-app' && args[0] === 'shot' ? result.stdout.trim()
    : result.stdout.trim() ? JSON.parse(result.stdout) : null;
}
const app = (...args) => command('herdr-app', args);
const core = (...args) => command('hc', args);
const act = (name, args = {}) => app('do', name, JSON.stringify(args));
async function eventually(check, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  do {
    try { const result = await check(); if (result) return result; } catch (error) { lastError = error; }
    await delay(100);
  } while (Date.now() < deadline);
  throw Error(`Timed out: ${description}${lastError ? '; ' + lastError.message : ''}`);
}
let sequence = 0;
async function snapshot() {
  act('toast-probe.dump');
  return eventually(() => {
    const data = JSON.parse(readFileSync(join(home, 'probe.json'), 'utf8'));
    if (data.sequence <= sequence) return false;
    sequence = data.sequence;
    return data;
  }, 'native probe snapshot');
}
let log = '', window, compositor;
try {
  compositor = spawn('weston', ['--backend=headless', '--shell=kiosk-shell.so', '--renderer=pixman',
    '--no-config', '--idle-time=0', '--width=1280', '--height=800', '--fake-seat', '--socket=toast-e2e'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  compositor.on('error', error => { log += String(error); });
  compositor.stderr.on('data', data => { log += data; });
  await eventually(() => existsSync(join(runtime, env.WAYLAND_DISPLAY)), 'headless Weston (requires weston on PATH)');
  window = spawn('herdr-app', [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  window.on('error', error => { log += String(error); });
  window.stdout.on('data', data => { log += data; });
  window.stderr.on('data', data => { log += data; });
  const ready = await eventually(() => app('status'), 'private Herdr startup');
  for (const _name of ready.overlays) act('overlay.close');
  act('layout.switch', { name: 'herdr-minimal-fullwidth' });
  const agent = act('space.new', { name: 'Toast agent', argv: ['python3', '-u', script, fifo] });
  await eventually(async () => (await snapshot()).agents.some(a => a.address === agent.terminal && a.status === 'idle'), 'OSC agent discovery');
  act('space.new', { name: 'Toast foreground', argv: ['/bin/bash', '--noprofile', '--norc'] });
  const state = async status => {
    writeFileSync(fifo, status + '\n');
    return eventually(async () => (await snapshot()).agents.some(a => a.address === agent.terminal && a.status === status), status);
  };
  const nativeNotes = data => data.notes.filter(p => p.action?.name === 'agent.focus' && p.action.args?.terminal === agent.terminal);
  for (const status of ['blocked', 'done']) {
    await state('working');
    await state(status);
    await eventually(async () => {
      const data = await snapshot();
      return nativeNotes(data).length === (status === 'blocked' ? 1 : 2) && data;
    }, `native ${status} notification reaches our toast`);
    await eventually(() => {
      const screen = app('status');
      return screen.overlays.length === 0 && screen.floats.attention.bounds[3] > 0;
    }, `${status}: no duplicate overlay, sticky card remains`, 2000);
    app('shot', `/tmp/herdr-minimal-fullwidth-toast-${status}-e2e.png`);
    act('agent.focus', { terminal: agent.terminal });
    await eventually(() => app('status').floats.attention.bounds[3] === 0, 'focusing agent clears its sticky card');
    act('space.select', { index: 2 });
  }
  for (const kind of ['info', 'error', 'login']) {
    act('toast-probe.' + kind);
    const data = await snapshot();
    assert.ok(data.posted);
    await eventually(async () => {
      const screen = app('status');
      const observed = (await snapshot()).notes.find(p => p.overlay === data.posted);
      return screen.overlays.includes('herdr-minimal-fullwidth-toast') && observed?.action?.name === 'app.settings';
    }, `${kind} notification and action preserved`);
    app('shot', `/tmp/herdr-minimal-fullwidth-toast-${kind}-e2e.png`);
    act('overlay.close', { id: data.posted });
  }
  assert.deepEqual(app('status').errors, []);
  console.log('PASS: native blocked/done duplicates removed, sticky cards retained and cleared on focus; info/error/login notifications and their actions preserved.');
  console.log('Screenshots: /tmp/herdr-minimal-fullwidth-toast-{blocked,done,info,error,login}-e2e.png');
} catch (error) {
  try {
    writeFileSync('/tmp/herdr-minimal-fullwidth-toast-failure-e2e.json', JSON.stringify({ screen: app('status'), data: await snapshot() }, null, 2));
    app('shot', '/tmp/herdr-minimal-fullwidth-toast-failure-e2e.png');
  } catch {}
  throw error;
} finally {
  try { act('window.close'); } catch {}
  if (window && window.exitCode === null) {
    await Promise.race([new Promise(resolve => window.once('exit', resolve)), delay(3000)]);
    if (window.exitCode === null) window.kill('SIGTERM');
  }
  // Only the explicitly isolated core; never the user's core.
  try { core('server', 'stop'); } catch {}
  compositor?.kill('SIGTERM');
  writeFileSync('/tmp/herdr-minimal-fullwidth-toast-e2e.log', log);
  rmSync(sandbox, { recursive: true, force: true });
}
