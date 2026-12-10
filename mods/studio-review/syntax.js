// Multi-language syntax highlighter for studio-review diff rows and inline editor mapping.
// Covers Kotlin, Java, TypeScript/JS, Markdown, HTML/XML, YAML, TOML, JSON, Dockerfile,
// Shell/Bash, Properties/ENV/INI/Systemd, KDL, HCL/Terraform, SQL, Groovy/Gradle.

const LANG_EXT = {
  kt: { id: "kotlin", editorLang: "scala", tabSize: 4 },
  kts: { id: "kotlin", editorLang: "scala", tabSize: 4 },
  java: { id: "java", editorLang: "java", tabSize: 4 },
  groovy: { id: "groovy", editorLang: "groovy", tabSize: 4 },
  gradle: { id: "groovy", editorLang: "groovy", tabSize: 4 },
  ts: { id: "ts", editorLang: "js", tabSize: 2 },
  tsx: { id: "ts", editorLang: "js", tabSize: 2 },
  mts: { id: "ts", editorLang: "js", tabSize: 2 },
  cts: { id: "ts", editorLang: "js", tabSize: 2 },
  js: { id: "ts", editorLang: "js", tabSize: 2 },
  jsx: { id: "ts", editorLang: "js", tabSize: 2 },
  mjs: { id: "ts", editorLang: "js", tabSize: 2 },
  cjs: { id: "ts", editorLang: "js", tabSize: 2 },
  yml: { id: "yaml", editorLang: "yaml", tabSize: 2 },
  yaml: { id: "yaml", editorLang: "yaml", tabSize: 2 },
  toml: { id: "toml", editorLang: "yaml", tabSize: 2 },
  json: { id: "json", editorLang: "json", tabSize: 2 },
  jsonc: { id: "json", editorLang: "json", tabSize: 2 },
  json5: { id: "json", editorLang: "json", tabSize: 2 },
  xml: { id: "xml", editorLang: "xml", tabSize: 2 },
  fxml: { id: "xml", editorLang: "xml", tabSize: 2 },
  svg: { id: "xml", editorLang: "xml", tabSize: 2 },
  pom: { id: "xml", editorLang: "xml", tabSize: 2 },
  iml: { id: "xml", editorLang: "xml", tabSize: 2 },
  html: { id: "xml", editorLang: "html", tabSize: 2 },
  htm: { id: "xml", editorLang: "html", tabSize: 2 },
  md: { id: "markdown", editorLang: "markdown", tabSize: 2 },
  mdx: { id: "markdown", editorLang: "markdown", tabSize: 2 },
  markdown: { id: "markdown", editorLang: "markdown", tabSize: 2 },
  dockerfile: { id: "dockerfile", editorLang: "bash", tabSize: 2 },
  sh: { id: "shell", editorLang: "bash", tabSize: 2 },
  bash: { id: "shell", editorLang: "bash", tabSize: 2 },
  zsh: { id: "shell", editorLang: "bash", tabSize: 2 },
  nft: { id: "shell", editorLang: "bash", tabSize: 4 },
  properties: { id: "properties", editorLang: "properties", tabSize: 2 },
  ini: { id: "properties", editorLang: "properties", tabSize: 2 },
  conf: { id: "properties", editorLang: "properties", tabSize: 2 },
  cfg: { id: "properties", editorLang: "properties", tabSize: 2 },
  env: { id: "properties", editorLang: "properties", tabSize: 2 },
  service: { id: "properties", editorLang: "properties", tabSize: 2 },
  timer: { id: "properties", editorLang: "properties", tabSize: 2 },
  socket: { id: "properties", editorLang: "properties", tabSize: 2 },
  slice: { id: "properties", editorLang: "properties", tabSize: 2 },
  kdl: { id: "kdl", editorLang: "yaml", tabSize: 4 },
  tf: { id: "hcl", editorLang: "yaml", tabSize: 2 },
  tfvars: { id: "hcl", editorLang: "yaml", tabSize: 2 },
  hcl: { id: "hcl", editorLang: "yaml", tabSize: 2 },
  sql: { id: "sql", editorLang: "sql", tabSize: 2 },
  css: { id: "css", editorLang: "css", tabSize: 2 },
  scss: { id: "css", editorLang: "css", tabSize: 2 },
  rs: { id: "rust", editorLang: "rs", tabSize: 4 },
  go: { id: "go", editorLang: "go", tabSize: 4 },
  py: { id: "python", editorLang: "py", tabSize: 4 },
};

export function langInfoForPath(filePath) {
  const name = String(filePath ?? "").split(/[\\/]/).pop() ?? "";
  const lower = name.toLowerCase();
  if (lower === "dockerfile" || lower.startsWith("dockerfile.") || lower === "containerfile") {
    return { id: "dockerfile", editorLang: "bash", tabSize: 2 };
  }
  if (lower === "makefile" || lower === "gnumakefile" || lower === "justfile") {
    return { id: "shell", editorLang: "makefile", tabSize: 4 };
  }
  if (lower === ".env" || lower.startsWith(".env.") || lower === ".editorconfig") {
    return { id: "properties", editorLang: "properties", tabSize: 2 };
  }
  if (lower === ".gitignore" || lower === ".dockerignore" || lower === ".zshrc" || lower === ".bashrc") {
    return { id: "shell", editorLang: "bash", tabSize: 2 };
  }
  const dot = lower.lastIndexOf(".");
  if (dot > 0 && dot < lower.length - 1) {
    const ext = lower.slice(dot + 1);
    if (LANG_EXT[ext]) return LANG_EXT[ext];
  }
  return { id: "code", editorLang: "txt", tabSize: 2 };
}

export function editorSyntaxColors(t) {
  return {
    keyword: t.ansi5,
    string: t.ansi2,
    "string.escape": "#f5c2e7",
    comment: t.dim,
    function: t.ansi4,
    type: t.ansi3,
    number: "#fab387",
    constant: t.ansi6,
    boolean: "#fab387",
    variable: t.foreground,
    operator: "#89dceb",
    punctuation: t.muted,
    heading: t.ansi5,
    strong: "#f5c2e7",
    emphasis: t.ansi3,
    code: t.ansi2,
    quote: t.muted,
    list: t.ansi4,
    link: t.ansi6,
  };
}

const KEYWORDS = {
  kotlin: new Set(["fun", "val", "var", "class", "interface", "object", "data", "sealed", "enum", "annotation", "companion", "override", "open", "abstract", "private", "public", "protected", "internal", "final", "inline", "noinline", "crossinline", "reified", "suspend", "tailrec", "operator", "infix", "lateinit", "const", "by", "where", "return", "if", "else", "when", "for", "while", "do", "break", "continue", "import", "package", "try", "catch", "finally", "throw", "as", "is", "in", "out", "this", "super", "true", "false", "null", "it", "init", "constructor", "get", "set", "typealias", "expect", "actual"]),
  java: new Set(["public", "private", "protected", "static", "final", "abstract", "synchronized", "volatile", "transient", "native", "class", "interface", "enum", "record", "sealed", "permits", "extends", "implements", "void", "boolean", "byte", "short", "int", "long", "float", "double", "char", "var", "return", "if", "else", "switch", "case", "default", "for", "while", "do", "break", "continue", "import", "package", "try", "catch", "finally", "throw", "throws", "new", "super", "this", "instanceof", "true", "false", "null"]),
  groovy: new Set(["def", "class", "interface", "enum", "trait", "import", "package", "return", "if", "else", "for", "while", "switch", "case", "try", "catch", "finally", "throw", "new", "true", "false", "null", "plugins", "dependencies", "repositories", "tasks", "implementation", "api", "compileOnly", "runtimeOnly", "testImplementation", "apply"]),
  ts: new Set(["const", "let", "var", "function", "class", "interface", "type", "enum", "namespace", "export", "import", "from", "default", "as", "async", "await", "return", "if", "else", "switch", "case", "for", "while", "do", "of", "in", "break", "continue", "try", "catch", "finally", "throw", "new", "this", "super", "extends", "implements", "readonly", "keyof", "typeof", "infer", "private", "public", "protected", "abstract", "static", "override", "true", "false", "null", "undefined", "void", "never", "unknown", "any"]),
  shell: new Set(["if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "until", "case", "esac", "function", "return", "local", "export", "readonly", "unset", "set", "shift", "exit", "exec", "source", "echo", "printf", "true", "false"]),
  dockerfile: new Set(["FROM", "AS", "RUN", "CMD", "LABEL", "EXPOSE", "ENV", "ADD", "COPY", "ENTRYPOINT", "VOLUME", "USER", "WORKDIR", "ARG", "ONBUILD", "STOPSIGNAL", "HEALTHCHECK", "SHELL"]),
  hcl: new Set(["resource", "data", "variable", "output", "locals", "module", "provider", "terraform", "backend", "for_each", "count", "depends_on", "lifecycle", "dynamic", "content", "true", "false", "null"]),
  sql: new Set(["SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "FULL", "ON", "AS", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "ALTER", "DROP", "TABLE", "INDEX", "VIEW", "PRIMARY", "KEY", "FOREIGN", "REFERENCES", "NOT", "NULL", "AND", "OR", "IN", "IS", "ORDER", "BY", "GROUP", "HAVING", "LIMIT", "OFFSET", "DISTINCT", "UNION", "ALL", "CASE", "WHEN", "THEN", "ELSE", "END", "TRUE", "FALSE"]),
  rust: new Set(["fn", "let", "mut", "const", "static", "pub", "use", "mod", "crate", "struct", "enum", "trait", "impl", "for", "where", "type", "async", "await", "match", "if", "else", "loop", "while", "break", "continue", "return", "ref", "move", "self", "Self", "super", "true", "false", "unsafe"]),
  go: new Set(["func", "var", "const", "type", "struct", "interface", "map", "chan", "package", "import", "return", "if", "else", "for", "range", "switch", "case", "default", "break", "continue", "go", "defer", "select", "true", "false", "nil"]),
  python: new Set(["def", "class", "import", "from", "as", "return", "yield", "if", "elif", "else", "for", "while", "in", "not", "and", "or", "is", "try", "except", "finally", "raise", "with", "pass", "break", "continue", "lambda", "async", "await", "True", "False", "None"]),
};

const PEACH = "#fab387";

function tokenizeYaml(text, t) {
  if (/^\s*#/.test(text)) return [{ text, color: t.dim }];
  if (/^\s*(---|\.\.\.)\s*$/.test(text)) return [{ text, color: t.accent }];
  const m = /^(\s*(?:-\s+)?)([A-Za-z0-9_.\-/"]+)(\s*:\s*)(.*)$/.exec(text);
  if (!m) {
    return tokenizeGeneral(text, t, new Set(["true", "false", "null", "yes", "no"]), true);
  }
  const out = [];
  if (m[1]) out.push({ text: m[1], color: t.muted });
  out.push({ text: m[2], color: t.ansi4 });
  out.push({ text: m[3], color: t.muted });
  if (m[4]) out.push(...tokenizeGeneral(m[4], t, new Set(["true", "false", "null", "yes", "no"]), true));
  return out;
}

function tokenizeTomlOrProps(text, t) {
  if (/^\s*[#;]/.test(text)) return [{ text, color: t.dim }];
  if (/^\s*\[+[^\]]+\]+\s*$/.test(text)) return [{ text, color: t.accent }];
  const m = /^(\s*)([A-Za-z0-9_.\-/]+)(\s*=\s*)(.*)$/.exec(text);
  if (!m) return tokenizeGeneral(text, t, new Set(["true", "false"]), true);
  const out = [];
  if (m[1]) out.push({ text: m[1], color: t.foreground });
  out.push({ text: m[2], color: t.ansi4 });
  out.push({ text: m[3], color: t.muted });
  if (m[4]) out.push(...tokenizeGeneral(m[4], t, new Set(["true", "false"]), true));
  return out;
}

function tokenizeJson(text, t) {
  const out = [];
  const re = /(\/\/.*$|"[^"\\]*(?:\\.[^"\\]*)*"(?=\s*:)|"[^"\\]*(?:\\.[^"\\]*)*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), color: t.muted });
    const tok = m[0];
    let color = t.foreground;
    if (tok.startsWith("//")) color = t.dim;
    else if (tok[0] === '"') {
      const nextSlice = text.slice(re.lastIndex);
      color = /^\s*:/.test(nextSlice) ? t.ansi4 : t.ansi2;
    } else if (/^(true|false|null)$/.test(tok)) color = PEACH;
    else color = PEACH;
    out.push({ text: tok, color });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), color: t.muted });
  return out.length ? out : [{ text: " ", color: t.foreground }];
}

function tokenizeXml(text, t) {
  if (/^\s*<!--/.test(text)) return [{ text, color: t.dim }];
  const out = [];
  const re = /(<!--.*?-->|<\/?[A-Za-z_][\w:.-]*|\/?>|\b[A-Za-z_][\w:.-]*(?==)|"[^"]*"|'[^']*')/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), color: t.foreground });
    const tok = m[0];
    let color = t.foreground;
    if (tok.startsWith("<!--")) color = t.dim;
    else if (tok.startsWith("<") || tok === ">" || tok === "/>") color = t.accent;
    else if (tok[0] === '"' || tok[0] === "'") color = t.ansi2;
    else color = t.ansi3;
    out.push({ text: tok, color });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), color: t.foreground });
  return out.length ? out : [{ text: " ", color: t.foreground }];
}

function tokenizeMarkdown(text, t) {
  if (/^\s*#{1,6}\s/.test(text)) return [{ text, color: t.accent }];
  if (/^\s*>\s?/.test(text)) return [{ text, color: t.muted }];
  if (/^\s*```/.test(text)) return [{ text, color: t.dim }];
  const out = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), color: t.foreground });
    const tok = m[0];
    let color = t.foreground;
    if (tok.startsWith("`")) color = t.ansi2;
    else if (tok.startsWith("**")) color = "#f5c2e7";
    else if (tok.startsWith("[")) color = t.ansi6;
    out.push({ text: tok, color });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), color: t.foreground });
  return out.length ? out : [{ text: " ", color: t.foreground }];
}

function tokenizeGeneral(text, t, kwSet, hashComments = false, sqlMode = false) {
  const out = [];
  const re = sqlMode
    ? /(--.*$|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g
    : hashComments
      ? /(#.*$|\/\/.*$|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|`[^`\\]*(?:\\.[^`\\]*)*`|\$\{[^}]+\}|\$[A-Za-z_]\w*|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w-]*\b)/g
      : /(\/\/.*$|\/\*.*?\*\/|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|`[^`\\]*(?:\\.[^`\\]*)*`|@[A-Za-z_]\w*|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;

  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), color: t.foreground });
    const tok = m[0];
    let color = t.foreground;
    if (tok.startsWith("//") || tok.startsWith("/*") || (hashComments && tok.startsWith("#")) || (sqlMode && tok.startsWith("--"))) {
      color = t.dim;
    } else if (tok[0] === '"' || tok[0] === "'" || tok[0] === "`") {
      color = t.ansi2;
    } else if (tok[0] === "@") {
      color = t.ansi3;
    } else if (tok[0] === "$") {
      color = t.ansi6;
    } else if (/^\d/.test(tok)) {
      color = PEACH;
    } else if (kwSet && (kwSet.has(tok) || (sqlMode && kwSet.has(tok.toUpperCase())))) {
      color = t.accent;
    } else if (!hashComments && !sqlMode && /^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      color = t.ansi3;
    }
    out.push({ text: tok, color });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), color: t.foreground });
  return out.length ? out : [{ text: " ", color: t.foreground }];
}

export function tokenizeCode(text, filePathOrLang, t) {
  if (!text || text.length > 320) return [{ text: text || " ", color: t.foreground }];
  const langId = typeof filePathOrLang === "string" && filePathOrLang.includes(".")
    ? langInfoForPath(filePathOrLang).id
    : (LANG_EXT[filePathOrLang]?.id ?? langInfoForPath(filePathOrLang).id);

  if (langId === "yaml") return tokenizeYaml(text, t);
  if (langId === "toml" || langId === "properties") return tokenizeTomlOrProps(text, t);
  if (langId === "json") return tokenizeJson(text, t);
  if (langId === "xml") return tokenizeXml(text, t);
  if (langId === "markdown") return tokenizeMarkdown(text, t);
  if (langId === "sql") return tokenizeGeneral(text, t, KEYWORDS.sql, false, true);
  if (langId === "dockerfile") return tokenizeGeneral(text, t, KEYWORDS.dockerfile, true, false);
  if (langId === "shell") return tokenizeGeneral(text, t, KEYWORDS.shell, true, false);
  if (langId === "hcl" || langId === "kdl") return tokenizeGeneral(text, t, KEYWORDS.hcl, true, false);
  if (langId === "python") return tokenizeGeneral(text, t, KEYWORDS.python, true, false);

  const kw = KEYWORDS[langId] ?? KEYWORDS.kotlin;
  return tokenizeGeneral(text, t, kw, false, false);
}
