// Real dependencies are read-only inputs. Everything else uses a private HOME.
import { cpSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export function deploy(project, sandbox, appHome, env) {
  const sourceHome = homedir();
  const sourceApp = process.env.HERDR_TEST_DEPENDENCIES || join(sourceHome, '.config/herdr-app');
  const privateHome = join(sandbox, 'home');
  env.HOME = privateHome;
  mkdirSync(privateHome, { recursive: true });
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_CONFIG_NOSYSTEM = '1';
  for (const key of ['NIRI_SOCKET', 'SWAYSOCK', 'WAYLAND_SOCKET', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_ACTIVATION_TOKEN']) delete env[key];
  cpSync(join(sourceApp, 'mods/pw-worktree'), join(appHome, 'mods/pw-worktree'), { recursive: true, dereference: true,
    filter: path => !path.endsWith('.d.ts') && !path.endsWith('jsconfig.json') });
  const result = spawnSync(process.execPath, [join(project, 'scripts/install.mjs')], { env, encoding: 'utf8' });
  if (result.status !== 0) throw Error(result.stderr || result.stdout);
}
