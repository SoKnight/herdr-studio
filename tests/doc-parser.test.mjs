import test from "node:test";
import assert from "node:assert/strict";
import { detectFlavor, parseDocBlock, buildDisplayItems } from "../mods/studio-review/doc-parser.js";

test("detectFlavor recognizes KDoc and Javadoc", () => {
  assert.equal(detectFlavor("src/App.kt"), "kdoc");
  assert.equal(detectFlavor("build.gradle.kts"), "kdoc");
  assert.equal(detectFlavor("src/Service.java"), "javadoc");
  assert.equal(detectFlavor("app/main.js"), "javadoc");
  assert.equal(detectFlavor("src/main.rs"), null);
});

test("parseDocBlock handles Javadoc HTML, inline tags and block tags", () => {
  const raw = [
    "/**",
    " * Loads user profile via {@link UserRepo#findById} and validates {@code id}.",
    " * <p>Throws if absent.</p>",
    " * <ul><li>Fast path</li><li><b>Cached</b> &amp; safe</li></ul>",
    " * @param id user identifier",
    " *           across workspaces",
    " * @return loaded user or null",
    " * @throws IllegalArgumentException when id is blank",
    " * @deprecated Use loadAsync instead",
    " */",
  ];
  const parsed = parseDocBlock(raw, "javadoc");
  assert.equal(parsed.flavor, "javadoc");
  assert.match(parsed.summary, /\[UserRepo#findById\]/);
  assert.match(parsed.summary, /`id`/);
  assert.equal(parsed.blocks[1].text, "Throws if absent.");
  assert.equal(parsed.blocks[2].type, "list");
  assert.deepEqual(parsed.blocks[2].items, ["Fast path", "**Cached** & safe"]);
  assert.deepEqual(parsed.tags.params, [{ name: "id", desc: "user identifier across workspaces" }]);
  assert.deepEqual(parsed.tags.returns, ["loaded user or null"]);
  assert.deepEqual(parsed.tags.throws, [{ name: "IllegalArgumentException", desc: "when id is blank" }]);
  assert.deepEqual(parsed.tags.deprecated, ["Use loadAsync instead"]);
});

test("parseDocBlock handles KDoc Markdown, fenced code and @property", () => {
  const raw = [
    "/**",
    " * Evaluates [PolicyEngine] rules.",
    " *",
    " * ```kotlin",
    " * engine.check(user)",
    " * ```",
    " * @property strict fails closed on error",
    " * @see AuditLog",
    " */",
  ];
  const parsed = parseDocBlock(raw, "kdoc");
  assert.equal(parsed.flavor, "kdoc");
  assert.equal(parsed.blocks[0].text, "Evaluates [PolicyEngine] rules.");
  assert.equal(parsed.blocks[1].type, "code");
  assert.equal(parsed.blocks[1].lang, "kotlin");
  assert.equal(parsed.blocks[1].code, "engine.check(user)");
  assert.deepEqual(parsed.tags.properties, [{ name: "strict", desc: "fails closed on error" }]);
  assert.deepEqual(parsed.tags.see, ["AuditLog"]);
});

test("buildDisplayItems classifies added/context/edited doc blocks and groups // comments", () => {
  const rows = [
    { kind: "hunk", text: "@@ -1,9 +1,12 @@", oldLine: 1, newLine: 1 },
    { kind: "+", text: "/**", oldLine: null, newLine: 1 },
    { kind: "+", text: " * New KDoc.", oldLine: null, newLine: 2 },
    { kind: "+", text: " */", oldLine: null, newLine: 3 },
    { kind: " ", text: "/**", oldLine: 1, newLine: 4 },
    { kind: "-", text: " * Old text.", oldLine: 2, newLine: 5 },
    { kind: "+", text: " * Updated text.", oldLine: null, newLine: 5 },
    { kind: " ", text: " */", oldLine: 3, newLine: 6 },
    { kind: " ", text: "// note 1", oldLine: 4, newLine: 7 },
    { kind: "+", text: "// note 2", oldLine: null, newLine: 8 },
    { kind: " ", text: "fun run() = Unit", oldLine: 5, newLine: 9 },
  ];
  const items = buildDisplayItems("Runner.kt", rows);
  assert.equal(items.length, 5);
  assert.equal(items[0].type, "hunk");
  assert.equal(items[1].type, "doc-block");
  assert.equal(items[1].diffKind, "added");
  assert.equal(items[1].defaultRendered, true);
  assert.equal(items[2].type, "doc-block");
  assert.equal(items[2].diffKind, "edited");
  assert.equal(items[2].defaultRendered, false);
  assert.equal(items[2].parsed.summary, "Updated text.");
  assert.equal(items[3].type, "comment-group");
  assert.equal(items[3].lineCount, 2);
  assert.equal(items[4].type, "code");
});
