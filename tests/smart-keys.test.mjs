import test from "node:test";
import assert from "node:assert/strict";
import {
  computeSmartBackspace,
  computeSmartEnter,
  computeSmartHome,
  computeSmartIndentStep,
} from "../mods/studio-editor/smart-keys.js";

test("computeSmartHome toggles between first non-whitespace char and column 0", () => {
  const text = "    val x = 1\n";
  // Caret was at end of line (pos 13), GPUI moved to col 0 -> should jump to indentEnd (4)
  assert.deepEqual(
    computeSmartHome(text, { start: 0, end: 0 }, { start: 13, end: 13 }, false),
    { start: 4, end: 4 },
  );
  // Caret was already at indentEnd (4), GPUI moved to col 0 -> stay at 0 (null = no override)
  assert.equal(
    computeSmartHome(text, { start: 0, end: 0 }, { start: 4, end: 4 }, false),
    null,
  );
  // Caret was at col 0, Smart Home jumps to indentEnd (4)
  assert.deepEqual(
    computeSmartHome(text, { start: 0, end: 0 }, { start: 0, end: 0 }, false),
    { start: 4, end: 4 },
  );
});

test("computeSmartIndentStep jumps across 4-space indentation like tab stops", () => {
  const text = "        foo()";
  // Moving right from col 0 (GPUI moved to col 1) -> jump to col 4
  assert.deepEqual(
    computeSmartIndentStep(text, { start: 1, end: 1 }, { start: 0, end: 0 }, "right", 4, false),
    { start: 4, end: 4 },
  );
  // Moving right from col 4 (GPUI moved to col 5) -> jump to col 8
  assert.deepEqual(
    computeSmartIndentStep(text, { start: 5, end: 5 }, { start: 4, end: 4 }, "right", 4, false),
    { start: 8, end: 8 },
  );
  // Moving left from col 8 (GPUI moved to col 7) -> jump to col 4
  assert.deepEqual(
    computeSmartIndentStep(text, { start: 7, end: 7 }, { start: 8, end: 8 }, "left", 4, false),
    { start: 4, end: 4 },
  );
  // Moving left from col 4 (GPUI moved to col 3) -> jump to col 0
  assert.deepEqual(
    computeSmartIndentStep(text, { start: 3, end: 3 }, { start: 4, end: 4 }, "left", 4, false),
    { start: 0, end: 0 },
  );
  // Inside actual code (col 9 -> 10) -> untouched
  assert.equal(
    computeSmartIndentStep(text, { start: 10, end: 10 }, { start: 9, end: 9 }, "right", 4, false),
    null,
  );
});

test("computeSmartBackspace removes full tab stop inside leading spaces", () => {
  const prev = "        val x = 1";
  const next = "       val x = 1"; // 1 space deleted at col 7
  assert.deepEqual(
    computeSmartBackspace(prev, next, { start: 7, end: 7 }, 4),
    { start: 4, end: 7 },
  );
  // Deleting 1 space at col 5 (prevCol=5 -> targetCol=4) needs no extra delete
  assert.equal(
    computeSmartBackspace("     x", "    x", { start: 4, end: 4 }, 4),
    null,
  );
});

test("computeSmartEnter preserves indent, increases after braces, and splits {}", () => {
  // Plain line with 4-space indent
  assert.deepEqual(
    computeSmartEnter("    val a = 1", "    val a = 1\n", { start: 14, end: 14 }, 4, false, "kotlin"),
    { insert: "    ", cursorPos: 18 },
  );
  // Line ending with `{`
  assert.deepEqual(
    computeSmartEnter("    fun f() {", "    fun f() {\n", { start: 14, end: 14 }, 4, false, "kotlin"),
    { insert: "        ", cursorPos: 22 },
  );
  // Caret between `{` and `}`
  assert.deepEqual(
    computeSmartEnter("    fun f() {}", "    fun f() {\n}", { start: 14, end: 14 }, 4, false, "kotlin"),
    { insert: "        \n    ", cursorPos: 22 },
  );
});
