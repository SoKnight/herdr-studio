// IntelliJ IDEA-style smart caret & indentation helpers for studio-editor.
// Pure functions so every edge case can be unit-tested independently of GPUI.

/**
 * Return line bounds and leading-whitespace info around a UTF-16 offset.
 */
export function lineBounds(text, offset) {
  const len = text.length;
  const pos = Math.max(0, Math.min(len, offset));
  let lineStart = text.lastIndexOf("\n", Math.max(0, pos - 1));
  lineStart = lineStart === -1 ? 0 : lineStart + 1;
  let lineEnd = text.indexOf("\n", pos);
  if (lineEnd === -1) lineEnd = len;
  if (lineEnd > lineStart && text[lineEnd - 1] === "\r") lineEnd -= 1;

  let indentEnd = lineStart;
  while (indentEnd < lineEnd && (text[indentEnd] === " " || text[indentEnd] === "\t")) {
    indentEnd += 1;
  }
  return {
    lineStart,
    lineEnd,
    indentEnd,
    col: pos - lineStart,
    indentLen: indentEnd - lineStart,
  };
}

/**
 * Smart Home (IDEA-style): toggles between first non-whitespace char and column 0.
 * Called after GPUI moved caret to column 0 (or directly on Home).
 */
export function computeSmartHome(text, currentSel, prevSel, shift = false) {
  const prevPos = prevSel?.start ?? currentSel.start;
  const b = lineBounds(text, prevPos);
  if (b.indentLen === 0) return null; // no leading whitespace, column 0 is already optimal

  // If previously at first non-whitespace char, go to column 0; otherwise go to indentEnd
  const target = prevPos === b.indentEnd ? b.lineStart : b.indentEnd;
  if (!shift) {
    if (currentSel.start === target && currentSel.end === target) return null;
    return { start: target, end: target };
  }
  // With Shift, preserve the anchor (the end of previous selection that didn't move)
  const anchor = prevSel && prevSel.end !== prevPos ? prevSel.end : (prevSel?.start ?? currentSel.end);
  const start = Math.min(anchor, target);
  const end = Math.max(anchor, target);
  if (currentSel.start === start && currentSel.end === end) return null;
  return { start, end };
}

/**
 * Smart Left/Right caret movement across leading spaces (treats space-indents like tab stops).
 * Runs right after GPUI moved the caret by 1 character.
 */
export function computeSmartIndentStep(text, currentSel, prevSel, direction, tabSize = 4, shift = false) {
  if (!prevSel || tabSize <= 1) return null;
  const step = Math.max(2, tabSize);
  // Only adjust single-char caret moves (no existing range collapse unless Shift)
  if (!shift && (prevSel.start !== prevSel.end || currentSel.start !== currentSel.end)) return null;

  const prevPos = prevSel.start;
  const curPos = direction === "left" ? currentSel.start : currentSel.end;
  // Must have moved by exactly 1 char on the same line
  if (Math.abs(curPos - prevPos) !== 1) return null;

  const b = lineBounds(text, prevPos);
  if (curPos < b.lineStart || curPos > b.lineEnd) return null;
  // Only apply inside leading space-only indentation
  const lead = text.slice(b.lineStart, b.indentEnd);
  if (!lead || lead.includes("\t")) return null;

  const prevCol = prevPos - b.lineStart;
  const curCol = curPos - b.lineStart;

  let targetCol = null;
  if (direction === "right") {
    // Moving right from inside leading spaces: jump to next tab stop (clamped to indentEnd)
    if (prevCol < b.indentLen) {
      const nextStop = Math.floor(prevCol / step) * step + step;
      targetCol = Math.min(b.indentLen, nextStop);
    }
  } else if (direction === "left") {
    // Moving left into or inside leading spaces: jump to previous tab stop
    if (prevCol > 0 && prevCol <= b.indentLen) {
      const prevStop = Math.ceil(prevCol / step) * step - step;
      targetCol = Math.max(0, prevStop);
    }
  }

  if (targetCol === null || targetCol === curCol) return null;
  const targetPos = b.lineStart + targetCol;
  if (!shift) return { start: targetPos, end: targetPos };

  const anchor = direction === "left" ? currentSel.end : currentSel.start;
  return { start: Math.min(anchor, targetPos), end: Math.max(anchor, targetPos) };
}

/**
 * Smart Backspace: when a single space was deleted inside leading spaces,
 * return the extra range [delStart, delEnd] to remove so the caret lands on the previous tab stop.
 */
export function computeSmartBackspace(prevText, nextText, nextSel, tabSize = 4) {
  if (tabSize <= 1 || nextSel.start !== nextSel.end) return null;
  if (prevText.length - nextText.length !== 1) return null;
  const pos = nextSel.start;
  // Verify the single deleted char at `pos` was a space
  if (prevText[pos] !== " ") return null;
  if (prevText.slice(0, pos) !== nextText.slice(0, pos) || prevText.slice(pos + 1) !== nextText.slice(pos)) {
    return null;
  }

  const b = lineBounds(nextText, pos);
  const before = nextText.slice(b.lineStart, pos);
  // Only inside pure leading spaces (at least 1 space still before caret)
  if (!before || !/^ +$/.test(before)) return null;

  const prevCol = before.length + 1; // column before the 1 deleted space
  const targetCol = Math.floor((prevCol - 1) / tabSize) * tabSize;
  const extraDelete = before.length - targetCol;
  if (extraDelete <= 0) return null;

  return { start: b.lineStart + targetCol, end: pos };
}

/**
 * Smart Enter: when a single newline was just inserted, compute auto-indent (and `{|}` expansion).
 * Returns null if the editor already inserted indentation or if the edit wasn't a plain newline.
 */
export function computeSmartEnter(prevText, nextText, nextSel, tabSize = 4, hardTabs = false, syntaxId = "") {
  if (nextSel.start !== nextSel.end) return null;
  if (nextText.length - prevText.length !== 1) return null;
  const pos = nextSel.start;
  if (pos <= 0 || nextText[pos - 1] !== "\n") return null;
  if (prevText.slice(0, pos - 1) !== nextText.slice(0, pos - 1) || prevText.slice(pos - 1) !== nextText.slice(pos)) {
    return null;
  }

  const prevLine = lineBounds(nextText, pos - 1);
  const prevIndent = nextText.slice(prevLine.lineStart, prevLine.indentEnd);
  const prevTrimmed = nextText.slice(prevLine.indentEnd, prevLine.lineEnd).trimEnd();
  const unit = hardTabs ? "\t" : " ".repeat(Math.max(1, tabSize));

  const lastChar = prevTrimmed.slice(-1);
  const nextChar = nextText[pos] ?? "";
  const opensBlock =
    lastChar === "{" ||
    lastChar === "[" ||
    lastChar === "(" ||
    (lastChar === ":" && (syntaxId === "yaml" || syntaxId === "python"));

  // `{|}`, `[|]`, `(|)` -> split onto 3 lines with caret centered on indented middle line
  const matchingClose = (lastChar === "{" && nextChar === "}")
    || (lastChar === "[" && nextChar === "]")
    || (lastChar === "(" && nextChar === ")");

  if (matchingClose) {
    const inner = prevIndent + unit;
    return {
      insert: `${inner}\n${prevIndent}`,
      cursorPos: pos + inner.length,
    };
  }

  const targetIndent = opensBlock ? prevIndent + unit : prevIndent;
  if (!targetIndent) return null;
  return {
    insert: targetIndent,
    cursorPos: pos + targetIndent.length,
  };
}
