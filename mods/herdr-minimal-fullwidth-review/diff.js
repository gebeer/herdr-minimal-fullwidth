const GIT_READ_FLAGS = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "diff.autoRefreshIndex=false",
];

const MAX_UNTRACKED_FILES = 50;
const MAX_UNTRACKED_BYTES = 256 * 1024;
const BRANCH_CANDIDATES = ["origin/main", "main", "origin/master", "master"];

/** Expand tabs to `width`-column stops for clean GPUI rendering. */
export function untab(str, width = 4) {
  if (typeof str !== "string" || !str.includes("\t")) return str ?? "";
  const w = Math.max(1, Math.trunc(width));
  let out = "";
  let col = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "\t") {
      const spaces = w - (col % w);
      out += " ".repeat(spaces);
      col += spaces;
    } else if (ch === "\n" || ch === "\r") {
      out += ch;
      col = 0;
    } else {
      out += ch;
      col += 1;
    }
  }
  return out;
}

function unquoteGitPath(raw) {
  if (!raw) return "";
  const s = raw.trim();
  if (!(s.startsWith('"') && s.endsWith('"'))) return s;
  const inner = s.slice(1, -1);
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\" || i + 1 >= inner.length) {
      out += inner[i];
      continue;
    }
    const next = inner[++i];
    if (next === "n") out += "\n";
    else if (next === "t") out += "\t";
    else if (next === "r") out += "\r";
    else if (next === "\\") out += "\\";
    else if (next === '"') out += '"';
    else if (next >= "0" && next <= "7") {
      const oct = inner.slice(i, i + 3);
      if (/^[0-7]{3}$/.test(oct)) {
        out += String.fromCharCode(parseInt(oct, 8));
        i += 2;
      } else {
        out += next;
      }
    } else {
      out += next;
    }
  }
  return out;
}

function stripDiffPrefix(p, prefix) {
  const unquoted = unquoteGitPath(p);
  if (unquoted === "/dev/null") return "/dev/null";
  if (unquoted.startsWith(prefix)) return unquoted.slice(prefix.length);
  return unquoted;
}

function parseDiffGitHeader(line) {
  const rest = line.slice("diff --git ".length);
  if (rest.startsWith('"')) {
    // Find closing quote of first path
    let i = 1;
    while (i < rest.length) {
      if (rest[i] === "\\") i += 2;
      else if (rest[i] === '"') break;
      else i += 1;
    }
    const aPart = rest.slice(0, i + 1);
    const bPart = rest.slice(i + 2);
    return {
      a: stripDiffPrefix(aPart, "a/"),
      b: stripDiffPrefix(bPart, "b/"),
    };
  }
  const mid = rest.indexOf(" b/");
  if (mid !== -1 && rest.startsWith("a/")) {
    const aCandidate = rest.slice(2, mid);
    const bCandidate = rest.slice(mid + 3);
    if (aCandidate === bCandidate) {
      return { a: aCandidate, b: bCandidate };
    }
    // Check if there is another " b/" later where a == b
    let searchFrom = mid + 1;
    while (searchFrom < rest.length) {
      const nextMid = rest.indexOf(" b/", searchFrom);
      if (nextMid === -1) break;
      const aTry = rest.slice(2, nextMid);
      const bTry = rest.slice(nextMid + 3);
      if (aTry === bTry) return { a: aTry, b: bTry };
      searchFrom = nextMid + 1;
    }
    return { a: aCandidate, b: bCandidate };
  }
  const parts = rest.split(" ");
  return {
    a: stripDiffPrefix(parts[0] || "", "a/"),
    b: stripDiffPrefix(parts[1] || parts[0] || "", "b/"),
  };
}

/** Parse raw `git diff --unified=3` output into structured `DiffFile[]`. */
export function parseUnifiedDiff(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return [];
  const normalized = rawText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const files = [];
  let current = null;
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  let oldRem = 0;
  let newRem = 0;
  let renameFrom = null;

  const pushCurrent = () => {
    if (!current) return;
    if (current.status === "R" && renameFrom && current.rows.length === 0) {
      current.rows.push({
        kind: "note",
        old: null,
        new: null,
        text: `Renamed from ${renameFrom}`,
      });
    }
    files.push(current);
    current = null;
    inHunk = false;
    oldRem = 0;
    newRem = 0;
    renameFrom = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith("diff --git ")) {
      pushCurrent();
      const { a, b } = parseDiffGitHeader(line);
      current = {
        path: b || a,
        status: "M",
        added: 0,
        removed: 0,
        rows: [],
      };
      continue;
    }

    if (!current) continue;

    if (inHunk && (oldRem > 0 || newRem > 0)) {
      if (line.startsWith("+")) {
        current.added += 1;
        current.rows.push({
          kind: "add",
          old: null,
          new: newLine++,
          text: untab(line.slice(1)),
        });
        newRem -= 1;
        continue;
      }
      if (line.startsWith("-")) {
        current.removed += 1;
        current.rows.push({
          kind: "delete",
          old: oldLine++,
          new: null,
          text: untab(line.slice(1)),
        });
        oldRem -= 1;
        continue;
      }
      if (line.startsWith(" ")) {
        current.rows.push({
          kind: "context",
          old: oldLine++,
          new: newLine++,
          text: untab(line.slice(1)),
        });
        oldRem -= 1;
        newRem -= 1;
        continue;
      }
      if (line.startsWith("\\ ")) {
        current.rows.push({
          kind: "note",
          old: null,
          new: null,
          text: line,
        });
        continue;
      }
      if (line === "") {
        current.rows.push({
          kind: "context",
          old: oldLine++,
          new: newLine++,
          text: "",
        });
        oldRem -= 1;
        newRem -= 1;
        continue;
      }
    }

    // Check trailing "\ No newline at end of file" right after hunk counts reach 0
    if (inHunk && line.startsWith("\\ ")) {
      current.rows.push({
        kind: "note",
        old: null,
        new: null,
        text: line,
      });
      continue;
    }

    if (line.startsWith("@@ ")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) {
        inHunk = true;
        oldLine = Number(m[1]);
        oldRem = m[2] !== undefined ? Number(m[2]) : 1;
        newLine = Number(m[3]);
        newRem = m[4] !== undefined ? Number(m[4]) : 1;
        current.rows.push({
          kind: "hunk",
          old: null,
          new: null,
          text: untab(line),
        });
        continue;
      }
    }

    inHunk = false;

    if (line.startsWith("new file mode ")) {
      current.status = "A";
    } else if (line.startsWith("deleted file mode ")) {
      current.status = "D";
    } else if (line.startsWith("rename from ")) {
      current.status = "R";
      renameFrom = unquoteGitPath(line.slice("rename from ".length));
    } else if (line.startsWith("rename to ")) {
      current.status = "R";
      current.path = unquoteGitPath(line.slice("rename to ".length));
    } else if (line.startsWith("--- ")) {
      const p = stripDiffPrefix(line.slice(4), "a/");
      if (p !== "/dev/null" && current.status === "D") {
        current.path = p;
      }
    } else if (line.startsWith("+++ ")) {
      const p = stripDiffPrefix(line.slice(4), "b/");
      if (p !== "/dev/null") {
        current.path = p;
      }
    } else if (
      line.startsWith("Binary files ") ||
      line === "GIT binary patch"
    ) {
      current.binary = true;
      current.rows.push({
        kind: "note",
        old: null,
        new: null,
        text: line,
      });
    }
  }

  pushCurrent();
  return files;
}

function utf8ByteLength(str) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str).length;
  }
  return str.length;
}

function joinPath(root, rel) {
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  const cleanRoot = root.replace(/[\\/]+$/, "");
  const cleanRel = sep === "\\" ? rel.replace(/\//g, "\\") : rel;
  return `${cleanRoot}${sep}${cleanRel}`;
}

async function buildUntrackedFile(root, relPath, machine, readTextFile) {
  const absPath = joinPath(root, relPath);
  let content = null;
  try {
    content = await readTextFile(absPath, { on: machine });
  } catch (err) {
    const msg = String(err?.message || err || "");
    const looksLarge = /1\s*MiB|too large|size/i.test(msg);
    if (looksLarge) {
      return {
        path: relPath,
        status: "?",
        added: 0,
        removed: 0,
        truncated: true,
        rows: [
          {
            kind: "note",
            old: null,
            new: null,
            text: "Untracked file exceeds size limit (truncated)",
          },
        ],
      };
    }
    return {
      path: relPath,
      status: "?",
      added: 0,
      removed: 0,
      binary: true,
      rows: [
        {
          kind: "note",
          old: null,
          new: null,
          text: "Binary or unreadable untracked file (skipped)",
        },
      ],
    };
  }

  if (content === null) {
    return {
      path: relPath,
      status: "?",
      added: 0,
      removed: 0,
      binary: true,
      rows: [
        {
          kind: "note",
          old: null,
          new: null,
          text: "Binary or unreadable untracked file (skipped)",
        },
      ],
    };
  }

  if (content.includes("\0")) {
    return {
      path: relPath,
      status: "?",
      added: 0,
      removed: 0,
      binary: true,
      rows: [
        {
          kind: "note",
          old: null,
          new: null,
          text: "Binary untracked file (skipped)",
        },
      ],
    };
  }

  if (utf8ByteLength(content) > MAX_UNTRACKED_BYTES) {
    return {
      path: relPath,
      status: "?",
      added: 0,
      removed: 0,
      truncated: true,
      rows: [
        {
          kind: "note",
          old: null,
          new: null,
          text: "Untracked file > 256 KiB (truncated)",
        },
      ],
    };
  }

  if (content === "") {
    return {
      path: relPath,
      status: "?",
      added: 0,
      removed: 0,
      rows: [
        {
          kind: "note",
          old: null,
          new: null,
          text: "(empty untracked file)",
        },
      ],
    };
  }

  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (normalized.endsWith("\n")) lines.pop();

  return {
    path: relPath,
    status: "?",
    added: lines.length,
    removed: 0,
    rows: [
      {
        kind: "hunk",
        old: null,
        new: null,
        text: `@@ -0,0 +1,${lines.length} @@`,
      },
      ...lines.map((l, idx) => ({
        kind: "add",
        old: null,
        new: idx + 1,
        text: untab(l),
      })),
    ],
  };
}

/**
 * Load git diff for `scope` (`"uncommitted" | "staged" | "branch"`) using Herdr's `exec` and `readTextFile`.
 */
export async function loadDiff({
  cwd,
  machine = null,
  scope = "uncommitted",
  exec,
  readTextFile,
}) {
  if (!cwd) {
    return { ok: false, isRepo: false, files: [], error: "No working directory" };
  }

  const runGit = (args, dir = cwd) =>
    exec("git", [...GIT_READ_FLAGS, ...args], { cwd: dir, on: machine });

  let top;
  try {
    top = await runGit(["rev-parse", "--show-toplevel"]);
  } catch (err) {
    return {
      ok: false,
      isRepo: false,
      files: [],
      error: err?.message || String(err),
    };
  }

  if (top.code !== 0) {
    return { ok: true, isRepo: false, files: [] };
  }

  const root = top.stdout.trim();
  const git = (args) => runGit(args, root);

  try {
    if (scope === "staged") {
      const res = await git(["diff", "--cached", "--unified=3"]);
      if (res.code !== 0) {
        return {
          ok: false,
          isRepo: true,
          files: [],
          error: res.stderr?.trim() || "git diff --cached failed",
        };
      }
      return { ok: true, isRepo: true, files: parseUnifiedDiff(res.stdout) };
    }

    if (scope === "branch") {
      let baseRef = null;
      for (const candidate of BRANCH_CANDIDATES) {
        const chk = await git(["rev-parse", "--verify", "--quiet", candidate]);
        if (chk.code === 0) {
          baseRef = candidate;
          break;
        }
      }
      if (!baseRef) {
        return {
          ok: false,
          isRepo: true,
          files: [],
          error: "No base branch found (tried origin/main, main, origin/master, master)",
        };
      }
      const mb = await git(["merge-base", baseRef, "HEAD"]);
      if (mb.code !== 0) {
        return {
          ok: false,
          isRepo: true,
          baseRef,
          files: [],
          error: mb.stderr?.trim() || `git merge-base ${baseRef} HEAD failed`,
        };
      }
      const mergeBase = mb.stdout.trim();
      const res = await git(["diff", `${mergeBase}...HEAD`, "--unified=3"]);
      if (res.code !== 0) {
        return {
          ok: false,
          isRepo: true,
          baseRef,
          files: [],
          error: res.stderr?.trim() || "git diff branch failed",
        };
      }
      return {
        ok: true,
        isRepo: true,
        baseRef,
        files: parseUnifiedDiff(res.stdout),
      };
    }

    // Default: "uncommitted"
    const hasHead = (await git(["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
    let files = [];

    if (hasHead) {
      const res = await git(["diff", "HEAD", "--unified=3"]);
      if (res.code !== 0) {
        return {
          ok: false,
          isRepo: true,
          files: [],
          error: res.stderr?.trim() || "git diff HEAD failed",
        };
      }
      files = parseUnifiedDiff(res.stdout);
    } else {
      const cached = await git(["diff", "--cached", "--unified=3"]);
      const unstaged = await git(["diff", "--unified=3"]);
      if (cached.code !== 0 && unstaged.code !== 0) {
        return {
          ok: false,
          isRepo: true,
          files: [],
          error: unstaged.stderr?.trim() || cached.stderr?.trim() || "git diff failed",
        };
      }
      const combined = [];
      const seen = new Set();
      for (const f of [
        ...parseUnifiedDiff(unstaged.stdout || ""),
        ...parseUnifiedDiff(cached.stdout || ""),
      ]) {
        if (!seen.has(f.path)) {
          seen.add(f.path);
          combined.push(f);
        }
      }
      files = combined;
    }

    if (typeof readTextFile === "function") {
      const ls = await git(["ls-files", "--others", "--exclude-standard", "-z"]);
      if (ls.code === 0 && ls.stdout) {
        const untracked = ls.stdout.split("\0").filter(Boolean).slice(0, MAX_UNTRACKED_FILES);
        const existingPaths = new Set(files.map((f) => f.path));
        for (const relPath of untracked) {
          if (existingPaths.has(relPath)) continue;
          files.push(await buildUntrackedFile(root, relPath, machine, readTextFile));
        }
      }
    }

    return { ok: true, isRepo: true, files };
  } catch (err) {
    return {
      ok: false,
      isRepo: true,
      files: [],
      error: err?.message || String(err),
    };
  }
}
