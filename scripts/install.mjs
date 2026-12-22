#!/usr/bin/env node
// Deploy copies: layout.set persists live Yazi terminal IDs into the installed layout.
import { accessSync, constants, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const name = 'herdr-minimal-fullwidth';
const home = resolve(process.env.HERDR_APP_HOME || join(homedir(), '.config/herdr-app'));
const mods = [name, `${name}-tabs`, `${name}-menu`, `${name}-toast`, `${name}-pane`, `${name}-pane-menu`];
const entries = [`layouts/${name}.json`, `layouts/${name}.svg`, ...mods.map(mod => `mods/${mod}`)];
const exists = path => { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
function executable(path) { try { accessSync(path, constants.X_OK); return true; } catch { return false; } }
function requireFile(path) { if (!existsSync(path)) throw Error(`Missing prerequisite: ${path}`); }
function safeParents(path) {
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    if (exists(dir) && lstatSync(dir).isSymbolicLink()) throw Error(`Refusing symlinked destination parent: ${dir}`);
  }
}
try {
  if (process.argv.length > 2) throw Error('No flags. Set HERDR_APP_HOME to choose the destination.');
  if (home === root || home.startsWith(root + '/') || root.startsWith(home + '/')) throw Error('App home must be outside the canonical source repository.');
  for (const mod of ['annotator', 'pw-worktree']) {
    requireFile(join(home, 'mods', mod, 'main.js'));
    requireFile(join(home, 'mods', mod, 'mod.json'));
  }
  for (const file of ['full.js', 'draft.js', 'github-refresh.js', 'syntax.js', 'review.js', 'updates.js', 'mod.json']) requireFile(join(home, 'mods/annotator', file));
  const support = join(homedir(), '.local/share/herdr-annotator');
  requireFile(join(support, 'update.py'));
  requireFile(join(support, 'install.json'));
  const receipt = JSON.parse(readFileSync(join(support, 'install.json'), 'utf8'));
  if (!receipt.version || !receipt.binary_digest || !receipt.updater_digest || resolve(receipt.app_home || '') !== home) throw Error('Complete the Annotator installation for this HERDR_APP_HOME first (without --layout).');
  if (!executable(join(homedir(), '.local/bin/herdr-annotator'))) throw Error('Install the full herdr-annotator package first (without --layout).');
  for (const binary of ['herdr-app', 'hc', 'git', 'python3', 'pw-runtime', 'yazi', 'ya']) {
    if (!(process.env.PATH || '').split(delimiter).some(dir => executable(join(dir, binary)))) throw Error(`Missing prerequisite on PATH: ${binary}`);
  }
  for (const entry of entries) {
    const target = join(home, entry);
    safeParents(target);
    if (exists(target)) throw Error(`Name already taken: ${target}. Back up/remove this package's old copies before updating; never overwrite another mod.`);
  }
  const keyPath = join(home, 'keys.json');
  safeParents(keyPath);
  if (exists(keyPath) && lstatSync(keyPath).isSymbolicLink()) throw Error('Refusing symlinked keys.json; merge the fragment manually.');
  const previous = exists(keyPath) ? readFileSync(keyPath, 'utf8') : null;
  const keys = previous === null ? {} : JSON.parse(previous);
  const fragment = JSON.parse(readFileSync(join(root, 'keys.json'), 'utf8'));
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!object(keys)) throw Error('keys.json must be an object.');
  for (const [section, bindings] of Object.entries(fragment)) {
    if (section in keys && !object(keys[section])) throw Error(`Invalid key section: ${section}`);
    for (const [key, action] of Object.entries(bindings)) {
      if (key in (keys[section] || {}) && JSON.stringify(keys[section][key]) !== JSON.stringify(action)) throw Error(`Shortcut conflict: ${section} / ${key}. Merge explicitly before installing.`);
    }
    keys[section] = { ...keys[section], ...bindings };
  }
  // All collision/dependency/key checks precede the first write. No app commands run here.
  mkdirSync(home, { recursive: true });
  if (realpathSync(home) === realpathSync(root)) throw Error('App home resolves to source repository.');
  let backup;
  if (previous !== null) {
    backup = `${keyPath}.before-${name}-${Date.now()}`;
    writeFileSync(backup, previous, { flag: 'wx' });
  }
  for (const entry of entries) {
    const target = join(home, entry);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(root, entry), target, { recursive: true, force: false, errorOnExist: true,
      filter: source => !source.endsWith('.test.mjs') && !source.endsWith('README.md') });
  }
  writeFileSync(keyPath, JSON.stringify(keys, null, 2) + '\n');
  console.log(`Installed copies in ${home}. No layout switch or restart performed.`);
  if (backup) console.log(`Original keys: ${backup}`);
  console.log(`When ready: HERDR_APP_HOME=${JSON.stringify(home)} herdr-app do layout.switch --name ${name}`);
} catch (error) {
  console.error(`install: ${error.message}`);
  process.exitCode = 1;
}
