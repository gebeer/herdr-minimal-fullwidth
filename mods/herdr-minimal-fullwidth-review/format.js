function lineOffsets(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineOfOffset(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi + 1;
}

/** Convert UTF-16 offsets `{ start, end }` into 1-based inclusive line numbers. */
export function rangeToLines(markdown, range) {
  if (
    typeof markdown !== "string" ||
    !markdown.length ||
    !range ||
    !Number.isFinite(range.start) ||
    !Number.isFinite(range.end)
  ) {
    return null;
  }
  const len = markdown.length;
  const lo = Math.max(0, Math.min(len, Math.min(range.start, range.end)));
  const hi = Math.max(0, Math.min(len, Math.max(range.start, range.end)));
  const starts = lineOffsets(markdown);
  const start = lineOfOffset(starts, lo);
  const endOffset = hi > lo ? hi - 1 : hi;
  const end = Math.max(start, lineOfOffset(starts, endOffset));
  return { start, end };
}

/** Convert 1-based inclusive line numbers `{ start, end }` into UTF-16 offsets. */
export function linesToRange(markdown, lines) {
  if (
    typeof markdown !== "string" ||
    !markdown.length ||
    !lines ||
    !Number.isFinite(lines.start)
  ) {
    return null;
  }
  const rawEnd = Number.isFinite(lines.end) ? lines.end : lines.start;
  const starts = lineOffsets(markdown);
  const count = starts.length;
  const s = Math.max(1, Math.min(count, Math.trunc(Math.min(lines.start, rawEnd))));
  const e = Math.max(1, Math.min(count, Math.trunc(Math.max(lines.start, rawEnd))));
  const start = starts[s - 1];
  let end = e < count ? starts[e] - 1 : markdown.length;
  if (end > start && markdown.charCodeAt(end - 1) === 13) {
    end -= 1;
  }
  return { start, end };
}

/** Cap a multi-line quote to at most `maxLines`, appending `…` when truncated. */
export function capQuote(text, maxLines = 6) {
  if (typeof text !== "string" || !text) return "";
  const limit = Math.max(1, Math.trunc(maxLines));
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length <= limit) return lines.join("\n");
  return `${lines.slice(0, limit).join("\n")}\n…`;
}

/** Extract 1-based inclusive line slice from `text` and cap to `maxLines`. */
export function extractQuoteFromLines(text, lines, maxLines = 6) {
  if (
    typeof text !== "string" ||
    !text ||
    !lines ||
    !Number.isFinite(lines.start)
  ) {
    return "";
  }
  const rawEnd = Number.isFinite(lines.end) ? lines.end : lines.start;
  const all = text.replace(/\r\n/g, "\n").split("\n");
  const s = Math.max(1, Math.min(all.length, Math.trunc(Math.min(lines.start, rawEnd))));
  const e = Math.max(1, Math.min(all.length, Math.trunc(Math.max(lines.start, rawEnd))));
  return capQuote(all.slice(s - 1, e).join("\n"), maxLines);
}

/**
 * Re-anchor existing response comments against refreshed Markdown.
 * Preserves exact matches, re-anchors unique exact quotes, and marks ambiguous/missing
 * ones `stale: true` with `range: null` so `.highlight_range` never paints shifted offsets.
 */
export function reconcileResponseComments(comments, newMarkdown) {
  if (!Array.isArray(comments)) return [];
  const hasText = typeof newMarkdown === "string" && newMarkdown.length > 0;

  return comments.map((comment) => {
    if (!comment || comment.kind !== "response") {
      return comment ? { ...comment } : comment;
    }
    if (!hasText) {
      return { ...comment, range: null, stale: true };
    }

    const quote = typeof comment.quote === "string" ? comment.quote : "";

    // 1. Exact UTF-16 range match
    if (
      comment.range &&
      Number.isFinite(comment.range.start) &&
      Number.isFinite(comment.range.end) &&
      comment.range.start >= 0 &&
      comment.range.end <= newMarkdown.length &&
      comment.range.start <= comment.range.end
    ) {
      const slice = newMarkdown.slice(comment.range.start, comment.range.end);
      if (quote && slice === quote) {
        const lines = rangeToLines(newMarkdown, comment.range);
        return {
          ...comment,
          range: { start: comment.range.start, end: comment.range.end },
          lines,
          stale: false,
        };
      }
    }

    // 2. Exact line-number match (handles Lines-mode comments & capped quotes)
    if (comment.lines && Number.isFinite(comment.lines.start) && quote) {
      const atLines = extractQuoteFromLines(newMarkdown, comment.lines, 6);
      if (atLines === quote) {
        const range = linesToRange(newMarkdown, comment.lines);
        return { ...comment, range, stale: false };
      }
    }

    // 3. Unique exact quote occurrence anywhere in the new text
    if (quote) {
      const firstIdx = newMarkdown.indexOf(quote);
      if (firstIdx !== -1 && newMarkdown.indexOf(quote, firstIdx + 1) === -1) {
        const range = { start: firstIdx, end: firstIdx + quote.length };
        const lines = rangeToLines(newMarkdown, range);
        return { ...comment, range, lines, stale: false };
      }
    }

    return { ...comment, range: null, stale: true };
  });
}

function formatBlockQuote(quote) {
  const capped = capQuote(quote.trimEnd(), 6);
  if (!capped) return [];
  return capped.split("\n").map((line) => (line.length ? `  > ${line}` : "  >"));
}

function formatBodyLines(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return [];
  return trimmed
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => (line.length ? `  ${line}` : ""));
}

/** Format general note + response/diff comments as concise agent-ready Markdown. */
export function formatReviewPayload({ comments = [], generalNote = "" } = {}) {
  const note = typeof generalNote === "string" ? generalNote.trim() : "";
  const list = Array.isArray(comments) ? comments : [];
  const responseComments = list.filter(
    (c) => c && c.kind === "response" && (c.text?.trim() || c.quote?.trim())
  );
  const diffComments = list.filter(
    (c) => c && c.kind === "diff" && (c.text?.trim() || c.quote?.trim())
  );

  if (!note && !responseComments.length && !diffComments.length) {
    return "";
  }

  const sections = ["Review feedback:"];

  if (note) {
    sections.push(`### General\n${note}`);
  }

  if (responseComments.length) {
    const items = responseComments.map((c) => {
      let loc = "Excerpt";
      if (c.lines && Number.isFinite(c.lines.start)) {
        const end = Number.isFinite(c.lines.end) ? c.lines.end : c.lines.start;
        loc = c.lines.start === end ? `Line ${c.lines.start}` : `Lines ${c.lines.start}–${end}`;
      }
      if (c.stale) loc += " (stale)";
      const lines = [`- ${loc}:`];
      if (c.quote?.trim()) lines.push(...formatBlockQuote(c.quote));
      lines.push(...formatBodyLines(c.text));
      return lines.join("\n");
    });
    sections.push(`### Response comments\n${items.join("\n")}`);
  }

  if (diffComments.length) {
    const items = diffComments.map((c) => {
      let loc = "(file)";
      if (c.lines && Number.isFinite(c.lines.start)) {
        const end = Number.isFinite(c.lines.end) ? c.lines.end : c.lines.start;
        const span = c.lines.start === end ? `L${c.lines.start}` : `L${c.lines.start}–${end}`;
        const side = c.side === "old" ? "old " : "";
        loc = `(${side}${span})`;
      }
      const lines = [`- \`${c.path}\` ${loc}:`];
      if (c.quote?.trim()) lines.push(...formatBlockQuote(c.quote));
      lines.push(...formatBodyLines(c.text));
      return lines.join("\n");
    });
    sections.push(`### Diff comments\n${items.join("\n")}`);
  }

  return sections.join("\n\n");
}

/** Build `hc` argv for sending review feedback safely to a terminal. */
export function buildHcSendArgs({ target, payload, agentState: _agentState, force = false }) {
  return force ? ["send", "--force", target, payload] : ["send", target, payload];
}

/** Format `hc` CLI JSON or plain-text error output into a clean human-readable message. */
export function formatHcError(raw) {
  if (raw == null) return "";
  const text = typeof raw === "string" ? raw.trim() : "";
  if (typeof raw === "object" && raw.error) {
    const msg = typeof raw.error.message === "string" ? raw.error.message.trim() : "";
    const hint = typeof raw.error.hint === "string" ? raw.error.hint.trim() : "";
    if (msg && hint) return `${msg} — ${hint}`;
    return msg || hint || "";
  }
  if (!text) return "";
  try {
    const parsed = JSON.parse(text);
    const err = parsed?.error;
    if (err && typeof err === "object") {
      const msg = typeof err.message === "string" ? err.message.trim() : "";
      const hint = typeof err.hint === "string" ? err.hint.trim() : "";
      if (msg && hint) return `${msg} — ${hint}`;
      if (msg || hint) return msg || hint;
    }
    if (typeof parsed?.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // Non-JSON output; return trimmed text below
  }
  return text;
}
