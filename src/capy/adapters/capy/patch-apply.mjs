// Codex-style apply_patch: *** Begin Patch / *** Add File: / *** Update File: / *** Delete File: /
// *** Move to: / @@ hunks / *** End Patch. Pure parsing and hunk application; the caller confines
// every path to the worktree root and writes the files.

export function parsePatch(patchText) {
  const lines = String(patchText ?? "").split(/\r?\n/u);
  const ops = [];
  let current = null;
  let hunk = null;
  for (const line of lines) {
    if (/^\*\*\* Begin Patch\s*$/u.test(line))
      continue;
    if (/^\*\*\* End Patch\s*$/u.test(line))
      break;
    const add = /^\*\*\* Add File:\s*(.+)$/u.exec(line);
    if (add) {
      current = { kind: "add", path: add[1].trim(), lines: [] };
      ops.push(current);
      hunk = null;
      continue;
    }
    const update = /^\*\*\* Update File:\s*(.+)$/u.exec(line);
    if (update) {
      current = { kind: "update", path: update[1].trim(), moveTo: "", hunks: [] };
      ops.push(current);
      hunk = null;
      continue;
    }
    const del = /^\*\*\* Delete File:\s*(.+)$/u.exec(line);
    if (del) {
      current = { kind: "delete", path: del[1].trim() };
      ops.push(current);
      hunk = null;
      continue;
    }
    const move = /^\*\*\* Move to:\s*(.+)$/u.exec(line);
    if (move && current?.kind === "update") {
      current.moveTo = move[1].trim();
      continue;
    }
    if (!current)
      continue;
    if (current.kind === "add") {
      if (line.startsWith("+"))
        current.lines.push(line.slice(1));
      else if (line === "")
        current.lines.push("");
      continue;
    }
    if (current.kind === "update") {
      if (line.startsWith("***"))
        continue;
      if (line.startsWith("@@")) {
        hunk = { header: line.slice(2).trim(), lines: [] };
        current.hunks.push(hunk);
        continue;
      }
      if (!hunk) {
        hunk = { header: "", lines: [] };
        current.hunks.push(hunk);
      }
      hunk.lines.push(line);
    }
  }
  return ops;
}

export function applyHunks(text, hunks) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = /\r?\n$/u.test(text);
  const lines = text.split(/\r?\n/u);
  if (trailingNewline)
    lines.pop();
  let cursor = 0;
  for (const hunk of hunks) {
    const oldLines = [];
    const newLines = [];
    for (const raw of hunk.lines) {
      if (raw.startsWith(" ")) {
        oldLines.push(raw.slice(1));
        newLines.push(raw.slice(1));
      } else if (raw.startsWith("-")) {
        oldLines.push(raw.slice(1));
      } else if (raw.startsWith("+")) {
        newLines.push(raw.slice(1));
      } else if (raw === "") {
        oldLines.push("");
        newLines.push("");
      } else {
        return null;
      }
    }
    let start = cursor;
    if (hunk.header) {
      const at = lines.findIndex((line, index) => index >= cursor && line.includes(hunk.header));
      if (at >= 0)
        start = at;
    }
    let found = -1;
    if (oldLines.length === 0) {
      found = start;
    } else {
      for (let i = start; i + oldLines.length <= lines.length; i += 1) {
        let match = true;
        for (let j = 0; j < oldLines.length; j += 1) {
          if (lines[i + j] !== oldLines[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          found = i;
          break;
        }
      }
    }
    if (found < 0)
      return null;
    lines.splice(found, oldLines.length, ...newLines);
    cursor = found + newLines.length;
  }
  return lines.join(eol) + (trailingNewline ? eol : "");
}
