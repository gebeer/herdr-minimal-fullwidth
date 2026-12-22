import { spaces, panes, focused, agents, terminals, exec, run, shared, setShared } from "herdr";
import { resolveReviewSource, pruneReviewTabs } from "./review.js";

// Capture before creating the tab: focus and the active terminal change afterward.
export function openReview(owner, cx, focus = focused()) {
  if (owner.openingReview) return;
  const spaceList = spaces();
  const paneList = panes();
  const agentList = agents();
  const termList = typeof terminals === "function" ? terminals() : [];

  const { tabs: pruned, changed } = pruneReviewTabs(shared("review.tabs") ?? {}, spaceList, paneList);
  if (changed) setShared("review.tabs", pruned);

  // If already focused on a Review tab, keep it focused.
  const activeReviewEntry = Object.values(pruned).find(entry => entry.tab === focus?.tab || (focus?.pane && entry.pane === focus.pane));
  if (activeReviewEntry) {
    owner.reviewError = null;
    if (activeReviewEntry.pane) run("pane.focus", { pane: activeReviewEntry.pane });
    else run("tab.select", { id: activeReviewEntry.tab });
    cx.notify();
    return;
  }

  const source = resolveReviewSource(focus, spaceList, paneList, agentList, termList);
  if (!source?.space || !source?.terminal) {
    owner.reviewError = "Focus a terminal or agent";
    cx.notify();
    return;
  }

  const existing = pruned[source.terminal];
  if (existing) {
    owner.reviewError = null;
    if (existing.pane) run("pane.focus", { pane: existing.pane });
    else run("tab.select", { id: existing.tab });
    cx.notify();
    return;
  }

  const args = {
    name: "Review",
    space: source.space,
    mod: "herdr-minimal-fullwidth-review",
    props: { source, mode: "response" },
  };
  owner.openingReview = true;
  owner.reviewError = null;
  cx.notify();
  cx.spawn(async cx => {
    try {
      const result = await exec("herdr-app", ["do", "tab.new", JSON.stringify(args)]);
      const made = JSON.parse(result.stdout);
      if (result.code !== 0 || made.error || !made.tab || !made.pane) {
        throw new Error(made.error ?? "Could not create review tab");
      }
      const qualify = id => source.machine && !id.startsWith(`${source.machine}/`) ? `${source.machine}/${id}` : id;
      const tab = qualify(made.tab);
      const pane = qualify(made.pane);
      const latest = pruneReviewTabs(shared("review.tabs") ?? {}, spaces(), panes()).tabs;
      setShared("review.tabs", { ...latest, [source.terminal]: { tab, pane, space: source.space, cwd: source.cwd } });
      run("pane.focus", { pane });
    } catch (e) {
      owner.reviewError = String(e);
    } finally {
      owner.openingReview = false;
      cx.notify();
    }
  });
}
