// node mods/herdr-minimal-fullwidth/state.test.mjs
import assert from "node:assert/strict";
import { short, snapshot, updateCards, inLine } from "./state.js";

assert.equal(short("example.test"), "example.test");
assert.equal(short("herdr-skills-autoload"), "herdr-skills-a…");
assert.equal(short("herdr-skills-autoload").length, 15);

const a = (address, status, focused = false) => ({ address, status, focused });
const cards = new Map();

// Startup: blocked and done (unseen) both get cards, working does not.
let last = updateCards(cards, null, [a("t1", "blocked"), a("t2", "done"), a("t3", "working")]);
assert.deepEqual([...cards.keys()], ["t1", "t2"]);

// Blocked stays while unfocused (no timeout), goes once focused even if still blocked.
last = updateCards(cards, last, [a("t1", "blocked"), a("t2", "done"), a("t3", "working")]);
assert.ok(cards.has("t1"));
last = updateCards(cards, last, [a("t1", "blocked", true), a("t2", "done"), a("t3", "working")]);
assert.ok(!cards.has("t1"));

// Working -> done: a card that stays until seen (done turns idle) or focused.
last = updateCards(cards, last, [a("t1", "blocked", true), a("t2", "done"), a("t3", "done")]);
assert.deepEqual(cards.get("t3"), { status: "done" });
last = updateCards(cards, last, [a("t1", "blocked", true), a("t2", "done"), a("t3", "done")]);
assert.ok(cards.has("t3"));
last = updateCards(cards, last, [a("t1", "working"), a("t3", "idle")]);
assert.ok(!cards.has("t3"));

// Done while focused: no card. Agent gone: card removed.
last = updateCards(cards, last, [a("t1", "done", true), a("t3", "blocked")]);
assert.deepEqual([...cards.keys()], ["t3"]);
updateCards(cards, last, [a("t1", "idle")]);
assert.equal(cards.size, 0);

// In line: blocked first, then oldest change first.
const q = [{ address: "d-new", status: "done", seq: 9 }, { address: "b-new", status: "blocked", seq: 8 },
  { address: "d-old", status: "done", seq: 2 }, { address: "b-old", status: "blocked", seq: 1 }].sort(inLine);
assert.deepEqual(q.map((x) => x.address), ["b-old", "b-new", "d-old", "d-new"]);

// Snapshot: drops Claude's prompt box and status lines, keeps the tail above it.
const rule = "─".repeat(40);
const screen = ["⏺ Done: 24/24 smoke pass", "", "  Committed cd8d3c31e", rule, "❯ ", rule, "  Opus 5.5 │ repo (main)", "  ⏵⏵ bypass permissions on"].join("\n");
assert.deepEqual(snapshot(screen), ["⏺ Done: 24/24 smoke pass", "  Committed cd8d3c31e"]);
assert.deepEqual(snapshot("a\nb\nc\nd\ne\nf\n\n"), ["b", "c", "d", "e", "f"]);

console.log("state ok");
