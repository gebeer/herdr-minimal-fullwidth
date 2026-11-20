# herdr-minimal-fullwidth-toast

Clone of Herdr toast, selected by the layout root. It closes only native agent attention notes identified by an `agent.focus` action with a terminal argument. Persistent attention cards already cover those. Info/error/login notifications, actions, Copy and sounds remain unchanged.

`node mods/herdr-minimal-fullwidth-toast/main.test.mjs` uses a private HOME/core/Weston and real OSC terminals. Native notification props are observed only in deployed test copies. Screenshots/logs are written under `/tmp`; no real agent receives messages.
