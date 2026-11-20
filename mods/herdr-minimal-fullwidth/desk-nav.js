// Shared dimensions keep spatial navigation aligned with the painted cards.
export const CARD_HEIGHT = 162;
export const TAB_HEIGHT = 23;
export const SPACE_HEADER = 25;
export const MACHINE_HEADER = 20;

export function planDesk(groups, waiting, width) {
  const columns = Math.max(1, Math.min(4, Math.floor((width - 32) / 390)));
  const panelWidth = Math.max(240, (width - 48 - (columns - 1) * 16) / columns);
  const needsWidth = Math.min(300, width - 48);
  const needsColumns = Math.max(1, Math.floor((width - 48 + 10) / (needsWidth + 10)));
  const needsRows = Math.ceil(waiting.length / needsColumns);
  const needsHeight = 16 + (needsRows ? 10 + needsRows * 72 + (needsRows - 1) * 10 : 0);
  const targets = waiting.map((a, i) => ({ id: `needs-${a.address}`, address: a.address, needs: true,
    x: 24 + i % needsColumns * (needsWidth + 10), y: 26 + Math.floor(i / needsColumns) * 82, width: needsWidth, height: 72 }));
  let y = needsHeight + 22;
  const planned = groups.map(group => {
    y += MACHINE_HEADER + 12;
    const rows = [];
    for (let i = 0; i < group.spaces.length; i += columns) {
      const spaces = group.spaces.slice(i, i + columns);
      const heights = spaces.map((space, column) => {
        let top = 13 + SPACE_HEADER + 10;
        for (const tab of space.tabs) {
          const x = 24 + column * (panelWidth + 16) + 13;
          if (!tab.entries.length) targets.push({ id: `tab-${tab.id}`, space: space.id, tab: tab.id,
            x, y: y + top, width: panelWidth - 26, height: TAB_HEIGHT });
          top += TAB_HEIGHT;
          for (const p of tab.entries) {
            top += 7;
            targets.push({ id: `terminal-${p.terminal}`, space: space.id, tab: tab.id, address: p.terminal,
              x, y: y + top, width: panelWidth - 26, height: CARD_HEIGHT });
            top += CARD_HEIGHT;
          }
          if (!tab.entries.length) top += 40;
          top += 10;
        }
        return top - 10 + 13;
      });
      const height = Math.max(...heights);
      rows.push({ spaces, heights, height });
      y += height + 16;
    }
    if (rows.length) y -= 16;
    else y += 32;
    y += 22;
    return { ...group, rows };
  });
  return { groups: planned, targets, panelWidth, needsWidth, needsHeight, height: y - 22 + 24 };
}

// Prefer cards overlapping on the perpendicular axis, then the nearest edge.
export function neighbor(targets, selected, direction) {
  const from = targets.find(t => t.id === selected);
  if (!from) return targets[0]?.id;
  const vertical = direction === "up" || direction === "down";
  const backwards = direction === "up" || direction === "left";
  const axis = vertical ? "y" : "x", cross = vertical ? "x" : "y";
  const extent = vertical ? "height" : "width", span = vertical ? "width" : "height";
  const candidates = targets.filter(t => t.id !== from.id && (backwards
    ? t[axis] + t[extent] <= from[axis] : t[axis] >= from[axis] + from[extent]));
  const rank = t => [
    Math.max(0, from[cross] - (t[cross] + t[span]), t[cross] - (from[cross] + from[span])) > 0 ? 1 : 0,
    Math.max(0, backwards ? from[axis] - t[axis] - t[extent] : t[axis] - from[axis] - from[extent]),
    Math.abs(t[cross] + t[span] / 2 - from[cross] - from[span] / 2),
  ];
  candidates.sort((a, b) => { const aa = rank(a), bb = rank(b); return aa[0] - bb[0] || aa[1] - bb[1] || aa[2] - bb[2]; });
  return candidates[0]?.id ?? selected;
}
