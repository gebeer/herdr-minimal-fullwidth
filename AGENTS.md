# Working on this package

- Canonical layout AND primary mod: `herdr-minimal-fullwidth`. Preserve the extracted behavior; see `docs/behavior.md` and `docs/extraction.md`.
- Original app homes, dependency checkouts and installed helpers are read-only references. Never switch/restart/control the user's real Herdr or core for tests. No real display input automation, agent messages, remote posting or site/runtime manipulation.
- Read `herdr-app --skill`, `hc --skill`, the installed app guide and relevant `.d.ts` before mod changes. Do not edit generated guides/types or shipped files.
- Deploy copies outside this repository using `scripts/install.mjs`; never symlink a canonical layout because `layout.set` persists runtime IDs.
- Run the README tests. New parity checks use real throwaway Herdr/core/Weston with private HOME/XDG paths; no model tasks or new mocks. `tests/deploy.mjs` reads external dependency files and copies only into scratch homes. Keep screenshots inert and review them.
- Keep external Annotator/PW integrations and licenses; do not vendor their independent apps. Do not commit/push/publish without approval.
