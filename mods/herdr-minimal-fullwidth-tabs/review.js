export function pruneReviewTabs(reviews, spaceList, paneList) {
  const liveTabs = new Set((spaceList ?? []).flatMap(s => (s.tabs ?? []).map(t => t.id)));
  const reviewPanesByTab = new Map((paneList ?? []).filter(p => p.mod === "herdr-minimal-fullwidth-review").map(p => [p.tab, p.pane]));
  const next = {};
  let changed = false;
  for (const [terminal, entry] of Object.entries(reviews ?? {})) {
    if (entry?.tab && liveTabs.has(entry.tab) && reviewPanesByTab.has(entry.tab)) {
      next[terminal] = { ...entry, pane: reviewPanesByTab.get(entry.tab) };
    } else {
      changed = true;
    }
  }
  return { tabs: next, changed };
}

export function resolveReviewSource(focus, spaceList, paneList, agentList, terminalList = []) {
  const spaces = spaceList ?? [];
  const panes = paneList ?? [];
  const agents = agentList ?? [];
  const terms = terminalList ?? [];

  let terminal = focus?.terminal ?? null;
  let paneInfo = focus?.pane ? panes.find(p => p.pane === focus.pane && p.terminal) : null;
  if (!terminal && paneInfo?.terminal) terminal = paneInfo.terminal;

  if (!terminal) {
    const spaceObj = spaces.find(s => s.id === focus?.space) ?? spaces.find(s => s.active);
    if (!spaceObj) return null;
    const activeTab = (spaceObj.tabs ?? []).find(t => t.active);
    const activePane = activeTab ? panes.find(p => p.tab === activeTab.id && p.terminal) : null;
    const activeAgent = activeTab ? agents.find(a => a.space === spaceObj.id && a.tab === activeTab.id) : null;
    const spaceAgent = agents.find(a => a.space === spaceObj.id);
    const spaceTabIds = new Set((spaceObj.tabs ?? []).map(t => t.id));
    const spacePane = panes.find(p => spaceTabIds.has(p.tab) && p.terminal);
    const picked = activePane ?? (activeAgent && panes.find(p => p.terminal === activeAgent.address))
      ?? (spaceAgent && panes.find(p => p.terminal === spaceAgent.address)) ?? spacePane;
    terminal = picked?.terminal ?? activeAgent?.address ?? spaceAgent?.address ?? null;
    paneInfo = picked ?? null;
  } else if (!paneInfo) {
    paneInfo = panes.find(p => p.terminal === terminal) ?? null;
  }

  if (!terminal) return null;

  const agentInfo = agents.find(a => a.address === terminal) ?? null;
  const termInfo = terms.find(t => t.address === terminal) ?? null;
  const spaceObj = spaces.find(s => s.id === (agentInfo?.space ?? focus?.space))
    ?? spaces.find(s => (s.tabs ?? []).some(t => t.id === (agentInfo?.tab ?? paneInfo?.tab)))
    ?? spaces.find(s => s.active)
    ?? null;
  const tabId = agentInfo?.tab ?? paneInfo?.tab ?? focus?.tab ?? spaceObj?.tabs?.find(t => t.active)?.id ?? null;
  const machine = spaceObj?.machine ?? (terminal.includes("/") ? terminal.split("/")[0] : null);
  const cwd = (terminal === focus?.terminal && focus?.cwd) || paneInfo?.cwd || termInfo?.foreground?.cwd || termInfo?.cwd || spaceObj?.folder || "";
  const app = agentInfo?.app ?? paneInfo?.app ?? paneInfo?.program?.key ?? termInfo?.report?.app ?? termInfo?.program?.key ?? null;

  return {
    terminal,
    pane: paneInfo?.pane ?? (focus?.terminal === terminal ? focus?.pane ?? null : null),
    space: spaceObj?.id ?? focus?.space ?? null,
    tab: tabId,
    cwd,
    machine,
    app,
  };
}
