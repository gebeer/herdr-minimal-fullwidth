// Pure helpers (no Herdr imports), so state.test.mjs can run them with node.

export const short = (name, max = 15) => (name.length > max ? name.slice(0, max - 1) + "…" : name);

// The useful tail of a terminal's screen: drop Claude-style prompt boxes
// (between the last two horizontal rules) and blank lines, keep the last few.
export function snapshot(text, lines = 5) {
  const all = text.replace(/\s+$/, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  const rules = all.map((l, i) => (/^[─━—-]{20,}$/.test(l.trim()) ? i : -1)).filter((i) => i >= 0);
  const box = rules.length >= 2 ? rules[rules.length - 2] : -1;
  const cut = box >= 0 && box >= all.length - 10 ? box : all.length;
  return all.slice(0, cut).filter((l) => l.trim() && !/^[\s─━│╭╮╰╯]+$/.test(l)).slice(-lines).map((l) => short(l, 80));
}

// Attention cards from agent statuses. `cards`: address -> {status};
// `last`: address -> status at the previous call (null on the first call).
// A card appears when an agent turns blocked or done while not focused, and
// stays until you react: that agent is focused or its status changes (a seen
// done turns idle). No timeout. At startup (or a layout reload) every blocked
// or done agent gets one: done already means "finished, not looked at yet".
// Mutates `cards`, returns the new `last`.
export function updateCards(cards, last, list) {
  for (const a of list) {
    const was = last ? last.get(a.address) : undefined;
    const card = cards.get(a.address);
    if (a.status !== was) {
      if ((a.status === "blocked" || a.status === "done") && !a.focused) cards.set(a.address, { status: a.status });
      else cards.delete(a.address);
    } else if (card && a.focused) cards.delete(a.address);
  }
  for (const address of [...cards.keys()]) if (!list.some((a) => a.address === address)) cards.delete(address);
  return new Map(list.map((a) => [a.address, a.status]));
}

const RANK = { blocked: 3, done: 2, working: 1, idle: 0 };

// Waiting on you, in line: blocked before done, oldest change first (lower seq).
export const inLine = (a, b) => RANK[b.status] - RANK[a.status] || a.seq - b.seq;
