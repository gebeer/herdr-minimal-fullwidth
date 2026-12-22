# Third-party notices

## Herdr App — Apache License 2.0

Source: <https://github.com/herdrdev/herdr-app> (license checked at v0.1.16).
The full Apache-2.0 license is included as [LICENSE](LICENSE). No upstream NOTICE file was present at that tag.

This package includes modified Herdr UI clones:

- Layout: `main`, clone metadata version 0.1.13.
- `mods/herdr-minimal-fullwidth-tabs`: `tabs`, clone metadata version 0.1.13, including window-control artwork.
- `mods/herdr-minimal-fullwidth-menu`: `new-menu`, clone metadata version 0.1.13.
- `mods/herdr-minimal-fullwidth-toast`: `toast`, clone metadata version 0.1.15.
- `mods/herdr-minimal-fullwidth-pane`: `pane`, clone metadata version 0.1.16, including button artwork.
- `mods/herdr-minimal-fullwidth-pane-menu`: `menu`, clone metadata version 0.1.16.

The supplied files retain their `cloned_from` metadata. Modifications include full-width composition, sidebar-free space chips, Desk/attention UI, per-terminal Yazi integration, Review launcher, installed-agent/machine selection, PW worktree targeting and duplicate-attention filtering. This extraction namespaces custom paths/commands/ownership, removes transient layout state, makes no-panel choice explicit and supports scoped shortcut hints. These are modified copies, not official Herdr files or an endorsed Herdr release. The original working customization was extracted from <https://github.com/gebeer/herdr-app-config> without its unrelated history/state.

Herdr-provided runtime modules, shipped mods, icons, fonts and themes are prerequisites; they are not redistributed in this repository. The external `pw-worktree` mod remains owned/distributed by [pw-runtime](https://github.com/gebeer/pw-runtime), with its own upstream provenance/license; it is not bundled here.

## Herdr Annotator integration — MIT

Source: <https://github.com/jakub-tucek/herdr-annotator>, v0.2.0; toolbar integration revision `34db7684bffca2ec74271e97ac8dc66130d9a846`.

`mods/herdr-minimal-fullwidth-tabs/launcher.js` and `review.js` retain the MIT license in [ANNOTATOR-LICENSE](mods/herdr-minimal-fullwidth-tabs/ANNOTATOR-LICENSE): Copyright (c) 2026 Herdr Annotator contributors. The launcher is modified to accept an optional captured source focus, used when opening from Yazi. `review.js` is unchanged upstream integration code. The full Annotator application/helper is a separately installed dependency, not redistributed here.

New package glue/documentation/custom UI is provided under Apache-2.0. This does not relicense the MIT helpers or remove their notice.
