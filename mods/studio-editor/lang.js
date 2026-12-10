// Language detection, indent defaults, and Catppuccin Mocha Mauve syntax palette
// for studio-editor (syntect-backed EditorState) and studio-review diff highlighting.

const EXT_MAP = {
  // JVM & Kotlin
  kt: { editorLang: "scala", syntaxId: "kotlin", label: "Kotlin", tabSize: 4 },
  kts: { editorLang: "scala", syntaxId: "kotlin", label: "Kotlin Script", tabSize: 4 },
  java: { editorLang: "java", syntaxId: "java", label: "Java", tabSize: 4 },
  groovy: { editorLang: "groovy", syntaxId: "groovy", label: "Groovy", tabSize: 4 },
  gradle: { editorLang: "groovy", syntaxId: "groovy", label: "Gradle", tabSize: 4 },
  scala: { editorLang: "scala", syntaxId: "kotlin", label: "Scala", tabSize: 2 },

  // TypeScript & JavaScript
  ts: { editorLang: "js", syntaxId: "typescript", label: "TypeScript", tabSize: 2 },
  tsx: { editorLang: "js", syntaxId: "typescript", label: "TSX", tabSize: 2 },
  mts: { editorLang: "js", syntaxId: "typescript", label: "TypeScript", tabSize: 2 },
  cts: { editorLang: "js", syntaxId: "typescript", label: "TypeScript", tabSize: 2 },
  js: { editorLang: "js", syntaxId: "javascript", label: "JavaScript", tabSize: 2 },
  jsx: { editorLang: "js", syntaxId: "javascript", label: "JSX", tabSize: 2 },
  mjs: { editorLang: "js", syntaxId: "javascript", label: "JavaScript", tabSize: 2 },
  cjs: { editorLang: "js", syntaxId: "javascript", label: "JavaScript", tabSize: 2 },

  // Markup & Web
  md: { editorLang: "markdown", syntaxId: "markdown", label: "Markdown", tabSize: 2 },
  mdx: { editorLang: "markdown", syntaxId: "markdown", label: "MDX", tabSize: 2 },
  markdown: { editorLang: "markdown", syntaxId: "markdown", label: "Markdown", tabSize: 2 },
  html: { editorLang: "html", syntaxId: "html", label: "HTML", tabSize: 2 },
  htm: { editorLang: "html", syntaxId: "html", label: "HTML", tabSize: 2 },
  svelte: { editorLang: "html", syntaxId: "html", label: "Svelte", tabSize: 2 },
  vue: { editorLang: "html", syntaxId: "html", label: "Vue", tabSize: 2 },
  xml: { editorLang: "xml", syntaxId: "xml", label: "XML", tabSize: 2 },
  fxml: { editorLang: "xml", syntaxId: "xml", label: "FXML", tabSize: 2 },
  svg: { editorLang: "xml", syntaxId: "xml", label: "SVG", tabSize: 2 },
  pom: { editorLang: "xml", syntaxId: "xml", label: "Maven POM", tabSize: 2 },
  iml: { editorLang: "xml", syntaxId: "xml", label: "IDEA Module", tabSize: 2 },
  xhtml: { editorLang: "xml", syntaxId: "xml", label: "XHTML", tabSize: 2 },
  plist: { editorLang: "xml", syntaxId: "xml", label: "Plist", tabSize: 2 },
  css: { editorLang: "css", syntaxId: "css", label: "CSS", tabSize: 2 },
  scss: { editorLang: "css", syntaxId: "css", label: "SCSS", tabSize: 2 },
  less: { editorLang: "css", syntaxId: "css", label: "Less", tabSize: 2 },

  // DevOps, Configs & Data formats
  yml: { editorLang: "yaml", syntaxId: "yaml", label: "YAML", tabSize: 2 },
  yaml: { editorLang: "yaml", syntaxId: "yaml", label: "YAML", tabSize: 2 },
  toml: { editorLang: "yaml", syntaxId: "toml", label: "TOML", tabSize: 2 },
  json: { editorLang: "json", syntaxId: "json", label: "JSON", tabSize: 2 },
  jsonc: { editorLang: "json", syntaxId: "json", label: "JSONC", tabSize: 2 },
  json5: { editorLang: "json", syntaxId: "json", label: "JSON5", tabSize: 2 },
  kdl: { editorLang: "yaml", syntaxId: "kdl", label: "KDL", tabSize: 4 },
  tf: { editorLang: "yaml", syntaxId: "hcl", label: "Terraform", tabSize: 2 },
  tfvars: { editorLang: "yaml", syntaxId: "hcl", label: "Terraform Vars", tabSize: 2 },
  hcl: { editorLang: "yaml", syntaxId: "hcl", label: "HCL", tabSize: 2 },
  nomad: { editorLang: "yaml", syntaxId: "hcl", label: "Nomad HCL", tabSize: 2 },
  dockerfile: { editorLang: "bash", syntaxId: "dockerfile", label: "Dockerfile", tabSize: 2 },
  sh: { editorLang: "bash", syntaxId: "shell", label: "Shell", tabSize: 2 },
  bash: { editorLang: "bash", syntaxId: "shell", label: "Bash", tabSize: 2 },
  zsh: { editorLang: "bash", syntaxId: "shell", label: "Zsh", tabSize: 2 },
  fish: { editorLang: "bash", syntaxId: "shell", label: "Fish", tabSize: 2 },
  mk: { editorLang: "makefile", syntaxId: "makefile", label: "Makefile", tabSize: 4, hardTabs: true },
  properties: { editorLang: "properties", syntaxId: "properties", label: "Properties", tabSize: 2 },
  ini: { editorLang: "properties", syntaxId: "properties", label: "INI", tabSize: 2 },
  cfg: { editorLang: "properties", syntaxId: "properties", label: "Config", tabSize: 2 },
  conf: { editorLang: "properties", syntaxId: "properties", label: "Config", tabSize: 2 },
  env: { editorLang: "properties", syntaxId: "properties", label: "Env", tabSize: 2 },
  service: { editorLang: "properties", syntaxId: "properties", label: "Systemd Unit", tabSize: 2 },
  timer: { editorLang: "properties", syntaxId: "properties", label: "Systemd Timer", tabSize: 2 },
  socket: { editorLang: "properties", syntaxId: "properties", label: "Systemd Socket", tabSize: 2 },
  slice: { editorLang: "properties", syntaxId: "properties", label: "Systemd Slice", tabSize: 2 },
  target: { editorLang: "properties", syntaxId: "properties", label: "Systemd Target", tabSize: 2 },
  nft: { editorLang: "bash", syntaxId: "shell", label: "nftables", tabSize: 4 },
  sql: { editorLang: "sql", syntaxId: "sql", label: "SQL", tabSize: 2 },
  graphql: { editorLang: "yaml", syntaxId: "yaml", label: "GraphQL", tabSize: 2 },
  proto: { editorLang: "java", syntaxId: "java", label: "Protobuf", tabSize: 2 },
  diff: { editorLang: "diff", syntaxId: "plain", label: "Diff", tabSize: 2 },
  patch: { editorLang: "diff", syntaxId: "plain", label: "Patch", tabSize: 2 },

  // Other systems languages
  rs: { editorLang: "rs", syntaxId: "rust", label: "Rust", tabSize: 4 },
  go: { editorLang: "go", syntaxId: "go", label: "Go", tabSize: 4, hardTabs: true },
  py: { editorLang: "py", syntaxId: "python", label: "Python", tabSize: 4 },
  c: { editorLang: "c", syntaxId: "c", label: "C", tabSize: 4 },
  h: { editorLang: "c", syntaxId: "c", label: "C Header", tabSize: 4 },
  cpp: { editorLang: "cpp", syntaxId: "c", label: "C++", tabSize: 4 },
  hpp: { editorLang: "cpp", syntaxId: "c", label: "C++ Header", tabSize: 4 },
  lua: { editorLang: "lua", syntaxId: "lua", label: "Lua", tabSize: 2 },
  rb: { editorLang: "rb", syntaxId: "ruby", label: "Ruby", tabSize: 2 },
};

const BASENAME_MAP = {
  dockerfile: { editorLang: "bash", syntaxId: "dockerfile", label: "Dockerfile", tabSize: 2 },
  containerfile: { editorLang: "bash", syntaxId: "dockerfile", label: "Containerfile", tabSize: 2 },
  makefile: { editorLang: "makefile", syntaxId: "makefile", label: "Makefile", tabSize: 4, hardTabs: true },
  gnumakefile: { editorLang: "makefile", syntaxId: "makefile", label: "Makefile", tabSize: 4, hardTabs: true },
  jenkinsfile: { editorLang: "groovy", syntaxId: "groovy", label: "Jenkinsfile", tabSize: 4 },
  vagrantfile: { editorLang: "rb", syntaxId: "ruby", label: "Vagrantfile", tabSize: 2 },
  caddyfile: { editorLang: "properties", syntaxId: "properties", label: "Caddyfile", tabSize: 2 },
  justfile: { editorLang: "makefile", syntaxId: "makefile", label: "Justfile", tabSize: 4 },
  ".gitignore": { editorLang: "bash", syntaxId: "shell", label: "Gitignore", tabSize: 2 },
  ".dockerignore": { editorLang: "bash", syntaxId: "shell", label: "Dockerignore", tabSize: 2 },
  ".editorconfig": { editorLang: "properties", syntaxId: "properties", label: "EditorConfig", tabSize: 2 },
  ".env": { editorLang: "properties", syntaxId: "properties", label: "Env", tabSize: 2 },
  ".bashrc": { editorLang: "bash", syntaxId: "shell", label: "Bash", tabSize: 2 },
  ".zshrc": { editorLang: "bash", syntaxId: "shell", label: "Zsh", tabSize: 2 },
  ".profile": { editorLang: "bash", syntaxId: "shell", label: "Shell", tabSize: 2 },
};

export function detectLanguage(filePath) {
  const raw = String(filePath ?? "");
  const name = raw.split(/[\\/]/).pop() ?? "";
  const lower = name.toLowerCase();

  if (BASENAME_MAP[lower]) {
    return { hardTabs: false, ...BASENAME_MAP[lower] };
  }
  if (lower.startsWith("dockerfile.") || lower.endsWith(".dockerfile")) {
    return { editorLang: "bash", syntaxId: "dockerfile", label: "Dockerfile", tabSize: 2, hardTabs: false };
  }
  if (lower.startsWith(".env.")) {
    return { editorLang: "properties", syntaxId: "properties", label: "Env", tabSize: 2, hardTabs: false };
  }
  if (lower.endsWith(".gradle.kts")) {
    return { editorLang: "scala", syntaxId: "kotlin", label: "Gradle Kotlin", tabSize: 4, hardTabs: false };
  }
  if (lower.endsWith(".run.xml")) {
    return { editorLang: "xml", syntaxId: "xml", label: "IDEA Run XML", tabSize: 2, hardTabs: false };
  }

  const dot = lower.lastIndexOf(".");
  if (dot > 0 && dot < lower.length - 1) {
    const ext = lower.slice(dot + 1);
    if (EXT_MAP[ext]) {
      return { hardTabs: false, ...EXT_MAP[ext] };
    }
  }

  return { editorLang: "txt", syntaxId: "plain", label: "Plain Text", tabSize: 2, hardTabs: false };
}

// Strip JSONC comments (// and /* */) and trailing commas while preserving strings
export function stripJsonc(raw) {
  const s = String(raw ?? "");
  let out = "";
  let i = 0;
  let inStr = false;
  let esc = false;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  // Remove trailing commas before } or ] outside strings
  let cleaned = "";
  inStr = false;
  esc = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inStr) {
      cleaned += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k++;
      if (out[k] === "}" || out[k] === "]") continue;
    }
    cleaned += ch;
  }
  return cleaned;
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
