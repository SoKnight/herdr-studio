// Compact IDEA-style module & package tree builder for studio-review.
// Groups files into modules, source roots (src/main/kotlin, etc.), compact dot-joined
// JVM packages (me.soknight.app.ui), and slash-compacted directories for non-JVM files.

const JVM_SOURCE_ROOTS = [
  "src/main/kotlin",
  "src/main/java",
  "src/main/groovy",
  "src/main/scala",
  "src/test/kotlin",
  "src/test/java",
  "src/test/groovy",
  "src/test/scala",
  "src/commonMain/kotlin",
  "src/commonTest/kotlin",
  "src/jvmMain/kotlin",
  "src/jvmTest/kotlin",
  "src/jsMain/kotlin",
  "src/nativeMain/kotlin",
  "src/androidMain/kotlin",
  "src/iosMain/kotlin",
];

const RESOURCE_ROOTS = [
  "src/main/resources",
  "src/test/resources",
  "src/commonMain/resources",
  "src/jvmMain/resources",
];

function splitJvmPath(relPath) {
  const clean = String(relPath ?? "").replace(/^\/+/, "");
  const slash = clean.lastIndexOf("/");
  if (slash === -1) return { segments: [], fileName: clean };
  const dirPart = clean.slice(0, slash);
  const fileName = clean.slice(slash + 1);

  for (const sr of JVM_SOURCE_ROOTS) {
    const marker = `/${sr}/`;
    const idx = dirPart.indexOf(marker);
    if (idx !== -1) {
      const modPath = dirPart.slice(0, idx);
      const pkgPart = dirPart.slice(idx + marker.length);
      const segments = [
        { name: modPath, kind: "module" },
        { name: sr, kind: "source" },
        ...pkgPart.split("/").filter(Boolean).map(p => ({ name: p, kind: "package" })),
      ];
      return { segments, fileName };
    }
    if (dirPart === sr) {
      return { segments: [{ name: sr, kind: "source" }], fileName };
    }
    if (dirPart.startsWith(`${sr}/`)) {
      const pkgPart = dirPart.slice(sr.length + 1);
      return {
        segments: [
          { name: sr, kind: "source" },
          ...pkgPart.split("/").filter(Boolean).map(p => ({ name: p, kind: "package" })),
        ],
        fileName,
      };
    }
    if (dirPart.endsWith(`/${sr}`)) {
      const modPath = dirPart.slice(0, dirPart.length - sr.length - 1);
      return {
        segments: [
          { name: modPath, kind: "module" },
          { name: sr, kind: "source" },
        ],
        fileName,
      };
    }
  }

  for (const rr of RESOURCE_ROOTS) {
    const marker = `/${rr}/`;
    const idx = dirPart.indexOf(marker);
    if (idx !== -1) {
      const modPath = dirPart.slice(0, idx);
      const rest = dirPart.slice(idx + marker.length);
      return {
        segments: [
          { name: modPath, kind: "module" },
          { name: rr, kind: "source" },
          ...rest.split("/").filter(Boolean).map(p => ({ name: p, kind: "dir" })),
        ],
        fileName,
      };
    }
    if (dirPart === rr || dirPart.startsWith(`${rr}/`)) {
      const rest = dirPart === rr ? "" : dirPart.slice(rr.length + 1);
      return {
        segments: [
          { name: rr, kind: "source" },
          ...rest.split("/").filter(Boolean).map(p => ({ name: p, kind: "dir" })),
        ],
        fileName,
      };
    }
    if (dirPart.endsWith(`/${rr}`)) {
      const modPath = dirPart.slice(0, dirPart.length - rr.length - 1);
      return {
        segments: [
          { name: modPath, kind: "module" },
          { name: rr, kind: "source" },
        ],
        fileName,
      };
    }
  }

  return {
    segments: dirPart.split("/").filter(Boolean).map(p => ({ name: p, kind: "dir" })),
    fileName,
  };
}

function makeDirNode(id, label, kind) {
  return {
    id,
    label,
    kind,
    childrenMap: new Map(),
    filesHere: [],
    children: [],
    files: [],
    add: 0,
    del: 0,
  };
}

function compactNode(node) {
  // First compact children recursively
  const dirChildren = [];
  for (const child of node.childrenMap.values()) {
    dirChildren.push(compactNode(child));
  }

  dirChildren.sort((a, b) => a.label.localeCompare(b.label));
  const fileChildren = node.filesHere
    .slice()
    .sort((a, b) => a.fileName.localeCompare(b.fileName))
    .map(entry => ({
      id: `${node.id}/${entry.fileName}`,
      label: entry.fileName,
      kind: "file",
      file: entry.file,
      files: [entry.file],
      add: entry.file.add || 0,
      del: entry.file.del || 0,
      children: [],
    }));

  // Compact single-child chains (IDEA Compact Middle Packages)
  if (fileChildren.length === 0 && dirChildren.length === 1 && node.kind !== "root") {
    const only = dirChildren[0];
    // Merge package + package with ".", dir + dir with "/", module + source or source + package with " · "
    if (node.kind === "package" && only.kind === "package") {
      return {
        ...only,
        id: `${node.id}.${only.label}`,
        label: `${node.label}.${only.label}`,
        kind: "package",
      };
    }
    if (node.kind === "dir" && only.kind === "dir") {
      return {
        ...only,
        id: `${node.id}/${only.label}`,
        label: `${node.label}/${only.label}`,
        kind: "dir",
      };
    }
    if (node.kind === "source" && (only.kind === "package" || only.kind === "dir")) {
      return {
        ...only,
        id: `${node.id}/${only.label}`,
        label: `${node.label} · ${only.label}`,
        kind: only.kind,
      };
    }
    if (node.kind === "module" && only.kind === "source") {
      return {
        ...only,
        id: `${node.id}/${only.label}`,
        label: `${node.label} / ${only.label}`,
        kind: "module",
      };
    }
  }

  const children = [...dirChildren, ...fileChildren];
  const files = [];
  let add = 0;
  let del = 0;
  for (const ch of children) {
    for (const f of ch.files) files.push(f);
    add += ch.add;
    del += ch.del;
  }

  return {
    id: node.id,
    label: node.label,
    kind: node.kind,
    children,
    files,
    add,
    del,
  };
}

export function buildReviewTree(groupId, items) {
  const root = makeDirNode(`${groupId}:`, "", "root");

  for (const file of items ?? []) {
    const { segments, fileName } = splitJvmPath(file.path);
    let cur = root;
    for (const seg of segments) {
      const segKey = `${seg.kind}:${seg.name}`;
      let next = cur.childrenMap.get(segKey);
      if (!next) {
        const nextId = cur.id === `${groupId}:` ? `${groupId}:${seg.name}` : `${cur.id}/${seg.name}`;
        next = makeDirNode(nextId, seg.name, seg.kind);
        cur.childrenMap.set(segKey, next);
      }
      cur = next;
    }
    cur.filesHere.push({ fileName, file });
  }

  return compactNode(root).children;
}

export function flattenReviewTree(nodes, collapsedSet, depth = 0, out = []) {
  for (const node of nodes ?? []) {
    const collapsed = node.kind !== "file" && collapsedSet?.has(node.id);
    out.push({ node, depth, collapsed });
    if (node.kind !== "file" && !collapsed && node.children?.length) {
      flattenReviewTree(node.children, collapsedSet, depth + 1, out);
    }
  }
  return out;
}
