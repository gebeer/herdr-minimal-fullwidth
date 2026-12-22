import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  rangeToLines,
  linesToRange,
  extractQuoteFromLines,
  capQuote,
  reconcileResponseComments,
  formatReviewPayload,
  buildHcSendArgs,
  formatHcError,
} from "./format.js";
import { untab, parseUnifiedDiff, loadDiff } from "./diff.js";
import {
  extract,
  extractAgyFromTranscript,
  extractClaudeFromTranscript,
  extractPiFromTranscript,
  encodeClaudeCwd,
  encodePiCwd,
} from "./extract.mjs";


const execFileAsync = promisify(execFile);

// ============================================================================
// format.js tests
// ============================================================================

test("rangeToLines and linesToRange handle single, multi-line, CRLF, and roundtrips", () => {
  const md = "alpha\nbeta\ngamma\ndelta";
  assert.deepEqual(rangeToLines(md, { start: 0, end: 5 }), { start: 1, end: 1 });
  assert.deepEqual(rangeToLines(md, { start: 0, end: 6 }), { start: 1, end: 1 });
  assert.deepEqual(rangeToLines(md, { start: 6, end: 16 }), { start: 2, end: 3 });

  const r23 = linesToRange(md, { start: 2, end: 3 });
  assert.deepEqual(r23, { start: 6, end: 16 });
  assert.equal(md.slice(r23.start, r23.end), "beta\ngamma");
  assert.deepEqual(rangeToLines(md, r23), { start: 2, end: 3 });

  const crlf = "one\r\ntwo\r\nthree";
  const r2 = linesToRange(crlf, { start: 2, end: 2 });
  assert.equal(crlf.slice(r2.start, r2.end), "two");

  assert.equal(rangeToLines("", { start: 0, end: 0 }), null);
  assert.equal(linesToRange("", { start: 1, end: 1 }), null);
});

test("capQuote and extractQuoteFromLines cap cleanly with ellipsis", () => {
  const eight = "1\n2\n3\n4\n5\n6\n7\n8";
  assert.equal(capQuote(eight, 6), "1\n2\n3\n4\n5\n6\n…");
  assert.equal(capQuote("a\nb\nc", 6), "a\nb\nc");
  assert.equal(extractQuoteFromLines(eight, { start: 2, end: 8 }, 4), "2\n3\n4\n5\n…");
});

test("reconcileResponseComments preserves exact, re-anchors unique, marks ambiguous/missing stale", () => {
  const oldMd = "intro\nunique target line\ndup\ndup\nvanished";
  const comments = [
    {
      id: "c1",
      kind: "response",
      quote: "intro",
      range: { start: 0, end: 5 },
      lines: { start: 1, end: 1 },
      text: "stays exact",
    },
    {
      id: "c2",
      kind: "response",
      quote: "unique target line",
      range: { start: 6, end: 24 },
      lines: { start: 2, end: 2 },
      text: "shifted down",
    },
    {
      id: "c3",
      kind: "response",
      quote: "dup",
      range: { start: 25, end: 28 },
      lines: { start: 3, end: 3 },
      text: "ambiguous",
    },
    {
      id: "c4",
      kind: "response",
      quote: "vanished",
      range: { start: 33, end: 41 },
      lines: { start: 5, end: 5 },
      text: "gone",
    },
    {
      id: "d1",
      kind: "diff",
      path: "a.js",
      lines: { start: 1, end: 1 },
      quote: "x",
      text: "untouched",
    },
  ];

  const newMd = "intro\nadded line\nunique target line\ndup\ndup";
  const out = reconcileResponseComments(comments, newMd);

  assert.equal(out[0].stale, false);
  assert.deepEqual(out[0].range, { start: 0, end: 5 });

  assert.equal(out[1].stale, false);
  assert.equal(newMd.slice(out[1].range.start, out[1].range.end), "unique target line");
  assert.deepEqual(out[1].lines, { start: 3, end: 3 });

  assert.equal(out[2].stale, true);
  assert.equal(out[2].range, null);

  assert.equal(out[3].stale, true);
  assert.equal(out[3].range, null);

  assert.equal(out[4].kind, "diff");
  assert.equal(out[4].path, "a.js");
});

test("formatReviewPayload omits empty sections and formats response + diff comments", () => {
  assert.equal(formatReviewPayload({ comments: [], generalNote: "   " }), "");

  const payload = formatReviewPayload({
    generalNote: "Overall looks solid.",
    comments: [
      {
        kind: "response",
        lines: { start: 12, end: 15 },
        quote: "first line\nsecond line",
        text: "Clarify this part.",
      },
      {
        kind: "diff",
        path: "src/auth.ts",
        side: "new",
        lines: { start: 42, end: 48 },
        quote: "+ const token = foo();",
        text: "Handle expiry.",
      },
      {
        kind: "diff",
        path: "src/auth.ts",
        lines: null,
        quote: "",
        text: "Add unit test.",
      },
    ],
  });

  assert.match(payload, /^Review feedback:/);
  assert.match(payload, /### General\nOverall looks solid\./);
  assert.match(payload, /### Response comments\n- Lines 12–15:\n {2}> first line\n {2}> second line\n {2}Clarify this part\./);
  assert.match(payload, /### Diff comments\n- `src\/auth\.ts` \(L42–48\):\n {2}> \+ const token = foo\(\);\n {2}Handle expiry\.\n- `src\/auth\.ts` \(file\):\n {2}Add unit test\./);
});

test("buildHcSendArgs omits --if and adds --force only when requested", () => {
  assert.deepEqual(buildHcSendArgs({ target: "t1", payload: "hi", agentState: "idle" }), [
    "send",
    "t1",
    "hi",
  ]);
  assert.deepEqual(buildHcSendArgs({ target: "t1", payload: "hi", agentState: "done" }), [
    "send",
    "t1",
    "hi",
  ]);
  assert.deepEqual(buildHcSendArgs({ target: "t1", payload: "hi", agentState: null }), [
    "send",
    "t1",
    "hi",
  ]);
  assert.deepEqual(buildHcSendArgs({ target: "t1", payload: "hi", agentState: "idle", force: true }), [
    "send",
    "--force",
    "t1",
    "hi",
  ]);
  assert.deepEqual(buildHcSendArgs({ target: "t1", payload: "hi", agentState: "blocked", force: true }), [
    "send",
    "--force",
    "t1",
    "hi",
  ]);
});

test("formatHcError formats JSON hc error objects and falls back to plain text", () => {
  assert.equal(
    formatHcError('{"error":{"hint":"nothing was typed","kind":"status_mismatch","message":"t93 is done, not idle"}}'),
    "t93 is done, not idle — nothing was typed"
  );
  assert.equal(formatHcError('{"error":{"message":"terminal not found"}}'), "terminal not found");
  assert.equal(formatHcError("  plain failure message  "), "plain failure message");
  assert.equal(formatHcError(null), "");
});

// ============================================================================
// diff.js tests
// ============================================================================

test("untab expands tabs to 4-column stops", () => {
  assert.equal(untab("\tfoo"), "    foo");
  assert.equal(untab("a\tb"), "a   b");
  assert.equal(untab("abcd\te"), "abcd    e");
  assert.equal(untab("a\t1\nb\t\t2"), "a   1\nb       2");
});

test("parseUnifiedDiff parses modified, added, deleted, renamed, and binary files", () => {
  const raw = [
    "diff --git a/src/app.js b/src/app.js",
    "index 1111111..2222222 100644",
    "--- a/src/app.js",
    "+++ b/src/app.js",
    "@@ -10,3 +10,4 @@ function demo() {",
    " \tconst a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "+const c = 4;",
    " return a + b;",
    "diff --git a/old name.txt b/new name.txt",
    "similarity index 100%",
    "rename from old name.txt",
    "rename to new name.txt",
    "diff --git a/img.png b/img.png",
    "new file mode 100644",
    "Binary files /dev/null and b/img.png differ",
    "",
  ].join("\n");

  const files = parseUnifiedDiff(raw);
  assert.equal(files.length, 3);

  assert.equal(files[0].path, "src/app.js");
  assert.equal(files[0].status, "M");
  assert.equal(files[0].added, 2);
  assert.equal(files[0].removed, 1);
  assert.equal(files[0].rows[0].kind, "hunk");
  assert.equal(files[0].rows[1].text, "    const a = 1;");
  assert.deepEqual(files[0].rows[1], { kind: "context", old: 10, new: 10, text: "    const a = 1;" });
  assert.deepEqual(files[0].rows[2], { kind: "delete", old: 11, new: null, text: "const b = 2;" });
  assert.deepEqual(files[0].rows[3], { kind: "add", old: null, new: 11, text: "const b = 3;" });

  assert.equal(files[1].path, "new name.txt");
  assert.equal(files[1].status, "R");
  assert.equal(files[1].rows[0].kind, "note");

  assert.equal(files[2].path, "img.png");
  assert.equal(files[2].status, "A");
  assert.equal(files[2].binary, true);
});

test("loadDiff works on a real temp git repo and non-git directory", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-review-diff-"));
  const execAdapter = async (cmd, args, opts = {}) => {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, { cwd: opts.cwd });
      return { code: 0, stdout, stderr };
    } catch (err) {
      return {
        code: typeof err.code === "number" ? err.code : 1,
        stdout: err.stdout || "",
        stderr: err.stderr || err.message || "",
      };
    }
  };
  const readAdapter = async (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null);

  try {
    // Non-git folder
    const nonGit = await loadDiff({ cwd: tmp, exec: execAdapter, readTextFile: readAdapter });
    assert.deepEqual(nonGit, { ok: true, isRepo: false, files: [] });

    // Init git repo (unborn HEAD)
    await execFileAsync("git", ["init", "-b", "main"], { cwd: tmp });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: tmp });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, "tracked.txt"), "hello\n");
    await execFileAsync("git", ["add", "tracked.txt"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, "untracked.txt"), "line1\nline2\n");
    fs.writeFileSync(path.join(tmp, "big.txt"), "x".repeat(260 * 1024));
    fs.writeFileSync(path.join(tmp, "bin.dat"), Buffer.from([0x89, 0x50, 0x00, 0x01]));

    const unborn = await loadDiff({
      cwd: tmp,
      scope: "uncommitted",
      exec: execAdapter,
      readTextFile: readAdapter,
    });
    assert.equal(unborn.ok, true);
    assert.equal(unborn.isRepo, true);
    const paths = unborn.files.map((f) => f.path);
    assert.ok(paths.includes("tracked.txt"));
    assert.ok(paths.includes("untracked.txt"));
    assert.equal(unborn.files.find((f) => f.path === "big.txt")?.truncated, true);
    assert.equal(unborn.files.find((f) => f.path === "bin.dat")?.binary, true);

    // Commit, modify, stage, branch
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: tmp });
    await execFileAsync("git", ["checkout", "-b", "feat"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, "tracked.txt"), "hello\nworld\n");
    await execFileAsync("git", ["add", "tracked.txt"], { cwd: tmp });
    const staged = await loadDiff({ cwd: tmp, scope: "staged", exec: execAdapter, readTextFile: readAdapter });
    assert.equal(staged.files.length, 1);
    assert.equal(staged.files[0].added, 1);

    await execFileAsync("git", ["commit", "-m", "feat"], { cwd: tmp });
    const branch = await loadDiff({ cwd: tmp, scope: "branch", exec: execAdapter, readTextFile: readAdapter });
    assert.equal(branch.ok, true);
    assert.equal(branch.baseRef, "main");
    assert.equal(branch.files.length, 1);
    assert.equal(branch.files[0].path, "tracked.txt");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// extract.mjs synthetic edge-case & large-file tests
// ============================================================================

test("extract.mjs handles agy turn boundaries, truncated_fields, claude, pi, and >1.5 MiB JSONLs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-review-extract-"));
  try {
    // 1. agy: latest turn has only tool_calls (no content) -> MUST NOT leak previous turn
    const agyT1 = path.join(tmp, "agy-t1.jsonl");
    fs.writeFileSync(
      agyT1,
      [
        JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", content: "first" }),
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", source: "MODEL", content: "old answer" }),
        JSON.stringify({ step_index: 2, type: "USER_INPUT", source: "USER_EXPLICIT", content: "second" }),
        JSON.stringify({ step_index: 3, type: "PLANNER_RESPONSE", source: "MODEL", tool_calls: [{ name: "ls" }] }),
      ].join("\n") + "\n"
    );
    const res1 = extractAgyFromTranscript(agyT1);
    assert.equal(res1.ok, false);
    assert.equal(res1.markdown, "");

    // 2. agy: truncated_fields -> transcript_full.jsonl lookup
    const agyT2 = path.join(tmp, "agy-t2.jsonl");
    const agyFull = path.join(tmp, "agy-t2-full.jsonl");
    fs.writeFileSync(
      agyT2,
      [
        JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", content: "hi" }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          source: "MODEL",
          content: "TRUNCATED...",
          truncated_fields: ["content"],
          created_at: "2026-12-04T00:00:00Z",
        }),
      ].join("\n") + "\n"
    );
    fs.writeFileSync(
      agyFull,
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", source: "MODEL", content: "FULL UNTRUNCATED MARKDOWN" }) + "\n"
    );
    const res2 = extractAgyFromTranscript(agyT2, agyFull);
    assert.equal(res2.ok, true);
    assert.equal(res2.markdown, "FULL UNTRUNCATED MARKDOWN");

    // 3. claude: >1.5 MiB JSONL, skips sidechain/tool_result/isMeta, joins assistant text in order
    const claudePath = path.join(tmp, "claude.jsonl");
    const pad = JSON.stringify({ type: "attachment", data: "x".repeat(4096) });
    const paddingLines = Array.from({ length: 420 }, () => pad).join("\n");
    fs.writeFileSync(
      claudePath,
      [
        paddingLines,
        JSON.stringify({ type: "user", isSidechain: false, message: { role: "user", content: "real question" } }),
        JSON.stringify({ type: "user", isSidechain: false, isMeta: true, message: { role: "user", content: "caveat" } }),
        JSON.stringify({
          type: "assistant",
          isSidechain: false,
          timestamp: "2026-12-04T01:00:00Z",
          message: { role: "assistant", content: [{ type: "thinking", text: "secret" }, { type: "text", text: "Part 1" }] },
        }),
        JSON.stringify({
          type: "assistant",
          isSidechain: true,
          message: { role: "assistant", content: [{ type: "text", text: "sidechain ignore" }] },
        }),
        JSON.stringify({
          type: "user",
          isSidechain: false,
          message: { role: "user", content: [{ type: "tool_result", content: "ok" }] },
        }),
        JSON.stringify({
          type: "assistant",
          isSidechain: false,
          timestamp: "2026-12-04T01:00:05Z",
          message: { role: "assistant", content: [{ type: "text", text: "Part 2" }] },
        }),
      ].join("\n") + "\n"
    );
    assert.ok(fs.statSync(claudePath).size > 1.5 * 1024 * 1024);
    const t0 = performance.now();
    const resClaude = extractClaudeFromTranscript(claudePath);
    const elapsedMs = performance.now() - t0;
    assert.equal(resClaude.ok, true);
    assert.equal(resClaude.markdown, "Part 1\n\nPart 2");
    assert.ok(elapsedMs < 500, `Expected fast tail scan, took ${elapsedMs}ms`);

    // 4. pi: skips toolResult, stops at user, prefers stopReason === "stop"
    const piPath = path.join(tmp, "pi.jsonl");
    fs.writeFileSync(
      piPath,
      [
        JSON.stringify({ type: "session", version: 3, id: "s1", cwd: "/tmp" }),
        JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "go" }] } }),
        JSON.stringify({
          type: "message",
          message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "Checking..." }] },
        }),
        JSON.stringify({ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "done" }] } }),
        JSON.stringify({
          type: "message",
          timestamp: "2026-12-04T02:00:00Z",
          message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Final Pi Answer" }] },
        }),
      ].join("\n") + "\n"
    );
    const resPi = extractPiFromTranscript(piPath);
    assert.equal(resPi.ok, true);
    assert.equal(resPi.markdown, "Final Pi Answer");

    // 5. cwd encoders
    assert.equal(encodeClaudeCwd("/home/user/.config/herdr-app"), "-home-user--config-herdr-app");
    assert.equal(encodePiCwd("/home/user/.config/herdr-app"), "--home-user-.config-herdr-app--");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
