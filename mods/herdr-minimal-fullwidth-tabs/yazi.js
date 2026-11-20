import { spaces, panes, focused, terminals, layout, run, hc, exec, notify } from "herdr";

export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export class YaziPanel {
  active() {
    return find(layout(), "work-area")?.active === "yazi-view";
  }

  hide() {
    run("layout.select", { stack: "work-area", child: "work-body" });
    if (this.returnTerminal && terminals().some(t => t.address === this.returnTerminal && t.state === "live")) {
      run("pane.focus", { terminal: this.returnTerminal });
    }
  }

  close(command) {
    if (find(layout(), "work-area")?.active === "desk-view") { run("herdr-minimal-fullwidth.desk"); return; }
    if (this.active()) this.hide();
    else run(command);
  }

  sync() {
    const f = focused();
    const active = this.active(), wasActive = this.visible;
    this.visible = active;
    const view = find(layout(), "yazi-view");
    const terminal = view?.content?.terminal;
    const known = terminals().find(t => t.address === terminal);
    // A browser launched a moment ago may not be listed yet: that is not an exit.
    const starting = !known && Boolean(terminal) && this.launched?.terminal === terminal && Date.now() - this.launched.at < 5000;
    // A tab/space change or quitting Yazi must never leave a blank workspace.
    // Core can remove the browser block before its terminal list reports the exit.
    if ((wasActive && !view) || (active && (f?.space !== this.space || f?.tab !== this.tab ||
        (!starting && known?.state !== "live")))) {
      this.visible = false;
      run("layout.select", { stack: "work-area", child: "work-body" });
      return false;
    }
    return active;
  }

  toggle(cx) {
    if (this.opening) return;
    if (this.active()) { this.hide(); return; }
    const space = spaces().find(s => s.active), f = focused();
    if (!space || !find(layout(), "work-area")) return;
    const sourceView = find(layout(), "work-area").active;
    const all = terminals(), shown = all.find(t => t.address === f?.terminal);
    const owner = shown?.labels?.["mod.herdr-minimal-fullwidth.yazi.owner"] || f?.terminal;
    const source = all.find(t => t.address === owner);
    const cwd = (owner === f?.terminal && f?.cwd) ||
      panes().find(p => p.terminal === owner)?.cwd || source?.foreground?.cwd;
    if (!owner || source?.state === "finished" || source?.labels?.["mod.herdr-minimal-fullwidth.yazi.space"] || !cwd) {
      notify({ title: "Cannot open Yazi", body: "Focus a live terminal or agent with a current directory.", level: "error" });
      return;
    }
    this.opening = true;
    this.returnTerminal = owner;
    cx.spawn(async cx => {
      try {
        const browser = all.find(t => t.state === "live" && t.labels?.["mod.herdr-minimal-fullwidth.yazi.owner"] === owner);
        let terminal = browser?.address;
        if (browser) {
          const result = await exec("ya", ["emit-to", browser.labels["mod.herdr-minimal-fullwidth.yazi.client"], "cd", cwd], { on: space.machine });
          if (result.code !== 0) {
            // A just-quit browser may still be in the app's cached terminal list.
            const current = await hc(["get", browser.address, "--json"]);
            if (current.code !== 3 && (current.code !== 0 || JSON.parse(current.stdout).state === "live")) {
              throw new Error(result.stderr || "Yazi could not change directory");
            }
            terminal = null;
          }
        }
        if (!terminal) {
          const client = String(Date.now() * 1000 + Math.floor(Math.random() * 1000));
          const parent = space.machine ? owner.slice(space.machine.length + 1) : owner;
          const args = ["run", "--json", "--bg", "--rm", "--parent", parent, "--no-notify", "--cwd", cwd,
            "--label", `mod.herdr-minimal-fullwidth.yazi.owner=${owner}`, "--label", `mod.herdr-minimal-fullwidth.yazi.client=${client}`];
          if (space.machine) args.push("--on", space.machine);
          const result = await hc([...args, "--", "yazi", "--client-id", client]);
          if (result.code !== 0) throw new Error(result.stderr || "Yazi could not start");
          terminal = JSON.parse(result.stdout).address;
          if (!terminal) throw new Error("Herdr Core did not return a terminal address");
          this.launched = { terminal, at: Date.now() };
        }
        // Do not steal focus if the user moved to another pane during a launch.
        if (focused()?.space !== space.id || focused()?.tab !== f?.tab || focused()?.terminal !== f?.terminal ||
            find(layout(), "work-area")?.active !== sourceView) return;
        const root = JSON.parse(JSON.stringify(layout()));
        const area = find(root, "work-area");
        if (!area) return;
        area.children = area.children.filter(n => n.id !== "yazi-view");
        area.children.push({ id: "yazi-view", type: "block", padding: 8, content: { terminal } });
        area.active = "yazi-view";
        this.space = space.id; this.tab = f?.tab;
        run("layout.set", { layout: root });
        run("layout.select", { stack: "work-area", child: "yazi-view" });
        run("pane.focus", { terminal });
      } catch (error) {
        notify({ title: "Cannot open Yazi", body: String(error), level: "error" });
      } finally { this.opening = false; cx.notify(); }
    });
  }
}
