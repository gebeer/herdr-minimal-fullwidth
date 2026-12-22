import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const INITIAL_CHUNK_BYTES = 512 * 1024;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const MAX_CANDIDATES = 8;

function homeDir() {
  return process.env.HOME || os.homedir();
}

export function normalizePath(p) {
  if (!p || typeof p !== "string") return "";
  const resolved = path.resolve(p);
  return resolved.length > 1 ? resolved.replace(/\/+$/, "") : resolved;
}

export function uriToNormalizedPath(uri) {
  if (!uri || typeof uri !== "string") return "";
  if (uri.startsWith("file://")) {
    try {
      return normalizePath(fileURLToPath(uri));
    } catch {
      try {
        return normalizePath(decodeURIComponent(uri.slice("file://".length)));
      } catch {
        return normalizePath(uri.slice("file://".length));
      }
    }
  }
  return normalizePath(uri);
}

/**
 * Scan a UTF-8 JSONL file backwards from EOF in chunks without splitting multi-byte chars.
 * Calls `onLine(rawLine)` from newest to oldest; stops immediately when `onLine` returns `true`.
 */
export function scanJsonlReverse(filePath, onLine, initialChunk = INITIAL_CHUNK_BYTES) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
  } catch {
    return;
  }

  try {
    const stat = fs.fstatSync(fd);
    let end = stat.size;
    let chunkSize = initialChunk;
    let trailing = Buffer.alloc(0);

    while (end > 0) {
      const start = Math.max(0, end - chunkSize);
      const len = end - start;
      const buf = Buffer.allocUnsafe(len);
      let offset = 0;
      while (offset < len) {
        const n = fs.readSync(fd, buf, offset, len - offset, start + offset);
        if (n <= 0) break;
        offset += n;
      }

      const combined = trailing.length ? Buffer.concat([buf.subarray(0, offset), trailing]) : buf.subarray(0, offset);

      let slice = combined;
      if (start > 0) {
        const firstNl = combined.indexOf(0x0a);
        if (firstNl === -1) {
          if (combined.length >= MAX_LINE_BYTES) {
            // Single enormous line: yield as-is to avoid unbounded memory growth
            trailing = Buffer.alloc(0);
          } else {
            trailing = Buffer.from(combined);
            end = start;
            chunkSize = Math.min(MAX_LINE_BYTES, chunkSize * 2);
            continue;
          }
        } else {
          trailing = Buffer.from(combined.subarray(0, firstNl));
          slice = combined.subarray(firstNl + 1);
        }
      } else {
        trailing = Buffer.alloc(0);
      }

      const lines = slice.toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line) continue;
        if (onLine(line) === true) return;
      }

      end = start;
      chunkSize = initialChunk;
    }

    if (trailing.length) {
      const line = trailing.toString("utf8");
      if (line) onLine(line);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function readFirstLine(filePath, maxBytes = 16384) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
  } catch {
    return "";
  }
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    if (n <= 0) return "";
    const slice = buf.subarray(0, n);
    const nl = slice.indexOf(0x0a);
    return (nl === -1 ? slice : slice.subarray(0, nl)).toString("utf8").trim();
  } finally {
    fs.closeSync(fd);
  }
}

function safeJsonParse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function readProcFds(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return [];
  const fdDir = `/proc/${Math.trunc(Number(pid))}/fd`;
  let entries;
  try {
    entries = fs.readdirSync(fdDir);
  } catch {
    return [];
  }
  const targets = [];
  for (const name of entries) {
    try {
      targets.push(fs.readlinkSync(path.join(fdDir, name)));
    } catch {
      // fd closed between readdir and readlink
    }
  }
  return targets;
}

export function normalizeAgent(app) {
  if (!app || typeof app !== "string") return null;
  const s = app.trim().toLowerCase();
  if (s === "agy" || s === "antigravity" || s.includes("antigravity")) return "agy";
  if (s === "claude" || s === "claude-code" || s.includes("claude")) return "claude";
  if (s === "pi" || s === "pi-agent") return "pi";
  return null;
}

function detectAgentFromPid(pid) {
  if (!pid) return null;
  const home = homeDir();
  const agyPresencePrefix = path.join(home, ".gemini", "antigravity-cli", "presence") + path.sep;
  const piSessionsPrefix = path.join(home, ".pi", "agent", "sessions") + path.sep;
  const claudePidFile = path.join(home, ".claude", "sessions", `${Math.trunc(Number(pid))}.json`);

  const fds = readProcFds(pid);
  for (const target of fds) {
    if (target.startsWith(agyPresencePrefix) && target.endsWith(".lock")) return "agy";
    if (target.startsWith(piSessionsPrefix) && target.endsWith(".jsonl")) return "pi";
  }
  if (fs.existsSync(claudePidFile)) return "claude";
  return null;
}

// ============================================================================
// Antigravity (agy)
// ============================================================================

function agyTranscriptPaths(sessionId, agyHome) {
  const logsDir = path.join(agyHome, "brain", sessionId, ".system_generated", "logs");
  return {
    transcript: path.join(logsDir, "transcript.jsonl"),
    full: path.join(logsDir, "transcript_full.jsonl"),
  };
}

function queryAgyDb(agyHome, normCwd) {
  const dbPath = path.join(agyHome, "conversation_summaries.db");
  if (!fs.existsSync(dbPath)) return { allById: new Map(), matches: [] };
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT conversation_id, title, workspace_uris, last_modified_time
         FROM conversation_summaries
         WHERE parent_conversation_id = ''
         ORDER BY last_modified_time DESC`
      )
      .all();

    const allById = new Map();
    const matches = [];
    for (const row of rows) {
      const mtime = Date.parse(row.last_modified_time) || 0;
      const item = {
        id: row.conversation_id,
        title: row.title || row.conversation_id.slice(0, 8),
        mtime,
      };
      allById.set(row.conversation_id, item);

      if (!normCwd) continue;
      let uris = [];
      try {
        uris = JSON.parse(row.workspace_uris || "[]");
      } catch {
        uris = [];
      }
      if (Array.isArray(uris) && uris.some((u) => uriToNormalizedPath(u) === normCwd)) {
        matches.push(item);
      }
    }
    return { allById, matches };
  } catch {
    return { allById: new Map(), matches: [] };
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function findAgyHistoryMatches(agyHome, normCwd) {
  const histPath = path.join(agyHome, "history.jsonl");
  if (!normCwd || !fs.existsSync(histPath)) return [];
  const seen = new Set();
  const list = [];
  scanJsonlReverse(histPath, (line) => {
    const o = safeJsonParse(line);
    if (!o || !o.conversationId) return;
    if (normalizePath(o.workspace) !== normCwd) return;
    if (seen.has(o.conversationId)) return;
    seen.add(o.conversationId);
    const title = typeof o.display === "string" && o.display.trim()
      ? o.display.trim().split("\n")[0].slice(0, 60)
      : o.conversationId.slice(0, 8);
    list.push({
      id: o.conversationId,
      title,
      mtime: Number(o.timestamp) || 0,
    });
    if (list.length >= MAX_CANDIDATES) return true;
  });
  return list;
}

export function extractAgyFromTranscript(transcriptPath, fullPath = null) {
  if (!fs.existsSync(transcriptPath)) {
    return { ok: false, markdown: "", timestamp: null, error: "Transcript file not found" };
  }

  let preferredNoToolCalls = null;
  let latestWithContent = null;

  scanJsonlReverse(transcriptPath, (line) => {
    const entry = safeJsonParse(line);
    if (!entry) return;

    // Stop at the latest user prompt boundary so we never leak an older turn's response
    if (
      entry.type === "USER_INPUT" ||
      entry.source === "USER_EXPLICIT" ||
      (typeof entry.source === "string" && entry.source.startsWith("USER"))
    ) {
      return true;
    }

    if (
      entry.type === "PLANNER_RESPONSE" &&
      entry.source === "MODEL" &&
      typeof entry.content === "string" &&
      entry.content.trim().length > 0
    ) {
      if (!latestWithContent) latestWithContent = entry;
      if (!Array.isArray(entry.tool_calls) || entry.tool_calls.length === 0) {
        preferredNoToolCalls = entry;
        return true;
      }
    }
  });

  const chosen = preferredNoToolCalls || latestWithContent;
  if (!chosen) {
    return { ok: false, markdown: "", timestamp: null, error: "No assistant response in latest turn" };
  }

  let markdown = chosen.content;
  if (
    Array.isArray(chosen.truncated_fields) &&
    chosen.truncated_fields.includes("content") &&
    chosen.step_index != null &&
    fullPath &&
    fs.existsSync(fullPath)
  ) {
    let fullContent = null;
    scanJsonlReverse(fullPath, (line) => {
      const entry = safeJsonParse(line);
      if (!entry) return;
      if (entry.step_index === chosen.step_index && typeof entry.content === "string") {
        fullContent = entry.content;
        return true;
      }
    });
    if (fullContent && fullContent.length > 0) {
      markdown = fullContent;
    }
  }

  return {
    ok: true,
    markdown,
    timestamp: chosen.created_at || chosen.timestamp || null,
  };
}

function resolveAgy({ pid, cwd, statusMsg, sessionId: explicitId }, home) {
  const agyHome = path.join(home, ".gemini", "antigravity-cli");
  const normCwd = normalizePath(cwd);
  const { allById, matches: dbMatches } = queryAgyDb(agyHome, normCwd);

  let candidates = dbMatches.slice(0, MAX_CANDIDATES);
  if (!candidates.length && normCwd) {
    candidates = findAgyHistoryMatches(agyHome, normCwd);
  }

  let resolvedId = explicitId || null;
  let source = explicitId ? "session-override" : "none";

  // Priority 1: /proc/<pid>/fd/* -> presence/<uuid>.lock
  if (!resolvedId && pid) {
    const presencePrefix = path.join(agyHome, "presence") + path.sep;
    for (const target of readProcFds(pid)) {
      if (target.startsWith(presencePrefix) && target.endsWith(".lock")) {
        const uuid = path.basename(target, ".lock");
        if (fs.existsSync(agyTranscriptPaths(uuid, agyHome).transcript)) {
          resolvedId = uuid;
          source = "pid-lock";
          break;
        }
      }
    }
  }

  // Priority 2: conversation_summaries.db
  if (!resolvedId && dbMatches.length) {
    if (statusMsg) {
      const titleHit = dbMatches.find(
        (m) => m.title === statusMsg && fs.existsSync(agyTranscriptPaths(m.id, agyHome).transcript)
      );
      if (titleHit) {
        resolvedId = titleHit.id;
        source = "title-match";
      }
    }
    if (!resolvedId) {
      const newest = dbMatches.find((m) => fs.existsSync(agyTranscriptPaths(m.id, agyHome).transcript));
      if (newest) {
        resolvedId = newest.id;
        source = "latest-mtime";
      }
    }
  }

  // Priority 3: history.jsonl
  if (!resolvedId && normCwd) {
    const histMatches = findAgyHistoryMatches(agyHome, normCwd);
    for (const m of histMatches) {
      if (fs.existsSync(agyTranscriptPaths(m.id, agyHome).transcript)) {
        resolvedId = m.id;
        source = "history";
        break;
      }
    }
  }

  if (!resolvedId) {
    return {
      ok: false,
      agent: "agy",
      sessionId: null,
      title: "",
      markdown: "",
      timestamp: null,
      source: "none",
      candidates,
      error: "No matching Antigravity session found",
    };
  }

  const meta = allById.get(resolvedId) || candidates.find((c) => c.id === resolvedId);
  if (!candidates.some((c) => c.id === resolvedId)) {
    let mtime = meta?.mtime || 0;
    const tp = agyTranscriptPaths(resolvedId, agyHome).transcript;
    if (!mtime) {
      try {
        mtime = fs.statSync(tp).mtimeMs;
      } catch {}
    }
    candidates = [
      { id: resolvedId, title: meta?.title || resolvedId.slice(0, 8), mtime },
      ...candidates,
    ].slice(0, MAX_CANDIDATES);
  }

  const title = meta?.title || statusMsg || resolvedId.slice(0, 8);
  const { transcript, full } = agyTranscriptPaths(resolvedId, agyHome);
  const extracted = extractAgyFromTranscript(transcript, full);

  return {
    ok: extracted.ok,
    agent: "agy",
    sessionId: resolvedId,
    title,
    markdown: extracted.markdown,
    timestamp: extracted.timestamp,
    source,
    candidates,
    ...(extracted.error ? { error: extracted.error } : {}),
  };
}

// ============================================================================
// Claude Code (claude)
// ============================================================================

export function encodeClaudeCwd(cwd) {
  return normalizePath(cwd).replace(/[/.]/g, "-");
}

function isRealClaudeUserMessage(entry) {
  if (!entry || entry.type !== "user" || entry.isSidechain || entry.isMeta) return false;
  const mc = entry.message?.content;
  if (typeof mc === "string") return mc.trim().length > 0;
  if (Array.isArray(mc)) {
    return mc.some((b) => b && b.type !== "tool_result" && typeof b.text === "string" && b.text.trim().length > 0);
  }
  return false;
}

function readClaudeTitle(filePath) {
  let title = "";
  let checked = 0;
  scanJsonlReverse(
    filePath,
    (line) => {
      checked += 1;
      const o = safeJsonParse(line);
      if (!o) return;
      if (o.customTitle) {
        title = o.customTitle;
        return true;
      }
      if (o.aiTitle) {
        title = o.aiTitle;
        return true;
      }
      if (!title && o.lastPrompt) {
        title = o.lastPrompt.split("\n")[0].slice(0, 60);
      }
      if (!title && o.slug) {
        title = o.slug;
      }
      if (checked >= 80 && title) return true;
    },
    64 * 1024
  );
  return title;
}

export function extractClaudeFromTranscript(filePath) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, markdown: "", timestamp: null, title: "", error: "Claude session file not found" };
  }

  const reverseBlocks = [];
  let timestamp = null;
  let title = "";

  scanJsonlReverse(filePath, (line) => {
    const entry = safeJsonParse(line);
    if (!entry) return;

    if (!title) {
      if (entry.customTitle) title = entry.customTitle;
      else if (entry.aiTitle) title = entry.aiTitle;
      else if (entry.lastPrompt) title = entry.lastPrompt.split("\n")[0].slice(0, 60);
      else if (entry.slug) title = entry.slug;
    }

    if (isRealClaudeUserMessage(entry)) {
      return true;
    }

    if (entry.type === "assistant" && !entry.isSidechain) {
      const mc = entry.message?.content;
      const texts = [];
      if (Array.isArray(mc)) {
        for (const block of mc) {
          if (block && block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) {
            texts.push(block.text);
          }
        }
      } else if (typeof mc === "string" && mc.trim().length > 0) {
        texts.push(mc);
      }
      if (texts.length) {
        if (!timestamp && entry.timestamp) timestamp = entry.timestamp;
        reverseBlocks.push(texts.join("\n\n"));
      }
    }
  });

  if (!reverseBlocks.length) {
    return {
      ok: false,
      markdown: "",
      timestamp,
      title,
      error: "No assistant response in latest turn",
    };
  }

  return {
    ok: true,
    markdown: reverseBlocks.reverse().join("\n\n"),
    timestamp,
    title,
  };
}

function findClaudeSessionFile(claudeHome, sessionId, normCwd) {
  if (normCwd) {
    const direct = path.join(claudeHome, "projects", encodeClaudeCwd(normCwd), `${sessionId}.jsonl`);
    if (fs.existsSync(direct)) return direct;
  }
  const projectsDir = path.join(claudeHome, "projects");
  try {
    for (const dir of fs.readdirSync(projectsDir)) {
      const candidate = path.join(projectsDir, dir, `${sessionId}.jsonl`);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {}
  return null;
}

function resolveClaude({ pid, cwd, sessionId: explicitId }, home) {
  const claudeHome = path.join(home, ".claude");
  let normCwd = normalizePath(cwd);

  // Priority 1: ~/.claude/sessions/<pid>.json
  let pidSessionId = null;
  if (pid) {
    const pidFile = path.join(claudeHome, "sessions", `${Math.trunc(Number(pid))}.json`);
    if (fs.existsSync(pidFile)) {
      const info = safeJsonParse(fs.readFileSync(pidFile, "utf8"));
      if (info?.sessionId) {
        pidSessionId = info.sessionId;
        if (!normCwd && info.cwd) normCwd = normalizePath(info.cwd);
      }
    }
  }

  const projectDir = normCwd ? path.join(claudeHome, "projects", encodeClaudeCwd(normCwd)) : null;
  let candidates = [];
  if (projectDir && fs.existsSync(projectDir)) {
    try {
      const entries = fs
        .readdirSync(projectDir)
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => {
          const full = path.join(projectDir, f);
          let mtime = 0;
          try {
            mtime = fs.statSync(full).mtimeMs;
          } catch {}
          return { id: f.slice(0, -6), file: full, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, MAX_CANDIDATES);

      candidates = entries.map((e) => ({
        id: e.id,
        title: readClaudeTitle(e.file) || e.id.slice(0, 8),
        mtime: e.mtime,
      }));
    } catch {}
  }

  let resolvedId = explicitId || null;
  let source = explicitId ? "session-override" : "none";
  let sessionFile = resolvedId ? findClaudeSessionFile(claudeHome, resolvedId, normCwd) : null;

  if (!resolvedId && pidSessionId) {
    const file = findClaudeSessionFile(claudeHome, pidSessionId, normCwd);
    if (file) {
      resolvedId = pidSessionId;
      sessionFile = file;
      source = "pid-file";
    }
  }

  // Priority 2: ~/.claude/history.jsonl bottom-up
  if (!resolvedId && normCwd) {
    const histPath = path.join(claudeHome, "history.jsonl");
    if (fs.existsSync(histPath)) {
      scanJsonlReverse(histPath, (line) => {
        const o = safeJsonParse(line);
        if (!o || !o.sessionId) return;
        if (normalizePath(o.project) !== normCwd) return;
        const file = findClaudeSessionFile(claudeHome, o.sessionId, normCwd);
        if (file) {
          resolvedId = o.sessionId;
          sessionFile = file;
          source = "history";
          return true;
        }
      });
    }
  }

  // Priority 3: newest *.jsonl in encoded project dir
  if (!resolvedId && candidates.length) {
    resolvedId = candidates[0].id;
    sessionFile = findClaudeSessionFile(claudeHome, resolvedId, normCwd);
    source = "latest-mtime";
  }

  if (!resolvedId || !sessionFile) {
    return {
      ok: false,
      agent: "claude",
      sessionId: resolvedId,
      title: "",
      markdown: "",
      timestamp: null,
      source: "none",
      candidates,
      error: "No matching Claude Code session found",
    };
  }

  const extracted = extractClaudeFromTranscript(sessionFile);
  const candMeta = candidates.find((c) => c.id === resolvedId);
  const title = extracted.title || candMeta?.title || resolvedId.slice(0, 8);

  if (!candidates.some((c) => c.id === resolvedId)) {
    let mtime = 0;
    try {
      mtime = fs.statSync(sessionFile).mtimeMs;
    } catch {}
    candidates = [{ id: resolvedId, title, mtime }, ...candidates].slice(0, MAX_CANDIDATES);
  }

  return {
    ok: extracted.ok,
    agent: "claude",
    sessionId: resolvedId,
    title,
    markdown: extracted.markdown,
    timestamp: extracted.timestamp,
    source,
    candidates,
    ...(extracted.error ? { error: extracted.error } : {}),
  };
}

// ============================================================================
// Pi (pi)
// ============================================================================

export function encodePiCwd(cwd) {
  const norm = normalizePath(cwd);
  return `--${norm.replace(/^\//, "").replace(/\//g, "-")}--`;
}

function readPiTitle(filePath, header) {
  let title = "";
  let checked = 0;
  scanJsonlReverse(
    filePath,
    (line) => {
      checked += 1;
      const o = safeJsonParse(line);
      if (!o) return;
      if (o.type === "session_info" && typeof o.name === "string" && o.name.trim()) {
        title = o.name.trim();
        return true;
      }
      if (!title && o.type === "message" && o.message?.role === "user") {
        const mc = o.message.content;
        if (typeof mc === "string" && mc.trim()) {
          title = mc.trim().split("\n")[0].slice(0, 60);
        } else if (Array.isArray(mc)) {
          const tb = mc.find((b) => b?.type === "text" && b.text?.trim());
          if (tb) title = tb.text.trim().split("\n")[0].slice(0, 60);
        }
      }
      if (checked >= 80 && title) return true;
    },
    64 * 1024
  );
  if (title) return title;
  if (header?.timestamp) return header.timestamp.slice(0, 16).replace("T", " ");
  return path.basename(filePath, ".jsonl").slice(0, 16);
}

export function extractPiFromTranscript(filePath) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, markdown: "", timestamp: null, error: "Pi session file not found" };
  }

  let preferredStop = null;
  const reverseBlocks = [];
  let latestTimestamp = null;

  scanJsonlReverse(filePath, (line) => {
    const entry = safeJsonParse(line);
    if (!entry || entry.type !== "message" || !entry.message) return;

    const msg = entry.message;
    if (msg.role === "toolResult") return;
    if (msg.role === "user") return true;

    if (msg.role === "assistant") {
      const texts = [];
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) {
            texts.push(block.text);
          }
        }
      } else if (typeof msg.content === "string" && msg.content.trim().length > 0) {
        texts.push(msg.content);
      }

      if (texts.length) {
        const joined = texts.join("\n\n");
        const ts = entry.timestamp || (msg.timestamp ? new Date(msg.timestamp).toISOString() : null);
        if (!latestTimestamp && ts) latestTimestamp = ts;
        if (msg.stopReason === "stop" && !preferredStop) {
          preferredStop = { markdown: joined, timestamp: ts };
        }
        reverseBlocks.push(joined);
      }
    }
  });

  if (preferredStop) {
    return {
      ok: true,
      markdown: preferredStop.markdown,
      timestamp: preferredStop.timestamp || latestTimestamp,
    };
  }

  if (!reverseBlocks.length) {
    return {
      ok: false,
      markdown: "",
      timestamp: latestTimestamp,
      error: "No assistant response in latest turn",
    };
  }

  return {
    ok: true,
    markdown: reverseBlocks.reverse().join("\n\n"),
    timestamp: latestTimestamp,
  };
}

function listPiSessionsForCwd(piSessionsRoot, normCwd) {
  const results = [];
  const dirsToScan = [];
  if (normCwd) {
    const encodedDir = path.join(piSessionsRoot, encodePiCwd(normCwd));
    if (fs.existsSync(encodedDir)) dirsToScan.push(encodedDir);
  }
  if (fs.existsSync(piSessionsRoot)) dirsToScan.push(piSessionsRoot);

  const seenFiles = new Set();
  for (const dir of dirsToScan) {
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of entries) {
      if (!f.endsWith(".jsonl")) continue;
      const full = path.join(dir, f);
      if (seenFiles.has(full)) continue;
      seenFiles.add(full);

      const firstLine = readFirstLine(full);
      const header = safeJsonParse(firstLine);
      if (!header || header.type !== "session") continue;
      if (normCwd && normalizePath(header.cwd) !== normCwd) continue;

      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch {}
      results.push({
        id: header.id || f.slice(0, -6),
        file: full,
        header,
        mtime,
      });
    }
    if (dir !== piSessionsRoot && results.length > 0) break;
  }

  results.sort((a, b) => b.mtime - a.mtime);
  return results;
}

function resolvePi({ pid, cwd, sessionId: explicitId }, home) {
  const piSessionsRoot = path.join(home, ".pi", "agent", "sessions");
  const normCwd = normalizePath(cwd);
  const matching = listPiSessionsForCwd(piSessionsRoot, normCwd);

  let candidates = matching.slice(0, MAX_CANDIDATES).map((m) => ({
    id: m.id,
    title: readPiTitle(m.file, m.header),
    mtime: m.mtime,
  }));

  let resolvedFile = null;
  let resolvedHeader = null;
  let resolvedId = explicitId || null;
  let source = explicitId ? "session-override" : "none";

  if (explicitId) {
    const hit = matching.find(
      (m) => m.id === explicitId || path.basename(m.file) === explicitId || path.basename(m.file, ".jsonl") === explicitId
    );
    if (hit) {
      resolvedFile = hit.file;
      resolvedHeader = hit.header;
      resolvedId = hit.id;
    }
  }

  // Priority 1: /proc/<pid>/fd/* open .jsonl under ~/.pi/agent/sessions/
  if (!resolvedFile && pid) {
    const prefix = piSessionsRoot + path.sep;
    for (const target of readProcFds(pid)) {
      if (target.startsWith(prefix) && target.endsWith(".jsonl") && fs.existsSync(target)) {
        const header = safeJsonParse(readFirstLine(target));
        resolvedFile = target;
        resolvedHeader = header;
        resolvedId = header?.id || path.basename(target, ".jsonl");
        source = "pid-fd";
        break;
      }
    }
  }

  // Priority 2: newest matching file in encoded cwd dir
  if (!resolvedFile && matching.length) {
    resolvedFile = matching[0].file;
    resolvedHeader = matching[0].header;
    resolvedId = matching[0].id;
    source = "latest-mtime";
  }

  if (!resolvedFile) {
    return {
      ok: false,
      agent: "pi",
      sessionId: resolvedId,
      title: "",
      markdown: "",
      timestamp: null,
      source: "none",
      candidates,
      error: "No matching Pi session found",
    };
  }

  const candMeta = candidates.find((c) => c.id === resolvedId);
  const title = candMeta?.title || readPiTitle(resolvedFile, resolvedHeader);

  if (!candidates.some((c) => c.id === resolvedId)) {
    let mtime = 0;
    try {
      mtime = fs.statSync(resolvedFile).mtimeMs;
    } catch {}
    candidates = [{ id: resolvedId, title, mtime }, ...candidates].slice(0, MAX_CANDIDATES);
  }

  const extracted = extractPiFromTranscript(resolvedFile);

  return {
    ok: extracted.ok,
    agent: "pi",
    sessionId: resolvedId,
    title,
    markdown: extracted.markdown,
    timestamp: extracted.timestamp,
    source,
    candidates,
    ...(extracted.error ? { error: extracted.error } : {}),
  };
}

// ============================================================================
// Entrypoint
// ============================================================================

export function extract(input = {}, homeOverride = null) {
  const home = homeOverride || homeDir();
  const { pid = null, cwd = "", app = null, statusMsg = "", sessionId = null } = input || {};

  let agent = normalizeAgent(app);
  if (!agent && pid) {
    agent = detectAgentFromPid(pid);
  }

  if (agent === "agy") return resolveAgy({ pid, cwd, statusMsg, sessionId }, home);
  if (agent === "claude") return resolveClaude({ pid, cwd, sessionId }, home);
  if (agent === "pi") return resolvePi({ pid, cwd, sessionId }, home);

  return {
    ok: false,
    agent: null,
    sessionId: null,
    title: "",
    markdown: "",
    timestamp: null,
    source: "none",
    candidates: [],
    error: "Unsupported or unknown agent",
  };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMain()) {
  let payload = {};
  if (process.argv[2]) {
    try {
      payload = JSON.parse(process.argv[2]);
    } catch (err) {
      process.stdout.write(
        JSON.stringify({
          ok: false,
          agent: null,
          sessionId: null,
          title: "",
          markdown: "",
          timestamp: null,
          source: "none",
          candidates: [],
          error: `Invalid input JSON: ${err.message}`,
        }) + "\n"
      );
      process.exit(0);
    }
  }
  try {
    const result = extract(payload);
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        agent: null,
        sessionId: null,
        title: "",
        markdown: "",
        timestamp: null,
        source: "none",
        candidates: [],
        error: err?.message || String(err),
      }) + "\n"
    );
  }
}
