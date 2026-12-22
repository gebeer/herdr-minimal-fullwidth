import { View, div, list } from "gpui-kit";
import { v_flex, h_flex, Button, Scrollbar, TextView, TextareaState, Textarea, Popup } from "gpui-base";
import {
  agents, panes, spaces, terminals, focused, exec, hc,
  appHome, checking, readTextFile, writeTextFile,
  props, run, notify, theme, settings, nextCommand,
} from "herdr";
import { loadDiff } from "./diff.js";
import {
  rangeToLines, linesToRange, extractQuoteFromLines, capQuote,
  reconcileResponseComments, formatReviewPayload, buildHcSendArgs, formatHcError,
} from "./format.js";

const LARGE_PAYLOAD_BYTES = 65536;

function kbdHint(t, keyText, primary = false) {
  return div()
    .px(4).py(1).rounded(3)
    .bg(primary ? t.solid_foreground + "18" : t.raised)
    .border(1).border_color(primary ? t.solid_foreground + "33" : t.border)
    .text_size(10).text_color(primary ? t.solid_foreground : t.dim)
    .child(keyText);
}

function statusDotColor(t, status, exited) {
  if (exited) return t.ansi1;
  if (status === "blocked") return t.blocked ?? t.ansi1;
  if (status === "working") return t.working ?? t.ansi3;
  if (status === "done") return t.done ?? t.ansi2;
  if (status === "idle") return t.idle ?? t.ansi2;
  return t.dim;
}

function resolveFallbackSource() {
  const f = focused();
  const paneList = panes();
  const agentList = agents();
  const spaceList = spaces();
  let terminal = f?.terminal ?? null;
  let paneInfo = f?.pane ? paneList.find(p => p.pane === f.pane && p.terminal) : null;
  if (!terminal && paneInfo?.terminal) terminal = paneInfo.terminal;
  if (!terminal) {
    const sp = spaceList.find(s => s.id === f?.space) ?? spaceList.find(s => s.active);
    const activeTab = sp?.tabs?.find(t => t.active);
    const p = (activeTab && paneList.find(x => x.tab === activeTab.id && x.terminal))
      ?? paneList.find(x => x.terminal);
    terminal = p?.terminal ?? agentList[0]?.address ?? null;
    paneInfo = p ?? null;
  }
  if (!terminal) return null;
  const ag = agentList.find(a => a.address === terminal);
  const sp = spaceList.find(s => s.id === (ag?.space ?? f?.space)) ?? spaceList.find(s => s.active);
  return {
    terminal,
    pane: paneInfo?.pane ?? f?.pane ?? null,
    space: sp?.id ?? f?.space ?? null,
    tab: ag?.tab ?? paneInfo?.tab ?? f?.tab ?? null,
    cwd: f?.cwd || paneInfo?.cwd || sp?.folder || "",
    machine: sp?.machine ?? (terminal.includes("/") ? terminal.split("/")[0] : null),
    app: ag?.app ?? paneInfo?.app ?? paneInfo?.program?.key ?? null,
  };
}

export default class Review extends View {
  init(_props, cx) {
    this.closed = false;
    this.handle = cx.focus_handle();

    this.composer = TextareaState.new({
      placeholder: "Write review feedback… (Ctrl+Enter to save, Esc to cancel)",
      rows: 3,
    });
    this.generalNote = TextareaState.new({
      placeholder: "Optional general note… (Ctrl+Enter to send)",
      rows: 2,
    });
    this.composerFocused = false;
    this.generalNoteFocused = false;

    this.composer.on("focus", () => { this.composerFocused = true; });
    this.composer.on("blur", () => { this.composerFocused = false; });
    this.composer.on("change", (_e, cx) => { cx.notify(); });
    this.composer.on("submit", (event, cx) => {
      if (event.secondary && !event.shift && !event.is_held && !event.alt) {
        this.saveComposer(cx);
      }
    });

    this.generalNote.on("focus", () => { this.generalNoteFocused = true; });
    this.generalNote.on("blur", () => { this.generalNoteFocused = false; });
    this.generalNote.on("change", (_e, cx) => { cx.notify(); });
    this.generalNote.on("submit", (event, cx) => {
      if (event.secondary && !event.shift && !event.is_held && !event.alt && this.sendOpen) {
        this.sendReview(cx);
      }
    });

    const p = props();
    this.source = p?.source?.terminal ? p.source : resolveFallbackSource();
    this.mode = p?.mode === "diff" ? "diff" : "response";
    this.responseView = "rendered";
    this.diffScope = "uncommitted";

    this.comments = [];
    this.nextCommentSeq = 1;
    this.showQueue = false;
    this.openPopup = null;

    // Response state
    this.responseLoading = false;
    this.responseMarkdown = "";
    this.responseLines = [];
    this.responseTitle = "";
    this.responseAgent = this.source?.app ?? "";
    this.responseSessionId = null;
    this.selectedSessionId = null;
    this.responseCandidates = [];
    this.responseFallback = false;
    this.responseError = null;
    this.textSelection = null;
    this.lineSelection = null;
    this.lineAnchor = null;

    // Diff state
    this.diffLoading = false;
    this.diffData = null;
    this.selectedFilePath = null;
    this.diffSelection = null;
    this.diffAnchor = null;

    // Composer / Send state
    this.composerOpen = false;
    this.draftAnchor = null;
    this.editingCommentId = null;
    this.editingGroupIds = null;
    this.sendOpen = false;
    this.sending = false;
    this.sendingWaitHint = false;
    this.sendError = null;
    this.liveTargetState = undefined;
    this.liveTargetExited = false;
    this.copiedNotice = false;
    this.notice = null;

    // Press tracking for deferred list clicks (Shift+click + drag guard)
    this.linePress = null;
    this.lineRelease = null;
    this.diffPress = null;
    this.diffRelease = null;
    this.copyTimer = null;
    this.waitTimer = null;

    if (checking()) return;

    cx.spawn(async cx => {
      try {
        for (;;) {
          const command = await nextCommand();
          if (this.closed) break;
          if (command === "focus") {
            this.composerFocused = false;
            this.generalNoteFocused = false;
            this.handle.focus();
          }
          cx.notify();
        }
      } catch {}
    });

    this.refreshAll(cx);
  }

  close() {
    this.closed = true;
    this.copyTimer?.cancel();
    this.waitTimer?.cancel();
  }

  liveTargetInfo() {
    const target = this.source?.terminal;
    if (!target) return { target: null, state: null, exited: true, cwd: "", app: null };
    const term = terminals().find(t => t.address === target);
    const ag = agents().find(a => a.address === target);
    const pane = panes().find(p => p.terminal === target);
    const exited = term ? term.state === "finished" : Boolean(this.liveTargetExited);
    const rawState = ag?.status ?? pane?.status ?? term?.report?.state ?? (this.liveTargetState !== undefined ? this.liveTargetState : null);
    const state = rawState === "done" ? "idle" : rawState;
    const cwd = pane?.cwd || term?.foreground?.cwd || term?.cwd || this.source?.cwd || "";
    const app = ag?.app ?? pane?.app ?? pane?.program?.key ?? term?.report?.app ?? this.source?.app ?? null;
    return { target, state, exited, cwd, app };
  }

  refreshAll(cx) {
    this.loadResponse(cx);
    this.loadDiffData(cx);
  }

  loadResponse(cx) {
    if (!this.source?.terminal) {
      this.responseError = "No source terminal pinned.";
      cx.notify();
      return;
    }
    this.responseLoading = true;
    this.responseError = null;
    const source = this.source;
    const requestedSession = this.selectedSessionId;
    cx.notify();

    cx.spawn(async cx => {
      try {
        let info = null;
        try {
          const g = await hc(["get", source.terminal, "--json"]);
          if (g.code === 0 && g.stdout?.trim()) {
            info = JSON.parse(g.stdout);
          } else {
            this.liveTargetExited = true;
          }
        } catch {
          this.liveTargetExited = true;
        }

        if (info) {
          this.liveTargetExited = info.state === "finished";
          const st = info.status?.state ?? null;
          this.liveTargetState = st === "done" ? "idle" : st;
        }

        const pid = info?.foreground?.pid ?? null;
        const cwd = info?.foreground?.cwd || info?.cwd || source.cwd || "";
        const app = info?.status?.app || info?.foreground?.name || source.app || "";
        const statusMsg = info?.status?.msg || "";

        let extracted = null;
        let extractErr = null;

        if (source.machine === null) {
          try {
            const scriptPath = `${appHome()}/mods/herdr-minimal-fullwidth-review/extract.mjs`;
            const payloadArg = JSON.stringify({
              pid,
              cwd,
              app,
              statusMsg,
              sessionId: requestedSession ?? undefined,
            });
            const res = await exec("node", [scriptPath, payloadArg]);
            if (res.stdout?.trim()) {
              extracted = JSON.parse(res.stdout);
            } else if (res.code !== 0) {
              extractErr = res.stderr?.trim() || "Transcript extractor failed";
            }
          } catch (err) {
            extractErr = String(err?.message || err);
          }
        }

        if (this.closed) return;

        if (extracted?.ok && typeof extracted.markdown === "string" && extracted.markdown.length > 0) {
          this.applyResponseText(extracted.markdown, {
            fallback: false,
            agent: extracted.agent || app || "agent",
            sessionId: extracted.sessionId ?? null,
            title: extracted.title || extracted.agent || "Last response",
            candidates: Array.isArray(extracted.candidates) ? extracted.candidates : [],
          });
          return;
        }

        // Universal fallback: read last 200 lines of terminal output via hc read
        const readRes = await hc(["read", "--lines", "200", source.terminal]);
        if (this.closed) return;

        if (readRes.code === 0 && readRes.stdout?.trim()) {
          this.applyResponseText(readRes.stdout, {
            fallback: true,
            agent: app || "terminal",
            sessionId: null,
            title: "",
            candidates: Array.isArray(extracted?.candidates) ? extracted.candidates : [],
          });
          this.responseView = "lines";
        } else {
          this.responseError = extracted?.error || extractErr || readRes.stderr?.trim() || "No agent response available";
        }
      } catch (err) {
        if (!this.closed) this.responseError = String(err?.message || err);
      } finally {
        if (!this.closed) {
          this.responseLoading = false;
          cx.notify();
        }
      }
    });
  }

  applyResponseText(markdown, meta) {
    this.comments = reconcileResponseComments(this.comments, markdown);
    this.responseMarkdown = markdown;
    this.responseLines = markdown.replace(/\r\n/g, "\n").split("\n");
    this.responseFallback = meta.fallback;
    this.responseAgent = meta.agent;
    this.responseSessionId = meta.sessionId;
    this.responseTitle = meta.title;
    this.responseCandidates = meta.candidates;
    this.responseError = null;
    this.textSelection = null;
  }

  loadDiffData(cx) {
    const info = this.liveTargetInfo();
    const cwd = info.cwd || this.source?.cwd;
    const machine = this.source?.machine ?? null;
    const scope = this.diffScope;
    if (!cwd) {
      this.diffData = { ok: false, isRepo: false, files: [], error: "No working directory" };
      cx.notify();
      return;
    }
    this.diffLoading = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const res = await loadDiff({ cwd, machine, scope, exec, readTextFile });
        if (this.closed) return;
        this.diffData = res;
        const files = res?.files ?? [];
        if (!files.some(f => f.path === this.selectedFilePath)) {
          this.selectedFilePath = files[0]?.path ?? null;
          this.diffSelection = null;
          this.diffAnchor = null;
        }
        if (files.length <= 1 && this.openPopup === "files") {
          this.openPopup = null;
        }
      } catch (err) {
        if (!this.closed) {
          this.diffData = { ok: false, isRepo: false, files: [], error: String(err?.message || err) };
        }
      } finally {
        if (!this.closed) {
          this.diffLoading = false;
          cx.notify();
        }
      }
    });
  }

  switchMode(mode, cx) {
    this.mode = mode;
    this.showQueue = false;
    this.openPopup = null;
    this.notice = null;
    cx.notify();
  }

  switchDiffScope(scope, cx) {
    this.diffScope = scope;
    this.openPopup = null;
    this.diffSelection = null;
    this.diffAnchor = null;
    this.loadDiffData(cx);
  }

  selectDiffFile(path, cx) {
    this.selectedFilePath = path;
    this.diffSelection = null;
    this.diffAnchor = null;
    this.openPopup = null;
    cx.notify();
  }

  stepDiffFile(delta, cx) {
    const files = this.diffData?.files ?? [];
    if (files.length < 2) return;
    const idx = files.findIndex(f => f.path === this.selectedFilePath);
    const nextIdx = Math.max(0, Math.min(files.length - 1, (idx < 0 ? 0 : idx) + delta));
    if (files[nextIdx]) this.selectDiffFile(files[nextIdx].path, cx);
  }

  openCommentFromSelection(cx) {
    if (this.mode === "response") {
      if (this.responseView === "rendered" && this.textSelection) {
        const range = this.textSelection.range ?? null;
        const lines = range ? rangeToLines(this.responseMarkdown, range) : null;
        const quote = range
          ? this.responseMarkdown.slice(range.start, range.end)
          : capQuote(this.textSelection.text, 6);
        this.openNewComposer({ kind: "response", range, lines, quote }, cx);
        return true;
      }
      if (this.responseView === "lines" && this.lineSelection) {
        const lines = { start: this.lineSelection.start, end: this.lineSelection.end };
        const range = linesToRange(this.responseMarkdown, lines);
        const quote = extractQuoteFromLines(this.responseMarkdown, lines, 6);
        this.openNewComposer({ kind: "response", range, lines, quote }, cx);
        return true;
      }
    }
    if (this.mode === "diff") {
      const file = this.currentDiffFile();
      if (!file) return false;
      if (this.diffSelection) {
        const quote = this.extractDiffQuote(file, this.diffSelection);
        this.openNewComposer({
          kind: "diff",
          path: file.path,
          side: this.diffSelection.side,
          lines: { start: this.diffSelection.start, end: this.diffSelection.end },
          quote,
        }, cx);
        return true;
      }
      this.openNewComposer({ kind: "diff", path: file.path, side: null, lines: null, quote: "" }, cx);
      return true;
    }
    return false;
  }

  extractDiffQuote(file, sel) {
    if (!file || !sel) return "";
    const picked = file.rows
      .filter(r => r[sel.side] != null && r[sel.side] >= sel.start && r[sel.side] <= sel.end)
      .map(r => `${r.kind === "add" ? "+ " : r.kind === "delete" ? "- " : "  "}${r.text}`);
    return capQuote(picked.join("\n"), 6);
  }

  hasUnsavedComposerText() {
    return this.composerOpen && Boolean(this.composer.value().trim());
  }

  openNewComposer(anchor, cx, focusEditor = true) {
    if (this.editingCommentId && this.hasUnsavedComposerText()) {
      this.notice = "Save or cancel the comment you are editing first.";
      cx.notify();
      return;
    }
    if (!this.editingCommentId && this.hasUnsavedComposerText()) {
      this.notice = "Save or cancel your active comment draft first.";
      cx.notify();
      return;
    }
    this.sendOpen = false;
    this.editingCommentId = null;
    this.editingGroupIds = null;
    this.draftAnchor = anchor;
    this.composerOpen = true;
    this.notice = null;
    this.composer.set_value("");
    if (focusEditor) this.composer.focus();
    cx.notify();
  }

  openEditComment(commentId, groupIds, cx) {
    const comment = this.comments.find(c => c.id === commentId);
    if (!comment) return;
    if (this.composerOpen && this.editingCommentId !== commentId && this.hasUnsavedComposerText()) {
      this.notice = "Save or cancel your active comment draft first.";
      cx.notify();
      return;
    }
    this.sendOpen = false;
    this.editingCommentId = comment.id;
    this.editingGroupIds = groupIds && groupIds.length > 1 ? groupIds : null;
    this.draftAnchor = { ...comment };
    this.composerOpen = true;
    this.notice = null;
    this.composer.set_value(comment.text);
    this.composer.focus();
    cx.notify();
  }

  saveComposer(cx) {
    const text = this.composer.value().trim();
    if (!text || !this.draftAnchor) return;

    if (this.editingCommentId) {
      this.comments = this.comments.map(c =>
        c.id === this.editingCommentId ? { ...c, text } : c
      );
    } else {
      const id = `c${this.nextCommentSeq++}`;
      const base = this.draftAnchor;
      const entry = base.kind === "response"
        ? {
            id,
            kind: "response",
            text,
            quote: base.quote ?? "",
            range: base.range ?? null,
            lines: base.lines ?? null,
            stale: false,
          }
        : {
            id,
            kind: "diff",
            path: base.path,
            side: base.side ?? null,
            lines: base.lines ?? null,
            quote: base.quote ?? "",
            text,
          };
      this.comments = [...this.comments, entry];
    }

    this.composer.set_value("");
    this.composerOpen = false;
    this.draftAnchor = null;
    this.editingCommentId = null;
    this.editingGroupIds = null;
    this.textSelection = null;
    this.lineSelection = null;
    this.lineAnchor = null;
    this.diffSelection = null;
    this.diffAnchor = null;
    this.composerFocused = false;
    this.notice = null;
    this.handle.focus();
    cx.notify();
  }

  deleteEditingComment(cx) {
    if (!this.editingCommentId) return;
    this.deleteCommentById(this.editingCommentId, cx);
  }

  deleteCommentById(id, cx) {
    this.comments = this.comments.filter(c => c.id !== id);
    if (this.editingCommentId === id) {
      this.composer.set_value("");
      this.composerOpen = false;
      this.draftAnchor = null;
      this.editingCommentId = null;
      this.editingGroupIds = null;
      this.composerFocused = false;
      this.handle.focus();
    }
    cx.notify();
  }

  cancelComposer(cx) {
    this.composer.set_value("");
    this.composerOpen = false;
    this.draftAnchor = null;
    this.editingCommentId = null;
    this.editingGroupIds = null;
    this.composerFocused = false;
    this.notice = null;
    this.handle.focus();
    cx.notify();
  }

  openSend(cx) {
    if (this.composerOpen && this.composer.value().trim()) {
      this.notice = "Save or cancel your active comment draft before sending.";
      cx.notify();
      return;
    }
    this.composerOpen = false;
    this.draftAnchor = null;
    this.editingCommentId = null;
    this.openPopup = null;
    this.sendOpen = true;
    this.sendError = null;
    this.notice = null;
    this.generalNote.focus();
    cx.notify();

    const target = this.source?.terminal;
    if (target) {
      cx.spawn(async cx => {
        try {
          const g = await hc(["get", target, "--json"]);
          if (this.closed) return;
          if (g.code === 0 && g.stdout?.trim()) {
            const info = JSON.parse(g.stdout);
            this.liveTargetExited = info.state === "finished";
            const st = info.status?.state ?? null;
            this.liveTargetState = st === "done" ? "idle" : st;
          } else {
            this.liveTargetExited = true;
          }
          cx.notify();
        } catch {}
      });
    }
  }

  closeSend(cx) {
    if (this.sending) return;
    this.sendOpen = false;
    this.sendError = null;
    this.generalNoteFocused = false;
    this.handle.focus();
    cx.notify();
  }

  copyPayload(cx) {
    const payload = formatReviewPayload({
      comments: this.comments,
      generalNote: this.generalNote.value(),
    });
    if (!payload) {
      this.notice = "Nothing to copy yet — add a comment or general note.";
      cx.notify();
      return;
    }
    try {
      cx.write_to_clipboard(payload);
      this.copiedNotice = true;
      this.notice = null;
      this.copyTimer?.cancel();
      this.copyTimer = cx.timer.after(1400, cx => {
        this.copiedNotice = false;
        if (!this.closed) cx.notify();
      });
    } catch (err) {
      this.notice = `Copy failed: ${err}`;
    }
    cx.notify();
  }

  sendReview(cx, force = false) {
    if (this.sending) return;
    const target = this.source?.terminal;
    if (!target) {
      this.sendError = "No target terminal pinned — use Copy (Ctrl+Shift+C).";
      cx.notify();
      return;
    }
    const payload = formatReviewPayload({
      comments: this.comments,
      generalNote: this.generalNote.value(),
    });
    if (!payload) {
      this.sendError = "Add at least one comment or general note before sending.";
      cx.notify();
      return;
    }

    this.sending = true;
    this.sendingWaitHint = false;
    this.sendError = null;
    cx.notify();

    this.waitTimer?.cancel();
    this.waitTimer = cx.timer.after(5000, cx => {
      if (!this.closed && this.sending) {
        this.sendingWaitHint = true;
        cx.notify();
      }
    });

    cx.spawn(async cx => {
      try {
        let info = null;
        try {
          const g = await hc(["get", target, "--json"]);
          if (g.code === 0 && g.stdout?.trim()) {
            info = JSON.parse(g.stdout);
          }
        } catch {}

        if (!info || info.state === "finished") {
          this.liveTargetExited = true;
          this.sendError = "Source terminal closed — use Copy (Ctrl+Shift+C).";
          return;
        }

        const rawState = info.status?.state ?? agents().find(a => a.address === target)?.status ?? null;
        const agentState = rawState === "done" ? "idle" : rawState;
        this.liveTargetState = agentState;
        this.liveTargetExited = false;

        if (!force && agentState === "blocked") {
          this.sendError = "Agent is blocked on a prompt — answer it first, or click Force send / Copy.";
          return;
        }
        if (!force && agentState === "working") {
          this.sendError = "Agent is working — wait for idle, or click Send anyway / Copy.";
          return;
        }

        let outbound = payload;
        const payloadBytes = typeof TextEncoder !== "undefined"
          ? new TextEncoder().encode(payload).length
          : payload.length * 2;
        if (payloadBytes > LARGE_PAYLOAD_BYTES) {
          const localPath = `/tmp/herdr-review-${Date.now()}.md`;
          await writeTextFile(localPath, payload, null);
          let targetPath = localPath;
          if (this.source?.machine !== null && this.source?.machine !== undefined) {
            const putRes = await hc(["put", target, localPath, "--json"]);
            if (putRes.code !== 0) {
              throw new Error(formatHcError(putRes.stderr?.trim() || putRes.stdout) || "Failed to upload large review via hc put");
            }
            const rawOut = putRes.stdout?.trim() || "";
            if (rawOut) {
              try {
                const parsed = JSON.parse(rawOut);
                targetPath = typeof parsed === "string"
                  ? parsed
                  : (parsed.path || parsed.remote || parsed.file || rawOut);
              } catch {
                targetPath = rawOut;
              }
            }
          }
          outbound = `Please read and address the review comments in ${targetPath}`;
        }

        const args = buildHcSendArgs({ target, payload: outbound, agentState, force });
        const sendRes = await hc(args);
        if (sendRes.code !== 0) {
          throw new Error(
            formatHcError(sendRes.stderr?.trim() || sendRes.stdout) || `hc send exited with code ${sendRes.code}`
          );
        }

        if (this.closed) return;
        this.comments = [];
        this.generalNote.set_value("");
        this.composer.set_value("");
        this.composerOpen = false;
        this.draftAnchor = null;
        this.editingCommentId = null;
        this.sendOpen = false;
        this.showQueue = false;
        this.textSelection = null;
        this.lineSelection = null;
        this.lineAnchor = null;
        this.diffSelection = null;
        this.diffAnchor = null;
        this.sendError = null;
        this.generalNoteFocused = false;

        notify({ title: "Review sent", body: `Delivered to ${target}`, level: "success" });
        run("pane.focus", { terminal: target });
      } catch (err) {
        if (!this.closed) {
          this.sendError = String(err?.message || err || "Delivery failed");
        }
      } finally {
        this.waitTimer?.cancel();
        this.waitTimer = null;
        this.sending = false;
        this.sendingWaitHint = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  handleKey(event, cx) {
    if (event.is_held) return;
    const ks = event.keystroke;

    if (event.key === "escape" || ks === "escape") {
      if (this.openPopup) {
        this.openPopup = null;
        this.handle.focus();
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if (this.composerOpen) {
        this.cancelComposer(cx);
        cx.stop_propagation();
        return;
      }
      if (this.sendOpen) {
        this.closeSend(cx);
        cx.stop_propagation();
        return;
      }
      if (this.showQueue) {
        this.showQueue = false;
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if (this.textSelection || this.lineSelection || this.diffSelection) {
        this.textSelection = null;
        this.lineSelection = null;
        this.lineAnchor = null;
        this.diffSelection = null;
        this.diffAnchor = null;
        cx.stop_propagation();
        cx.notify();
        return;
      }
      return;
    }

    const isSubmitChord = ["ctrl-enter", "cmd-enter", "ctrl-return", "cmd-return"].includes(ks);
    if (isSubmitChord && !event.modifiers?.shift && !event.modifiers?.alt) {
      if (this.composerFocused || this.generalNoteFocused) {
        return;
      }
      if (this.composerOpen) {
        this.saveComposer(cx);
      } else if (this.sendOpen) {
        this.sendReview(cx);
      } else {
        this.openSend(cx);
      }
      cx.stop_propagation();
      return;
    }

    if (ks === "alt-r") {
      this.switchMode("response", cx);
      cx.stop_propagation();
      return;
    }
    if (ks === "alt-d") {
      this.switchMode("diff", cx);
      cx.stop_propagation();
      return;
    }
    if (ks === "alt-v") {
      if (this.mode !== "response") this.mode = "response";
      this.responseView = this.responseView === "rendered" ? "lines" : "rendered";
      this.showQueue = false;
      this.openPopup = null;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (ks === "alt-c") {
      if (this.openCommentFromSelection(cx)) {
        cx.stop_propagation();
      }
      return;
    }
    if (ks === "alt-f" && this.mode === "diff") {
      const files = this.diffData?.files ?? [];
      if (files.length > 1) {
        this.openPopup = this.openPopup === "files" ? null : "files";
        cx.stop_propagation();
        cx.notify();
      }
      return;
    }
    if (ks === "f5" || event.key === "f5") {
      this.refreshAll(cx);
      cx.stop_propagation();
      return;
    }
    if (ks === "ctrl-shift-c" || ks === "cmd-shift-c") {
      this.copyPayload(cx);
      cx.stop_propagation();
      return;
    }
  }

  currentDiffFile() {
    const files = this.diffData?.files ?? [];
    return files.find(f => f.path === this.selectedFilePath) ?? files[0] ?? null;
  }

  btn(id, label, hint, onClick, { active = false, primary = false, disabled = false, dimmed = false, tooltip = null } = {}) {
    const t = theme();
    const bg = primary ? t.solid : active ? t.selected : t.chrome;
    const fg = primary ? t.solid_foreground : active ? t.foreground : t.muted;
    const el = Button.new(id)
      .h(26).px(8).rounded(6).flex_none()
      .bg(bg).text_color(fg).text_size(12)
      .selected(active)
      .disabled(disabled)
      .when(!disabled && !primary, e => e.hover(s => s.bg(t.hover).text_color(t.foreground)))
      .when(disabled, e => e.opacity(0.45))
      .when(!disabled && dimmed, e => e.opacity(0.65))
      .on_click(onClick)
      .child(
        h_flex().gap(5).items_center()
          .child(div().child(label))
          .when(Boolean(hint), e => e.child(kbdHint(t, hint, primary)))
      );
    return tooltip ? el.tooltip(tooltip) : el;
  }

  renderHeader(t) {
    const count = this.comments.length;
    const hasDraft = Boolean(this.generalNote.value().trim());
    const canCopyOrSend = count > 0 || hasDraft;
    const loading = this.responseLoading || this.diffLoading;

    return h_flex()
      .id("review-header")
      .h(40).flex_none().px(10).gap(6).items_center()
      .bg(t.chrome).border_b(1).border_color(t.border)
      .child(this.btn("tab-response", "Response", "Alt+R", (_e, cx) => this.switchMode("response", cx), {
        active: !this.showQueue && this.mode === "response",
      }))
      .child(this.btn("tab-diff", "Diff", "Alt+D", (_e, cx) => this.switchMode("diff", cx), {
        active: !this.showQueue && this.mode === "diff",
      }))
      .child(div().w(1).h(16).bg(t.border).mx(2))
      .child(div().flex_1().min_w(0))
      .child(this.btn("btn-refresh", loading ? "Refreshing…" : "Refresh", "F5", (_e, cx) => this.refreshAll(cx), {
        disabled: loading,
        tooltip: "Reload last response and git diff (F5)",
      }))
      .child(this.btn(
        "btn-queue",
        count > 0 ? `● ${count} comment${count === 1 ? "" : "s"}` : "0 comments",
        null,
        (_e, cx) => { this.showQueue = !this.showQueue; this.openPopup = null; cx.notify(); },
        { active: this.showQueue, tooltip: "Inspect all queued comments" }
      ))
      .child(this.btn("btn-copy", this.copiedNotice ? "Copied ✓" : "Copy", "Ctrl+Shift+C", (_e, cx) => this.copyPayload(cx), {
        disabled: !canCopyOrSend,
        tooltip: "Copy formatted review Markdown (Ctrl+Shift+C)",
      }))
      .child(this.btn("btn-send", this.sending ? "Sending…" : "Send →", "Ctrl+Enter", (_e, cx) => this.openSend(cx), {
        primary: true,
        disabled: this.sending,
        dimmed: !canCopyOrSend && !this.sendOpen,
        tooltip: "Review general note & send to source terminal (Ctrl+Enter)",
      }));
  }

  renderResponseSubbar(t) {
    const candidates = this.responseCandidates;
    const isLines = this.responseView === "lines";
    const sessionLabel = this.responseTitle
      ? (this.responseTitle.length > 38 ? this.responseTitle.slice(0, 37) + "…" : this.responseTitle)
      : (this.responseAgent || "Session");

    const sessionTrigger = h_flex()
      .id("session-picker-trigger")
      .h(24).px(8).gap(6).items_center().rounded(5)
      .bg(t.raised).border(1).border_color(t.border)
      .text_size(11.5).text_color(t.foreground).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.openPopup = this.openPopup === "session" ? null : "session";
        cx.notify();
      })
      .child(div().truncate().max_w(260).child(sessionLabel))
      .child(div().text_color(t.dim).child("▾"));

    const sessionMenu = v_flex()
      .id("session-picker-menu")
      .min_w(260).max_w(420).max_h(300).mt(4).p(4).gap(2)
      .rounded(8).bg(t.popover).border(1).border_color(t.border).shadow_md()
      .overflow_y_scrollbar()
      .on_mouse_down_out((_e, cx) => { this.openPopup = null; cx.notify(); })
      .children(candidates.map((cand, idx) => {
        const on = cand.id === this.responseSessionId;
        return h_flex()
          .id(`session-opt-${idx}`)
          .px(8).py(6).gap(8).items_center().justify_between().rounded(5)
          .cursor_pointer().bg(on ? t.selected : t.popover)
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.selectedSessionId = cand.id;
            this.openPopup = null;
            this.loadResponse(cx);
          })
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(on ? t.foreground : t.muted).child(cand.title || cand.id))
          .when(on, e => e.child(div().text_size(11).text_color(t.accent).child("✓")));
      }));

    return h_flex()
      .id("response-subbar")
      .h(34).flex_none().px(10).gap(8).items_center()
      .bg(t.surface).border_b(1).border_color(t.border)
      .child(this.btn(
        "toggle-resp-view",
        isLines ? "Lines" : "Rendered",
        "Alt+V",
        (_e, cx) => {
          this.responseView = isLines ? "rendered" : "lines";
          cx.notify();
        },
        { active: true, tooltip: "Toggle Rendered Markdown vs Numbered Lines (Alt+V)" }
      ))
      .when(candidates.length > 1, e => e.child(
        Popup.new("session-popup", sessionTrigger).anchor("bottom_left")
          .when(this.openPopup === "session", p => p.content(sessionMenu))
      ))
      .when(!this.responseFallback && candidates.length <= 1 && Boolean(this.responseTitle), e => e.child(
        div().text_size(11.5).text_color(t.muted).truncate().max_w(360).child(this.responseTitle)
      ))
      .when(this.responseFallback, e => e.child(
        div().px(6).py(2).rounded(4).bg(t.raised).text_size(11).text_color(t.ansi3)
          .child("Terminal output fallback")
      ))
      .child(div().flex_1())
      .when(isLines && Boolean(this.lineSelection), e => e.child(
        this.btn(
          "lines-comment-btn",
          this.lineSelection.start === this.lineSelection.end
            ? `Comment L${this.lineSelection.start}`
            : `Comment L${this.lineSelection.start}–${this.lineSelection.end}`,
          "Alt+C",
          (_e, cx) => this.openCommentFromSelection(cx),
          { active: true }
        )
      ));
  }

  renderResponseMode(t, font) {
    const respComments = this.comments.filter(c => c.kind === "response");

    if (this.responseLoading && !this.responseMarkdown) {
      return v_flex().flex_1().min_h(0).p(20).child(
        div().text_color(t.muted).child("Loading last agent response…")
      );
    }

    if (this.responseError && !this.responseMarkdown) {
      return v_flex().flex_1().min_h(0).p(20).gap(8).child(
        div().font_semibold().text_color(t.ansi3).child("Unable to load agent response")
      ).child(
        div().text_size(12).text_color(t.muted).child(this.responseError)
      ).child(
        h_flex().gap(8)
          .child(this.btn("resp-retry", "Retry", "F5", (_e, cx) => this.loadResponse(cx)))
          .child(this.btn("resp-go-diff", "Switch to Diff", "Alt+D", (_e, cx) => this.switchMode("diff", cx)))
      );
    }

    if (this.responseView === "rendered") {
      const mdId = `response-md-${this.responseSessionId ?? (this.responseFallback ? "fallback" : "default")}`;
      let md = TextView.markdown(mdId, this.responseMarkdown || " ")
        .size_full()
        .scrollable(true)
        .selectable(true)
        .raw_html(false)
        .on_selection_change((sel, cx) => {
          this.textSelection = sel ? { text: sel.text, range: sel.range ?? null, position: sel.position ?? null } : null;
          cx.notify();
        });

      for (const c of respComments) {
        if (!c.stale && c.range && Number.isFinite(c.range.start) && Number.isFinite(c.range.end) && c.range.end > c.range.start) {
          md = md.highlight_range(c.range.start, c.range.end, t.accent + "33");
        }
      }

      const sel = this.textSelection;
      const preview = sel?.text ? sel.text.replace(/\s+/g, " ").trim() : "";

      return v_flex().flex_1().min_h(0)
        .when(Boolean(sel) && !this.composerOpen && !this.sendOpen, e => e.child(
          h_flex()
            .id("selection-pill-bar")
            .h(34).flex_none().px(12).gap(8).items_center()
            .bg(t.raised).border_b(1).border_color(t.accent)
            .child(div().text_size(11.5).text_color(t.muted).flex_1().min_w(0).truncate().child(`Selected: "${preview}"`))
            .child(this.btn("pill-comment", "Comment on selection", "Alt+C", (_e, cx) => this.openCommentFromSelection(cx), { primary: true }))
            .child(this.btn("pill-clear", "Clear", "Esc", (_e, cx) => { this.textSelection = null; cx.notify(); }))
        ))
        .child(
          div().flex_1().min_h(0).p(14).child(md)
        );
    }

    // Lines mode (virtualized list with pre-allocated note slots so scroll never jumps)
    const lines = this.responseLines;
    const byEndLine = new Map();
    const unanchored = [];
    for (const c of respComments) {
      if (!c.stale && c.lines && Number.isFinite(c.lines.end) && c.lines.end >= 1 && c.lines.end <= lines.length) {
        const listForLine = byEndLine.get(c.lines.end) ?? [];
        listForLine.push(c);
        byEndLine.set(c.lines.end, listForLine);
      } else {
        unanchored.push(c);
      }
    }

    const entries = [{ key: "notes-before", comments: unanchored }];
    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      entries.push({ key: `line-${lineNum}`, lineNum, text: lines[i] });
      entries.push({ key: `notes-${lineNum}`, lineNum, comments: byEndLine.get(lineNum) ?? [] });
    }
    const entryMap = new Map(entries.map(e => [e.key, e]));
    const sel = this.lineSelection;

    return v_flex()
      .id("response-lines-wrap")
      .relative().flex_1().min_h(0)
      .on_mouse_down("left", e => { this.linePress = e; this.lineRelease = null; })
      .on_mouse_up("left", e => { this.lineRelease = e; })
      .child(
        list("response-lines-list", entries.length, i => entries[i].key, i => {
          const entry = entries[i];
          if (entry.comments !== undefined) {
            if (!entry.comments.length) return div().h(0);
            return v_flex().children(entry.comments.map(c => this.renderInlineCommentCard(c, t)));
          }
          const n = entry.lineNum;
          const isSelected = Boolean(sel && n >= sel.start && n <= sel.end);
          const countOnLine = (byEndLine.get(n) ?? []).length;
          return h_flex()
            .w_full().min_h(22).py(2).pr(12).gap(10).items_start().cursor_pointer()
            .font_family(font).text_size(12.5)
            .bg(isSelected ? t.selected : t.background)
            .border_l(2).border_color(isSelected ? t.accent : t.background)
            .child(div().w(44).flex_none().text_right().text_color(isSelected ? t.accent : t.dim).child(String(n)))
            .child(div().flex_1().min_w(0).text_color(t.foreground).child(entry.text || " "))
            .when(countOnLine > 0, e => e.child(div().text_size(11).text_color(t.accent).child(`● ${countOnLine}`)));
        })
          .size_full()
          .on_item_click((key, cx) => {
            const down = this.linePress?.local_position;
            const up = this.lineRelease?.local_position;
            if (down && up && Math.hypot(up.x - down.x, up.y - down.y) > 3) return;
            const entry = entryMap.get(key);
            if (!entry) return;
            if (entry.comments !== undefined) {
              if (entry.comments.length) {
                this.openEditComment(entry.comments[0].id, entry.comments.map(c => c.id), cx);
              }
              return;
            }
            const n = entry.lineNum;
            const shift = Boolean(this.linePress?.modifiers?.shift);
            if (shift && this.lineAnchor != null) {
              this.lineSelection = { start: Math.min(this.lineAnchor, n), end: Math.max(this.lineAnchor, n) };
            } else {
              this.lineAnchor = n;
              this.lineSelection = { start: n, end: n };
            }
            const linesRange = { start: this.lineSelection.start, end: this.lineSelection.end };
            const range = linesToRange(this.responseMarkdown, linesRange);
            const quote = extractQuoteFromLines(this.responseMarkdown, linesRange, 6);
            if (this.composerOpen && !this.editingCommentId && !this.composer.value().trim()) {
              this.draftAnchor = { kind: "response", range, lines: linesRange, quote };
              cx.notify();
            } else if (!this.composerOpen && !this.sendOpen) {
              this.openNewComposer({ kind: "response", range, lines: linesRange, quote }, cx, true);
            } else {
              cx.notify();
            }
          })
      )
      .child(Scrollbar.vertical("response-lines-list").absolute().inset_0());
  }

  renderDiffSubbar(t) {
    const files = this.diffData?.files ?? [];
    const file = this.currentDiffFile();
    const fileIdx = file ? files.findIndex(f => f.path === file.path) : -1;
    const scopeLabels = {
      uncommitted: "Uncommitted",
      staged: "Staged",
      branch: this.diffData?.baseRef ? `Branch (${this.diffData.baseRef})` : "Branch",
    };

    const scopeTrigger = h_flex()
      .id("scope-picker-trigger")
      .h(24).px(8).gap(6).items_center().rounded(5)
      .bg(t.raised).border(1).border_color(t.border)
      .text_size(11.5).text_color(t.foreground).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.openPopup = this.openPopup === "scope" ? null : "scope";
        cx.notify();
      })
      .child(scopeLabels[this.diffScope])
      .child(div().text_color(t.dim).child("▾"));

    const scopeMenu = v_flex()
      .id("scope-picker-menu")
      .min_w(160).mt(4).p(4).gap(2)
      .rounded(8).bg(t.popover).border(1).border_color(t.border).shadow_md()
      .on_mouse_down_out((_e, cx) => { this.openPopup = null; cx.notify(); })
      .children(["uncommitted", "staged", "branch"].map(sc => {
        const on = this.diffScope === sc;
        return h_flex()
          .id(`scope-opt-${sc}`)
          .px(8).py(6).gap(10).items_center().justify_between().rounded(5)
          .cursor_pointer().bg(on ? t.selected : t.popover)
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.switchDiffScope(sc, cx))
          .child(div().text_size(12).text_color(on ? t.foreground : t.muted).child(
            sc === "uncommitted" ? "Uncommitted" : sc === "staged" ? "Staged" : "Branch (vs base)"
          ))
          .when(on, e => e.child(div().text_size(11).text_color(t.accent).child("✓")));
      }));

    const countsByFile = new Map();
    for (const c of this.comments) {
      if (c.kind === "diff") countsByFile.set(c.path, (countsByFile.get(c.path) ?? 0) + 1);
    }

    const fileTrigger = h_flex()
      .id("files-picker-trigger")
      .h(24).px(8).gap(6).items_center().rounded(5)
      .bg(t.raised).border(1).border_color(t.border)
      .text_size(11.5).text_color(t.foreground).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.openPopup = this.openPopup === "files" ? null : "files";
        cx.notify();
      })
      .child(div().truncate().max_w(320).child(file ? file.path : "Files"))
      .child(div().text_size(10.5).text_color(t.dim).child(`${fileIdx + 1}/${files.length}`))
      .child(kbdHint(t, "Alt+F"))
      .child(div().text_color(t.dim).child("▾"));

    const fileMenu = v_flex()
      .id("files-picker-menu")
      .min_w(320).max_w(520).max_h(360).mt(4).p(4).gap(2)
      .rounded(8).bg(t.popover).border(1).border_color(t.border).shadow_md()
      .overflow_y_scrollbar()
      .on_mouse_down_out((_e, cx) => { this.openPopup = null; cx.notify(); })
      .children(files.map((f, idx) => {
        const on = f.path === file?.path;
        const cCount = countsByFile.get(f.path) ?? 0;
        const statusColor = f.status === "A" || f.status === "?" ? t.ansi2 : f.status === "D" ? t.ansi1 : t.ansi3;
        return h_flex()
          .id(`file-opt-${idx}`)
          .px(8).py(5).gap(8).items_center().rounded(5)
          .cursor_pointer().bg(on ? t.selected : t.popover)
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.selectDiffFile(f.path, cx))
          .child(div().w(14).flex_none().text_size(11).font_semibold().text_color(statusColor).child(f.status))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(on ? t.foreground : t.muted).child(f.path))
          .when(f.added > 0, e => e.child(div().text_size(10.5).text_color(t.ansi2).child(`+${f.added}`)))
          .when(f.removed > 0, e => e.child(div().text_size(10.5).text_color(t.ansi1).child(`−${f.removed}`)))
          .when(cCount > 0, e => e.child(div().text_size(10.5).text_color(t.accent).child(`● ${cCount}`)));
      }));

    return h_flex()
      .id("diff-subbar")
      .h(34).flex_none().px(10).gap(8).items_center()
      .bg(t.surface).border_b(1).border_color(t.border)
      .child(
        Popup.new("scope-popup", scopeTrigger).anchor("bottom_left")
          .when(this.openPopup === "scope", p => p.content(scopeMenu))
      )
      .when(files.length === 1 && Boolean(file), e => e.child(
        div().text_size(12).text_color(t.foreground).truncate().max_w(420).child(file.path)
      ))
      .when(files.length > 1, e => e
        .child(
          Popup.new("files-popup", fileTrigger).anchor("bottom_left")
            .when(this.openPopup === "files", p => p.content(fileMenu))
        )
        .child(this.btn("prev-file", "‹", null, (_e, cx) => this.stepDiffFile(-1, cx), { disabled: fileIdx <= 0, tooltip: "Previous file" }))
        .child(this.btn("next-file", "›", null, (_e, cx) => this.stepDiffFile(1, cx), { disabled: fileIdx < 0 || fileIdx >= files.length - 1, tooltip: "Next file" }))
      )
      .when(Boolean(file), e => e
        .when(file.added > 0, x => x.child(div().text_size(11).text_color(t.ansi2).child(`+${file.added}`)))
        .when(file.removed > 0, x => x.child(div().text_size(11).text_color(t.ansi1).child(`−${file.removed}`)))
      )
      .child(div().flex_1())
      .when(Boolean(file), e => e.child(
        this.btn("diff-file-comment", "File comment", null,
          (_e, cx) => this.openNewComposer({ kind: "diff", path: file.path, side: null, lines: null, quote: "" }, cx),
          { tooltip: "Comment on this whole file" })
      ));
  }

  renderDiffMode(t, font) {
    if (this.diffLoading && !this.diffData) {
      return v_flex().flex_1().min_h(0).p(20).child(
        div().text_color(t.muted).child("Loading git diff…")
      );
    }

    const d = this.diffData;
    if (!d?.isRepo) {
      return v_flex().flex_1().min_h(0).p(20).gap(6)
        .child(div().font_semibold().text_color(t.foreground).child("Not a Git repository"))
        .child(div().text_size(12).text_color(t.muted).child(d?.error || "Diff mode is unavailable here. Response mode remains active."));
    }

    if (!d.ok) {
      return v_flex().flex_1().min_h(0).p(20).gap(8)
        .child(div().font_semibold().text_color(t.ansi3).child("Unable to load diff"))
        .child(div().text_size(12).text_color(t.muted).child(d.error || "Unknown git error"))
        .child(this.btn("diff-retry", "Retry", "F5", (_e, cx) => this.loadDiffData(cx)));
    }

    const file = this.currentDiffFile();
    if (!file) {
      return v_flex().flex_1().min_h(0).p(20).gap(6)
        .child(div().font_semibold().text_color(t.foreground).child("No changes in this scope"))
        .child(div().text_size(12).text_color(t.muted).child(`Scope "${this.diffScope}" is clean.`));
    }

    const fileComments = this.comments.filter(c => c.kind === "diff" && c.path === file.path);
    const fileLevel = fileComments.filter(c => !c.lines);
    const byLine = new Map();
    const placedIds = new Set(fileLevel.map(c => c.id));
    for (const c of fileComments) {
      if (c.lines && Number.isFinite(c.lines.end)) {
        const key = `${c.side ?? "new"}:${c.lines.end}`;
        const arr = byLine.get(key) ?? [];
        arr.push(c);
        byLine.set(key, arr);
      }
    }

    const entries = [{ key: "notes-before", comments: [...fileLevel] }];
    const rows = file.rows ?? [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      entries.push({ key: `row-${i}`, row });
      const side = row.new != null ? "new" : row.old != null ? "old" : null;
      const lineNo = side ? row[side] : null;
      const rowComments = [];
      if (side && lineNo != null) {
        for (const c of byLine.get(`${side}:${lineNo}`) ?? []) {
          if (!placedIds.has(c.id)) {
            placedIds.add(c.id);
            rowComments.push(c);
          }
        }
      }
      entries.push({ key: `notes-row-${i}`, comments: rowComments });
    }
    const leftovers = fileComments.filter(c => !placedIds.has(c.id));
    if (leftovers.length) entries[0].comments.push(...leftovers);

    const entryMap = new Map(entries.map(e => [e.key, e]));
    const sel = this.diffSelection;
    const listId = `diff-rows-${file.path}-${this.diffScope}`;

    return v_flex()
      .id("diff-list-wrap")
      .relative().flex_1().min_h(0)
      .on_mouse_down("left", e => { this.diffPress = e; this.diffRelease = null; })
      .on_mouse_up("left", e => { this.diffRelease = e; })
      .child(
        list(listId, entries.length, i => entries[i].key, i => {
          const entry = entries[i];
          if (entry.comments !== undefined) {
            if (!entry.comments.length) return div().h(0);
            return v_flex().children(entry.comments.map(c => this.renderInlineCommentCard(c, t)));
          }
          const row = entry.row;
          if (row.kind === "hunk" || row.kind === "note") {
            return div().w_full().min_h(26).px(12).py(4)
              .bg(t.raised).text_color(row.kind === "note" ? t.ansi3 : t.muted)
              .font_family(font).text_size(11.5)
              .child(row.text);
          }
          const rowSide = row.new != null ? "new" : row.old != null ? "old" : null;
          const rowLine = rowSide ? row[rowSide] : null;
          const active = Boolean(sel && rowSide === sel.side && rowLine >= sel.start && rowLine <= sel.end);
          const bg = active
            ? t.selected
            : row.kind === "add"
              ? t.ansi2 + "18"
              : row.kind === "delete"
                ? t.ansi1 + "18"
                : t.background;
          const sign = row.kind === "add" ? "+" : row.kind === "delete" ? "−" : " ";
          const signColor = row.kind === "add" ? t.ansi2 : row.kind === "delete" ? t.ansi1 : t.dim;
          const noteCount = rowSide && rowLine != null ? (byLine.get(`${rowSide}:${rowLine}`) ?? []).length : 0;

          return h_flex()
            .w_full().min_h(23).py(2).pr(12).gap(8).items_start().cursor_pointer()
            .font_family(font).text_size(12.5)
            .bg(bg).border_l(2).border_color(active ? t.accent : bg)
            .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row.old == null ? "" : String(row.old)))
            .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row.new == null ? "" : String(row.new)))
            .child(div().w(10).flex_none().text_color(signColor).child(sign))
            .child(div().flex_1().min_w(0).text_color(t.foreground).child(row.text || " "))
            .when(noteCount > 0, e => e.child(div().text_size(11).text_color(t.accent).child(`● ${noteCount}`)));
        })
          .size_full()
          .on_item_click((key, cx) => {
            const down = this.diffPress?.local_position;
            const up = this.diffRelease?.local_position;
            if (down && up && Math.hypot(up.x - down.x, up.y - down.y) > 3) return;
            const entry = entryMap.get(key);
            if (!entry) return;
            if (entry.comments !== undefined) {
              if (entry.comments.length) {
                this.openEditComment(entry.comments[0].id, entry.comments.map(c => c.id), cx);
              }
              return;
            }
            const row = entry.row;
            if (!row || row.kind === "hunk" || row.kind === "note") return;
            const side = row.new != null ? "new" : row.old != null ? "old" : null;
            if (!side) return;
            const lineNo = row[side];
            const shift = Boolean(this.diffPress?.modifiers?.shift);
            if (shift && this.diffAnchor && this.diffAnchor.side === side) {
              this.diffSelection = {
                side,
                start: Math.min(this.diffAnchor.line, lineNo),
                end: Math.max(this.diffAnchor.line, lineNo),
              };
            } else {
              this.diffAnchor = { side, line: lineNo };
              this.diffSelection = { side, start: lineNo, end: lineNo };
            }
            const quote = this.extractDiffQuote(file, this.diffSelection);
            const anchor = {
              kind: "diff",
              path: file.path,
              side,
              lines: { start: this.diffSelection.start, end: this.diffSelection.end },
              quote,
            };
            if (this.composerOpen && !this.editingCommentId && !this.composer.value().trim()) {
              this.draftAnchor = anchor;
              cx.notify();
            } else if (!this.composerOpen && !this.sendOpen) {
              this.openNewComposer(anchor, cx, true);
            } else {
              cx.notify();
            }
          })
      )
      .child(Scrollbar.vertical(listId).absolute().inset_0());
  }

  commentLocationLabel(c) {
    if (c.kind === "response") {
      if (c.lines && Number.isFinite(c.lines.start)) {
        const end = c.lines.end ?? c.lines.start;
        return c.lines.start === end ? `Line ${c.lines.start}` : `Lines ${c.lines.start}–${end}`;
      }
      return "Selection";
    }
    if (c.lines && Number.isFinite(c.lines.start)) {
      const end = c.lines.end ?? c.lines.start;
      const span = c.lines.start === end ? `L${c.lines.start}` : `L${c.lines.start}–${end}`;
      return `${c.path} (${c.side === "old" ? "old " : ""}${span})`;
    }
    return `${c.path} (file)`;
  }

  renderInlineCommentCard(c, t) {
    const editing = this.editingCommentId === c.id;
    return v_flex()
      .id(`inline-comment-${c.id}`)
      .mx(12).my(4).p(8).gap(4).rounded(6)
      .bg(t.surface).border(1).border_color(editing ? t.accent : t.border)
      .cursor_pointer()
      .child(
        h_flex().gap(8).items_center().text_size(11)
          .child(div().text_color(t.accent).font_semibold().child(this.commentLocationLabel(c)))
          .when(Boolean(c.stale), e => e.child(div().px(4).py(1).rounded(3).bg(t.raised).text_color(t.ansi3).child("stale")))
          .child(div().flex_1())
          .child(div().text_color(t.dim).child("Click to edit / delete"))
      )
      .child(div().text_size(12.5).text_color(t.foreground).child(c.text));
  }

  renderQueueView(t) {
    return v_flex()
      .id("comments-queue-view")
      .flex_1().min_h(0).p(14).gap(8).overflow_y_scrollbar()
      .child(
        h_flex().items_center().justify_between().mb(4)
          .child(div().font_semibold().text_size(13).child(`Queued comments (${this.comments.length})`))
          .child(this.btn("queue-back", "Back", "Esc", (_e, cx) => { this.showQueue = false; cx.notify(); }))
      )
      .when(!this.comments.length, e => e.child(
        div().p(16).rounded(6).bg(t.surface).border(1).border_color(t.border)
          .text_size(12).text_color(t.muted)
          .child("No comments queued yet. Select text in Response or click lines in Lines / Diff.")
      ))
      .children(this.comments.map(c =>
        v_flex()
          .id(`queue-card-${c.id}`)
          .p(10).gap(6).rounded(6).bg(t.surface).border(1).border_color(t.border)
          .child(
            h_flex().gap(8).items_center()
              .child(div().px(5).py(1).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent)
                .child(c.kind === "response" ? "Response" : "Diff"))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_semibold().text_color(t.foreground)
                .child(this.commentLocationLabel(c)))
              .when(Boolean(c.stale), e => e.child(div().text_size(10.5).text_color(t.ansi3).child("stale")))
              .child(this.btn(`q-jump-${c.id}`, "Go to", null, (_e, cx) => {
                this.showQueue = false;
                this.mode = c.kind;
                if (c.kind === "diff" && c.path) this.selectedFilePath = c.path;
                cx.notify();
              }))
              .child(this.btn(`q-edit-${c.id}`, "Edit", null, (_e, cx) => this.openEditComment(c.id, null, cx)))
              .child(this.btn(`q-del-${c.id}`, "Delete", null, (_e, cx) => this.deleteCommentById(c.id, cx)))
          )
          .when(Boolean(c.quote?.trim()), e => e.child(
            div().px(8).py(4).border_l(2).border_color(t.border).text_size(11.5).text_color(t.muted)
              .child(capQuote(c.quote.trim(), 3))
          ))
          .child(div().text_size(12.5).text_color(t.foreground).child(c.text))
      ));
  }

  renderComposerDrawer(t) {
    const a = this.draftAnchor;
    if (!a) return div().h(0);
    const title = this.editingCommentId
      ? `Edit · ${this.commentLocationLabel(a)}`
      : a.kind === "response"
        ? (a.lines ? `Response · ${a.lines.start === a.lines.end ? `Line ${a.lines.start}` : `Lines ${a.lines.start}–${a.lines.end}`}` : "Response selection")
        : (a.lines
          ? `Diff · ${a.path} (${a.side === "old" ? "old " : ""}${a.lines.start === a.lines.end ? `L${a.lines.start}` : `L${a.lines.start}–${a.lines.end}`})`
          : `Diff · ${a.path} (file)`);
    const canSave = Boolean(this.composer.value().trim());
    const groupComments = this.editingGroupIds
      ? this.comments.filter(c => this.editingGroupIds.includes(c.id))
      : [];

    return v_flex()
      .id("composer-drawer")
      .flex_none().p(10).gap(6)
      .bg(t.surface).border_t(1).border_color(t.border)
      .child(
        h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12).text_color(t.foreground).child(title))
          .when(groupComments.length > 1, e => e.child(
            h_flex().gap(4).children(groupComments.map((gc, idx) =>
              this.btn(`edit-switch-${gc.id}`, `#${idx + 1}`, null, (_e, cx) => this.openEditComment(gc.id, this.editingGroupIds, cx), {
                active: gc.id === this.editingCommentId,
              })
            ))
          ))
          .when(Boolean(this.editingCommentId), e => e.child(
            this.btn("composer-delete", "Delete", null, (_e, cx) => this.deleteEditingComment(cx))
          ))
          .child(this.btn("composer-cancel", "Cancel", "Esc", (_e, cx) => this.cancelComposer(cx)))
      )
      .when(Boolean(a.quote?.trim()), e => e.child(
        div().px(8).py(3).border_l(2).border_color(t.accent).text_size(11).text_color(t.muted).truncate()
          .child(a.quote.replace(/\s+/g, " ").trim())
      ))
      .child(Textarea.new(this.composer).h(72).w_full().text_size(13))
      .child(
        h_flex().justify_end().items_center().gap(8)
          .child(this.btn(
            "composer-save",
            this.editingCommentId ? "Update comment" : "Save comment",
            "Ctrl+Enter",
            (_e, cx) => this.saveComposer(cx),
            { primary: true, disabled: !canSave }
          ))
      );
  }

  renderSendDrawer(t) {
    const info = this.liveTargetInfo();
    const count = this.comments.length;
    const hasPayload = count > 0 || Boolean(this.generalNote.value().trim());
    const dot = statusDotColor(t, info.state, info.exited);
    const stateLabel = info.exited ? "exited" : (info.state || "shell");
    const blocked = !info.exited && info.state === "blocked";
    const working = !info.exited && info.state === "working";

    return v_flex()
      .id("send-drawer")
      .flex_none().p(12).gap(8)
      .bg(t.surface).border_t(1).border_color(t.border)
      .child(
        h_flex().gap(8).items_center()
          .child(div().size(8).rounded(4).bg(dot))
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12.5).text_color(t.foreground)
            .child(`Send ${count} comment${count === 1 ? "" : "s"} → ${info.target ?? "?"} · ${info.app ?? "terminal"} · ${stateLabel}`))
          .child(this.btn("send-cancel", "Cancel", "Esc", (_e, cx) => this.closeSend(cx), { disabled: this.sending }))
      )
      .child(Textarea.new(this.generalNote).h(64).w_full().text_size(13))
      .when(this.sendingWaitHint, e => e.child(
        div().text_size(11.5).text_color(t.ansi3).child("Waiting for target pane quiet…")
      ))
      .when(info.exited, e => e.child(
        div().text_size(11.5).text_color(t.ansi1).child("Source terminal closed — use Copy (Ctrl+Shift+C).")
      ))
      .when(blocked, e => e.child(
        div().text_size(11.5).text_color(t.ansi1).child("Agent is waiting on a prompt — answer it first, or use Force send / Copy.")
      ))
      .when(working, e => e.child(
        div().text_size(11.5).text_color(t.ansi3).child("Agent is working — wait for idle, or click Send anyway.")
      ))
      .when(Boolean(this.sendError), e => e.child(
        div().text_size(11.5).text_color(t.ansi1).child(this.sendError)
      ))
      .child(
        h_flex().justify_end().items_center().gap(8)
          .child(this.btn("send-copy", this.copiedNotice ? "Copied ✓" : "Copy", "Ctrl+Shift+C", (_e, cx) => this.copyPayload(cx), {
            disabled: !hasPayload,
          }))
          .when((blocked || working) && !info.exited, e => e.child(
            this.btn("send-force", blocked ? "Force send" : "Send anyway", null, (_e, cx) => this.sendReview(cx, true), {
              disabled: this.sending || !hasPayload,
            })
          ))
          .when(!blocked && !working, e => e.child(
            this.btn("send-confirm", this.sending ? "Sending…" : "Send review", "Ctrl+Enter", (_e, cx) => this.sendReview(cx, false), {
              primary: true,
              disabled: this.sending || info.exited || !hasPayload,
            })
          ))
      );
  }

  renderFooter(t) {
    const info = this.liveTargetInfo();
    const dot = statusDotColor(t, info.state, info.exited);
    const stateLabel = info.exited ? "exited" : (info.state || "shell");
    const tip = this.mode === "diff"
      ? "Click line or Shift+click range to comment"
      : this.responseView === "rendered"
        ? "Drag-select text to comment · Ctrl+C copies"
        : "Click line or Shift+click range to comment";

    return h_flex()
      .id("review-footer")
      .h(28).flex_none().px(12).gap(8).items_center()
      .bg(t.chrome).border_t(1).border_color(t.border)
      .child(div().size(7).rounded(4).bg(dot))
      .child(div().text_size(11).text_color(t.muted).child(
        info.target ? `→ ${info.target} · ${info.app ?? "terminal"} · ${stateLabel}` : "No source terminal"
      ))
      .child(div().flex_1())
      .child(div().text_size(11).text_color(t.dim).child(tip));
  }

  render() {
    const t = theme();
    const font = settings().font ?? "JetBrains Mono";

    return v_flex()
      .id("review-root")
      .size_full().min_h(0)
      .bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_key_down((event, cx) => this.handleKey(event, cx))
      .child(this.renderHeader(t))
      .when(Boolean(this.notice), e => e.child(
        h_flex().px(12).py(5).gap(8).items_center().bg(t.raised).border_b(1).border_color(t.border)
          .child(div().flex_1().text_size(11.5).text_color(t.ansi3).child(this.notice))
          .child(this.btn("dismiss-notice", "Dismiss", null, (_e, cx) => { this.notice = null; cx.notify(); }))
      ))
      .when(!this.showQueue && this.mode === "response", e => e.child(this.renderResponseSubbar(t)))
      .when(!this.showQueue && this.mode === "diff", e => e.child(this.renderDiffSubbar(t)))
      .when(this.showQueue, e => e.child(this.renderQueueView(t)))
      .when(!this.showQueue && this.mode === "response", e => e.child(this.renderResponseMode(t, font)))
      .when(!this.showQueue && this.mode === "diff", e => e.child(this.renderDiffMode(t, font)))
      .when(this.composerOpen && !this.sendOpen, e => e.child(this.renderComposerDrawer(t)))
      .when(this.sendOpen, e => e.child(this.renderSendDrawer(t)))
      .when(!this.sendOpen, e => e.child(this.renderFooter(t)));
  }
}
