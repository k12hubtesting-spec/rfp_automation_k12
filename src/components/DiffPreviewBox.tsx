"use client";

export interface DiffPreviewSummary {
  addedLines: string[];
  editedLines: Array<{ old: string; new: string }>;
  removedLines: string[];
}

function parseFallbackText(text: string): DiffPreviewSummary | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("(")) return null;

  const addedLines: string[] = [];
  const editedLines: Array<{ old: string; new: string }> = [];
  const removedLines: string[] = [];

  for (const raw of trimmed.split(/\r?\n|\s+\|\s+/)) {
    const line = raw.trim();
    if (!line || line === "# Element") continue;
    if (line.startsWith("+ ")) {
      addedLines.push(line.slice(2).trim());
    } else if (line.startsWith("~ ")) {
      const rest = line.slice(2).trim();
      const arrowIdx = rest.indexOf(" -> ");
      if (arrowIdx >= 0) {
        editedLines.push({
          old: rest.slice(0, arrowIdx).trim(),
          new: rest.slice(arrowIdx + 4).trim(),
        });
      } else {
        addedLines.push(rest);
      }
    } else if (line.startsWith("- ")) {
      removedLines.push(line.slice(2).trim());
    }
  }

  if (addedLines.length === 0 && editedLines.length === 0 && removedLines.length === 0) {
    return null;
  }
  return { addedLines, editedLines, removedLines };
}

export function DiffPreviewBox({
  summary,
  fallbackText = "",
  compact = false,
}: {
  summary?: DiffPreviewSummary | null;
  fallbackText?: string;
  compact?: boolean;
}) {
  const hasStructured =
    summary &&
    (summary.addedLines.length > 0 ||
      summary.editedLines.length > 0 ||
      summary.removedLines.length > 0);

  const effective = hasStructured ? summary : parseFallbackText(fallbackText);

  if (!effective) {
    return (
      <pre className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/90 text-[11px] font-mono text-slate-600 whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
        {fallbackText || "(no diff text stored)"}
      </pre>
    );
  }

  const maxPerBucket = compact ? 6 : 12;
  const added = effective.addedLines.slice(0, maxPerBucket);
  const edited = effective.editedLines.slice(0, maxPerBucket);
  const removed = effective.removedLines.slice(0, maxPerBucket);

  return (
    <div className="space-y-1.5 text-[11px] font-mono">
      <div className="flex items-center justify-between text-[10px] font-sans text-slate-500">
        <span className="font-semibold uppercase tracking-wide text-slate-600">
          What Changed
        </span>
        <span>
          {effective.addedLines.length} added · {effective.editedLines.length} edited ·{" "}
          {effective.removedLines.length} removed
        </span>
      </div>

      {added.length > 0 && (
        <div className="p-2 rounded-lg bg-emerald-50/80 border border-emerald-200 space-y-0.5 max-h-36 overflow-y-auto">
          {added.map((ln, idx) => (
            <div key={idx} className="text-emerald-900 break-words">
              + {ln}
            </div>
          ))}
        </div>
      )}

      {edited.length > 0 && (
        <div className="p-2 rounded-lg bg-amber-50/80 border border-amber-200 space-y-1 max-h-36 overflow-y-auto">
          {edited.map((ed, idx) => (
            <div key={idx} className="space-y-0.5 break-words">
              {ed.old && <div className="text-red-800 line-through">- {ed.old}</div>}
              {ed.new && <div className="text-emerald-900">+ {ed.new}</div>}
            </div>
          ))}
        </div>
      )}

      {removed.length > 0 && (
        <div className="p-2 rounded-lg bg-red-50/80 border border-red-200 space-y-0.5 max-h-36 overflow-y-auto">
          {removed.map((ln, idx) => (
            <div key={idx} className="text-red-900 break-words">
              - {ln}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
