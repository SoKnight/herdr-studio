// Pure Javadoc / KDoc parser (IntelliJ IDEA-style) and diff comment grouping.
// Keeps zero herdr/gpui-kit imports so `node --test` can run directly.

const KDOC_EXTS = /\.(kt|kts)$/i;
const JAVADOC_EXTS = /\.(java|groovy|scala|js|jsx|mjs|cjs|ts|tsx)$/i;

export function detectFlavor(filePath) {
  if (!filePath) return null;
  if (KDOC_EXTS.test(filePath)) return "kdoc";
  if (JAVADOC_EXTS.test(filePath)) return "javadoc";
  return null;
}

function decodeHtmlEntities(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function cleanInlineJavadoc(s) {
  let out = s
    .replace(/\{@code\s+([^}]*)\}/g, (_, body) => `\`${body.trim()}\``)
    .replace(/\{@literal\s+([^}]*)\}/g, (_, body) => body.trim())
    .replace(/\{@value\s+([^}]*)\}/g, (_, body) => `\`${body.trim()}\``)
    .replace(/\{@(?:link|linkplain)\s+([^}\s]+)(?:\s+([^}]*))?\}/g, (_, target, label) => {
      const text = (label ?? "").trim() || target.trim();
      return `[${text}]`;
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, body) => `\`${body.trim()}\``)
    .replace(/<(?:b|strong)\b[^>]*>([\s\S]*?)<\/(?:b|strong)>/gi, (_, body) => `**${body.trim()}**`)
    .replace(/<(?:i|em)\b[^>]*>([\s\S]*?)<\/(?:i|em)>/gi, (_, body) => `*${body.trim()}*`)
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (_, body) => `[${body.trim()}]`)
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(out).replace(/[ \t]+/g, " ").trim();
}

function cleanInlineKdoc(s) {
  return s
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "[$1]")
    .replace(/\[([^\]]+)\]\[([^\]]*)\]/g, "[$1]")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function preprocessJavadocLines(lines) {
  // Normalize safe HTML subset (<p>, <br>, <ul>/<ol>/<li>, <pre>) into block lines
  const joined = lines.join("\n")
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, code) => `\n\`\`\`\n${decodeHtmlEntities(code.trim())}\n\`\`\`\n`)
    .replace(/<(?:p|\/p|br\s*\/?)\b[^>]*>/gi, "\n\n")
    .replace(/<\/?(?:ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<li\b[^>]*>([\s\S]*?)(?:<\/li>|(?=<li\b|<\/[uo]l>|$))/gi, (_, item) => `\n- ${item.replace(/\n+/g, " ").trim()}`);
  return joined.split("\n");
}

function stripDocDecorators(rawLines) {
  const out = [];
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i];
    if (i === 0) line = line.replace(/^\s*\/\*\*/, "");
    if (i === rawLines.length - 1) line = line.replace(/\*\/\s*$/, "");
    line = line.replace(/^\s*\*\s?/, "");
    if ((i === 0 || i === rawLines.length - 1) && !line.trim()) continue;
    out.push(line);
  }
  return out;
}

const TAG_LINE_RE = /^@(param|property|return|returns|throws|exception|deprecated|see|since|author|receiver|constructor)\b(?:\s+(.*))?$/i;

export function parseDocBlock(rawLines, flavor = "javadoc") {
  const stripped = stripDocDecorators(rawLines);
  const normalized = flavor === "javadoc" ? preprocessJavadocLines(stripped) : stripped;

  const bodyLines = [];
  const rawTags = [];
  let inFence = false;

  for (const line of normalized) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) inFence = !inFence;
    if (!inFence) {
      const m = TAG_LINE_RE.exec(trimmed);
      if (m) {
        rawTags.push({ name: m[1].toLowerCase(), lines: [m[2]?.trim() ?? ""] });
        continue;
      }
    }
    if (rawTags.length > 0 && !inFence) {
      rawTags.at(-1).lines.push(trimmed);
    } else {
      bodyLines.push(line);
    }
  }

  const cleanFn = flavor === "javadoc" ? cleanInlineJavadoc : cleanInlineKdoc;
  const blocks = [];
  let para = [];
  let list = [];
  let fence = null;

  const flushPara = () => {
    if (!para.length) return;
    const text = cleanFn(para.join(" "));
    if (text) blocks.push({ type: "paragraph", text });
    para = [];
  };
  const flushList = () => {
    if (!list.length) return;
    blocks.push({ type: "list", items: list });
    list = [];
  };

  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      if (fence) {
        blocks.push({ type: "code", lang: fence.lang, code: fence.lines.join("\n") });
        fence = null;
      } else {
        flushPara();
        flushList();
        fence = { lang: trimmed.slice(3).trim(), lines: [] };
      }
      continue;
    }
    if (fence) {
      fence.lines.push(line);
      continue;
    }
    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }
    const lm = /^(?:[-*]|\d+\.)\s+(.*)$/.exec(trimmed);
    if (lm) {
      flushPara();
      const item = cleanFn(lm[1]);
      if (item) list.push(item);
      continue;
    }
    flushList();
    para.push(trimmed);
  }
  if (fence) blocks.push({ type: "code", lang: fence.lang, code: fence.lines.join("\n") });
  flushPara();
  flushList();

  const tags = {
    params: [],
    properties: [],
    returns: [],
    throws: [],
    deprecated: [],
    see: [],
    other: [],
  };

  for (const t of rawTags) {
    const full = cleanFn(t.lines.filter(Boolean).join(" "));
    if (t.name === "param" || t.name === "property") {
      const m = /^(\S+)(?:\s+(.*))?$/.exec(full);
      const entry = { name: m?.[1] ?? "", desc: m?.[2] ?? "" };
      if (t.name === "property") tags.properties.push(entry);
      else tags.params.push(entry);
    } else if (t.name === "throws" || t.name === "exception") {
      const m = /^(\S+)(?:\s+(.*))?$/.exec(full);
      tags.throws.push({ name: m?.[1] ?? "", desc: m?.[2] ?? "" });
    } else if (t.name === "return" || t.name === "returns") {
      if (full) tags.returns.push(full);
    } else if (t.name === "deprecated") {
      tags.deprecated.push(full || "Deprecated");
    } else if (t.name === "see") {
      if (full) tags.see.push(full);
    } else if (full) {
      tags.other.push({ tag: `@${t.name}`, text: full });
    }
  }

  const firstPara = blocks.find(b => b.type === "paragraph")?.text ?? "";
  return { flavor, summary: firstPara, blocks, tags };
}

const isSingleCommentLine = text => {
  const tr = (text ?? "").trim();
  return tr.startsWith("//");
};

const isBlockCommentStart = text => {
  const tr = (text ?? "").trim();
  return tr.startsWith("/*") && !tr.startsWith("/**");
};

export function buildDisplayItems(filePath, diffRows) {
  const flavor = detectFlavor(filePath);
  const items = [];
  const rows = diffRows ?? [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind === "hunk") {
      items.push({ type: "hunk", id: `hunk-${i}`, row, idx: i });
      continue;
    }

    const trimmed = row.text.trim();

    // 1. Javadoc / KDoc block: /** ... */
    if (flavor && trimmed.startsWith("/**")) {
      let end = -1;
      if (trimmed.includes("*/") && trimmed.indexOf("*/") >= 3) {
        end = i;
      } else {
        for (let j = i + 1; j < rows.length && rows[j].kind !== "hunk"; j++) {
          if (rows[j].text.includes("*/")) {
            end = j;
            break;
          }
        }
      }

      if (end !== -1) {
        const blockRows = rows.slice(i, end + 1);
        const kinds = new Set(blockRows.map(r => r.kind));
        let diffKind = "edited";
        if (kinds.size === 1) {
          if (kinds.has(" ")) diffKind = "context";
          else if (kinds.has("+")) diffKind = "added";
          else if (kinds.has("-")) diffKind = "deleted";
        }
        const side = diffKind === "deleted" ? "old" : "new";
        const contentRows = diffKind === "deleted"
          ? blockRows
          : blockRows.filter(r => r.kind !== "-");
        const parsed = parseDocBlock(contentRows.map(r => r.text), flavor);
        const numbered = blockRows.map(r => (side === "old" ? r.oldLine : r.newLine)).filter(n => n != null);
        const startLine = numbered[0] ?? 1;
        const endLine = numbered.at(-1) ?? startLine;

        items.push({
          type: "doc-block",
          id: `doc-${i}`,
          filePath,
          flavor,
          diffKind,
          defaultRendered: diffKind !== "edited",
          side,
          startLine,
          endLine,
          lineCount: blockRows.length,
          rawRows: blockRows.map((r, offset) => ({ row: r, idx: i + offset })),
          parsed,
        });
        i = end;
        continue;
      }
    }

    // 2. Non-doc block comments /* ... */
    if (isBlockCommentStart(row.text)) {
      let end = trimmed.includes("*/") ? i : -1;
      if (end === -1) {
        for (let j = i + 1; j < rows.length && rows[j].kind !== "hunk"; j++) {
          if (rows[j].text.includes("*/")) {
            end = j;
            break;
          }
        }
      }
      if (end !== -1) {
        const groupRows = rows.slice(i, end + 1);
        items.push({
          type: "comment-group",
          id: `cmt-${i}`,
          lineCount: groupRows.length,
          label: `Comments (${groupRows.length} ${groupRows.length === 1 ? "line" : "lines"})`,
          hasChanges: groupRows.some(r => r.kind !== " "),
          rawRows: groupRows.map((r, offset) => ({ row: r, idx: i + offset })),
        });
        i = end;
        continue;
      }
    }

    // 3. Consecutive // line comments
    if (isSingleCommentLine(row.text)) {
      let end = i;
      while (end + 1 < rows.length && rows[end + 1].kind !== "hunk" && isSingleCommentLine(rows[end + 1].text)) {
        end++;
      }
      const groupRows = rows.slice(i, end + 1);
      items.push({
        type: "comment-group",
        id: `cmt-${i}`,
        lineCount: groupRows.length,
        label: `Comments (${groupRows.length} ${groupRows.length === 1 ? "line" : "lines"})`,
        hasChanges: groupRows.some(r => r.kind !== " "),
        rawRows: groupRows.map((r, offset) => ({ row: r, idx: i + offset })),
      });
      i = end;
      continue;
    }

    // 4. Plain code row
    items.push({ type: "code", id: `code-${i}`, row, idx: i });
  }

  return items;
}
