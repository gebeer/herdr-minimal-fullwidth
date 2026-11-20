// Real dependencies are read-only inputs. All helpers, updater state and reviews use a private HOME.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export function deploy(project, sandbox, appHome, env) {
  const sourceHome = homedir();
  const sourceApp = process.env.HERDR_TEST_DEPENDENCIES || join(sourceHome, '.config/herdr-app');
  const privateHome = join(sandbox, 'home');
  env.HOME = privateHome;
  env.HERDR_ANNOTATOR_STATE_DIR = join(sandbox, 'reviews');
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_CONFIG_NOSYSTEM = '1';
  for (const key of ['NIRI_SOCKET', 'SWAYSOCK', 'WAYLAND_SOCKET', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_ACTIVATION_TOKEN']) delete env[key];
  mkdirSync(join(privateHome, '.local/bin'), { recursive: true });
  mkdirSync(join(privateHome, '.local/share/herdr-annotator'), { recursive: true });
  cpSync(join(sourceHome, '.local/bin/herdr-annotator'), join(privateHome, '.local/bin/herdr-annotator'));
  const support = join(privateHome, '.local/share/herdr-annotator');
  cpSync(join(sourceHome, '.local/share/herdr-annotator/update.py'), join(support, 'update.py'));
  // A fresh cached check avoids any network use by the unchanged upstream updater.
  const receipt = JSON.parse(readFileSync(join(sourceHome, '.local/share/herdr-annotator/install.json'), 'utf8'));
  writeFileSync(join(support, 'install.json'), JSON.stringify({ version: receipt.version,
    binary_digest: receipt.binary_digest, updater_digest: receipt.updater_digest, app_home: appHome }));
  writeFileSync(join(support, 'update-check.json'), JSON.stringify({ checked_at: Date.now() / 1000,
    installed: receipt.version, latest: null, error: null }));
  for (const name of ['annotator', 'pw-worktree']) {
    cpSync(join(sourceApp, 'mods', name), join(appHome, 'mods', name), { recursive: true, dereference: true,
      filter: path => !path.endsWith('.d.ts') && !path.endsWith('jsconfig.json') });
  }
  const result = spawnSync(process.execPath, [join(project, 'scripts/install.mjs')], { env, encoding: 'utf8' });
  if (result.status !== 0) throw Error(result.stderr || result.stdout);
}
