import test from "node:test";
import assert from "node:assert/strict";
import { buildReviewTree, flattenReviewTree } from "../mods/studio-review/tree.js";
import { tokenizeCode, langInfoForPath } from "../mods/studio-review/syntax.js";
import { detectLanguage, stripJsonc } from "../mods/studio-editor/lang.js";

const THEME = {
  foreground: "#cdd6f4",
  muted: "#a6adc8",
  dim: "#6c7086",
  accent: "#cba6f7",
  ansi2: "#a6e3a1",
  ansi3: "#f9e2af",
  ansi4: "#89b4fa",
  ansi5: "#cba6f7",
  ansi6: "#94e2d5",
};

test("buildReviewTree compacts JVM modules and dot-joined packages", () => {
  const files = [
    { path: "core/src/main/kotlin/me/soknight/app/ui/MainView.kt", status: "M", group: "unstaged", add: 12, del: 3 },
    { path: "core/src/main/kotlin/me/soknight/app/ui/Theme.kt", status: "A", group: "unstaged", add: 40, del: 0 },
    { path: "core/src/main/kotlin/me/soknight/app/net/Client.kt", status: "M", group: "unstaged", add: 5, del: 2 },
    { path: "infra/k8s/prod/ingress.yaml", status: "M", group: "unstaged", add: 2, del: 1 },
  ];

  const tree = buildReviewTree("unstaged", files);
  assert.equal(tree.length, 2);

  const core = tree.find(n => n.label.startsWith("core"));
  assert.ok(core, "core module node expected");
  assert.equal(core.kind, "module");
  assert.equal(core.files.length, 3);
  assert.equal(core.add, 57);
  assert.equal(core.del, 5);

  const flat = flattenReviewTree(tree, new Set());
  const labels = flat.map(r => r.node.label);
  assert.ok(labels.some(l => l.includes("me.soknight.app")), `expected compacted package me.soknight.app in ${JSON.stringify(labels)}`);
  assert.ok(labels.includes("infra/k8s/prod"), `expected slash-compacted dir infra/k8s/prod in ${JSON.stringify(labels)}`);
  assert.ok(labels.includes("MainView.kt"));
  assert.ok(labels.includes("Client.kt"));
});

test("flattenReviewTree respects collapsed branches while preserving branch file lists", () => {
  const files = [
    { path: "a/b/one.ts", status: "M", group: "staged", add: 1, del: 0 },
    { path: "a/b/two.ts", status: "M", group: "staged", add: 2, del: 1 },
  ];
  const tree = buildReviewTree("staged", files);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].label, "a/b");
  assert.equal(tree[0].files.length, 2);

  const collapsed = new Set([tree[0].id]);
  const rows = flattenReviewTree(tree, collapsed);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].collapsed, true);
});

test("detectLanguage resolves Kotlin, Java, TypeScript, and DevOps formats", () => {
  assert.equal(detectLanguage("src/Main.kt").label, "Kotlin");
  assert.equal(detectLanguage("build.gradle.kts").label, "Gradle Kotlin");
  assert.equal(detectLanguage("App.java").editorLang, "java");
  assert.equal(detectLanguage("index.tsx").label, "TSX");
  assert.equal(detectLanguage("deploy/Dockerfile").label, "Dockerfile");
  assert.equal(detectLanguage("Dockerfile.prod").label, "Dockerfile");
  assert.equal(detectLanguage("compose.yaml").editorLang, "yaml");
  assert.equal(detectLanguage("Cargo.toml").label, "TOML");
  assert.equal(detectLanguage("config.kdl").label, "KDL");
  assert.equal(detectLanguage("main.tf").label, "Terraform");
  assert.equal(detectLanguage("herdr.service").editorLang, "properties");
  assert.equal(detectLanguage("README.md").editorLang, "markdown");
});

test("tokenizeCode highlights Kotlin, YAML, Dockerfile, JSON, and SQL", () => {
  const kt = tokenizeCode("data class User(val id: Int) // comment", "User.kt", THEME);
  assert.ok(kt.some(tok => tok.text === "data" && tok.color === THEME.accent));
  assert.ok(kt.some(tok => tok.text === "// comment" && tok.color === THEME.dim));

  const yml = tokenizeCode("  replicas: 3", "deploy.yaml", THEME);
  assert.ok(yml.some(tok => tok.text === "replicas" && tok.color === THEME.ansi4));

  const df = tokenizeCode("FROM eclipse-temurin:21-jre AS runtime", "Dockerfile", THEME);
  assert.ok(df.some(tok => tok.text === "FROM" && tok.color === THEME.accent));

  const js = tokenizeCode('  "name": "herdr-studio"', "package.json", THEME);
  assert.ok(js.some(tok => tok.text === '"name"' && tok.color === THEME.ansi4));
  assert.ok(js.some(tok => tok.text === '"herdr-studio"' && tok.color === THEME.ansi2));

  assert.equal(langInfoForPath("schema.sql").id, "sql");
  const sql = tokenizeCode("SELECT id FROM users -- active", "schema.sql", THEME);
  assert.ok(sql.some(tok => tok.text === "SELECT" && tok.color === THEME.accent));
  assert.ok(sql.some(tok => tok.text === "-- active" && tok.color === THEME.dim));
});

test("stripJsonc parses tsconfig-style comments and trailing commas without breaking URLs", () => {
  const raw = `{
    // line comment
    "compilerOptions": {
      /* block comment */
      "baseUrl": "https://example.com/a//b",
      "strict": true,
    },
  }`;
  const parsed = JSON.parse(stripJsonc(raw));
  assert.equal(parsed.compilerOptions.baseUrl, "https://example.com/a//b");
  assert.equal(parsed.compilerOptions.strict, true);
});
