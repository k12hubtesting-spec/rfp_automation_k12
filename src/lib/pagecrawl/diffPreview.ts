import type { DiffPreviewSummary } from "@/components/DiffPreviewBox";
import { parseMarkdownDiffLines } from "@/lib/pagecrawl/parsePayload";

export function extractDiffLinesFromMarkdown(md: string): string {
  if (!md) return "";
  const lines = md
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l !== "# Element");
  const changed = lines.filter((l) => /[~*]/.test(l) || /^[+-]\s/.test(l));
  const picked = changed.length > 0 ? changed : lines;
  return picked.slice(0, 12).join("\n").slice(0, 600);
}

export function buildDiffSummaryFromRaw(
  rawDiff: unknown,
  fallbackOld = "",
  fallbackNew = ""
): {
  diffSummary?: DiffPreviewSummary;
  diffLines: string;
} {
  const d = (rawDiff ?? {}) as {
    added_lines?: unknown;
    removed_lines?: unknown;
    edited_lines?: unknown;
    markdown_difference?: unknown;
    human_difference?: unknown;
  };
  const addedLines = Array.isArray(d.added_lines)
    ? d.added_lines.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 12)
    : [];
  const editedLines = Array.isArray(d.edited_lines)
    ? d.edited_lines
        .filter(
          (e): e is { old: string; new: string } =>
            Boolean(e && typeof e === "object" && "old" in e && "new" in e)
        )
        .map((e) => ({ old: String(e.old ?? ""), new: String(e.new ?? "") }))
        .filter((e) => e.old.trim() || e.new.trim())
        .slice(0, 12)
    : [];
  const removedLines = Array.isArray(d.removed_lines)
    ? d.removed_lines.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 12)
    : [];

  if (addedLines.length === 0 && editedLines.length === 0 && removedLines.length === 0) {
    const md =
      typeof d.markdown_difference === "string"
        ? d.markdown_difference
        : typeof d.human_difference === "string"
          ? d.human_difference
          : "";
    if (md.trim()) {
      return buildDiffSummaryFromMarkdown(md);
    }
    if (fallbackOld || fallbackNew) {
      if (fallbackOld && fallbackNew && fallbackOld !== fallbackNew) {
        editedLines.push({ old: fallbackOld.trim(), new: fallbackNew.trim() });
      } else if (fallbackNew) {
        addedLines.push(fallbackNew.trim());
      } else if (fallbackOld) {
        removedLines.push(fallbackOld.trim());
      }
    }
  }

  const lines = [
    ...addedLines.map((l) => `+ ${l}`),
    ...editedLines.map((e) => `~ ${e.old} -> ${e.new}`),
    ...removedLines.map((l) => `- ${l}`),
  ];
  const hasAny = addedLines.length > 0 || editedLines.length > 0 || removedLines.length > 0;
  return {
    diffSummary: hasAny ? { addedLines, editedLines, removedLines } : undefined,
    diffLines: (lines.join("\n") || `${fallbackOld} ${fallbackNew}`.trim()).slice(0, 600),
  };
}

export function buildDiffSummaryFromMarkdown(md: string): {
  diffSummary?: DiffPreviewSummary;
  diffLines: string;
} {
  if (!md || !md.trim()) return { diffLines: "" };
  const parsed = parseMarkdownDiffLines(md);
  const addedLines = parsed.added_lines.slice(0, 12);
  const editedLines = parsed.edited_lines.slice(0, 12);
  const removedLines = parsed.removed_lines.slice(0, 12);
  const hasAny = addedLines.length > 0 || editedLines.length > 0 || removedLines.length > 0;
  if (hasAny) {
    const lines = [
      ...addedLines.map((l) => `+ ${l}`),
      ...editedLines.map((e) => `~ ${e.old} -> ${e.new}`),
      ...removedLines.map((l) => `- ${l}`),
    ];
    return {
      diffSummary: { addedLines, editedLines, removedLines },
      diffLines: lines.join("\n").slice(0, 600),
    };
  }
  return { diffLines: extractDiffLinesFromMarkdown(md) };
}
