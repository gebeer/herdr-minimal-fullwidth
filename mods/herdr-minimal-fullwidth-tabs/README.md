# herdr-minimal-fullwidth-tabs

Namespaced toolbar with space chips (`spaces: true`), Desk, source-owned Yazi and full source-pinned Annotator Review. Canonical layout sets `panels: []` to avoid depending on global onboarding state. Window-control SVGs are included; shipped icons/pane header remain Herdr-owned.

`yazi.js` retains lazy per-terminal/machine routing, warm targeted cd, safe-close, parent lifetime and late-launch protection. `launcher.js`/`review.js` are retained Annotator integration copies; see [ANNOTATOR-LICENSE](ANNOTATOR-LICENSE), root attribution and upgrade caveat.

Run `node --test mods/herdr-minimal-fullwidth-tabs/review.test.mjs` and `node mods/herdr-minimal-fullwidth-tabs/yazi.test.mjs`. The latter installs the real package in a private HOME/core/Weston and runs the additional parity suite. It requires the external installations described in the root README, never calls a model and never sends to a real agent.
