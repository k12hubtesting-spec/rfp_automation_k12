import {
  ChangeType,
  DEFAULT_VISIBLE_CHANGE_TYPES,
  SHOWN_UPDATE_CHANGE_TYPES,
} from "@/config/classifier";
import { parseDueDateToIso } from "@/lib/dateUtils";

export function isShownUpdateType(changeType: string): boolean {
  return (SHOWN_UPDATE_CHANGE_TYPES as readonly string[]).includes(changeType);
}

export function isDefaultVisibleType(changeType: string): boolean {
  return (DEFAULT_VISIBLE_CHANGE_TYPES as readonly string[]).includes(changeType);
}

export function getDisplayStatusLabel(changeType: string, needsReview = false): "New RFP" | "Updated RFP" | "Needs review" | ChangeType | string {
  if (needsReview && changeType !== "new_rfp") return "Needs review";
  if (changeType === "new_rfp") return "New RFP";
  if (isShownUpdateType(changeType)) return "Updated RFP";
  return changeType;
}

export const SOURCE_DISPLAY_BADGES: Record<string, { label: string; cls: string }> = {
  pagecrawl: { label: "PageCrawl", cls: "bg-slate-100 text-slate-700" },
  nc_evp: { label: "NC eVP", cls: "bg-emerald-100 text-emerald-800" },
  crw: { label: "CRW", cls: "bg-purple-100 text-purple-800" },
  demandstar: { label: "DemandStar", cls: "bg-amber-100 text-amber-800" },
  bidnet: { label: "BidNet", cls: "bg-blue-100 text-blue-800" },
};

const OTHER_BADGE_COLORS: Record<string, string> = {
  new_rfp: "bg-emerald-100 text-emerald-800",
  duplicate: "bg-orange-100 text-orange-800 border border-orange-200",
  due_date_changed: "bg-sky-100 text-sky-800",
  status_changed: "bg-sky-100 text-sky-800",
  addendum: "bg-amber-100 text-amber-800",
  documents_added: "bg-sky-100 text-sky-800",
  closed_or_awarded: "bg-slate-200 text-slate-800",
  removed: "bg-red-100 text-red-800",
  existing: "bg-slate-100 text-slate-700",
  filtered_noise: "bg-zinc-100 text-zinc-700",
  not_relevant: "bg-slate-100 text-slate-600",
};

export function getPrimaryDisplayBadge(opts: {
  changeType: string;
  needsReview?: boolean;
  showOtherChanges?: boolean;
}): { label: string; cls: string } {
  const { changeType, needsReview = false, showOtherChanges = false } = opts;
  if (changeType === "duplicate") {
    return { label: "Duplicate", cls: OTHER_BADGE_COLORS.duplicate };
  }
  if (!showOtherChanges && needsReview && changeType !== "new_rfp") {
    return { label: "Needs review", cls: "bg-amber-100 text-amber-900" };
  }
  if (!showOtherChanges && isShownUpdateType(changeType)) {
    return { label: "Updated RFP", cls: "bg-sky-100 text-sky-800" };
  }
  if (changeType === "new_rfp") {
    return { label: "New RFP", cls: "bg-emerald-100 text-emerald-800" };
  }
  if (changeType === "existing") {
    return { label: "Existing", cls: "bg-slate-100 text-slate-700" };
  }
  if (changeType === "not_relevant") {
    return { label: "Not Relevant", cls: OTHER_BADGE_COLORS.not_relevant };
  }
  if (changeType === "filtered_noise") {
    return { label: "Filtered Noise", cls: OTHER_BADGE_COLORS.filtered_noise };
  }
  return {
    label: changeType,
    cls: OTHER_BADGE_COLORS[changeType] ?? "bg-slate-100 text-slate-700",
  };
}

export function formatUpdateSummaryLine(change: {
  changeType: string;
  oldValue?: string;
  newValue?: string;
  dueDate?: string;
  summary?: string;
}): string {
  const rawOld = (change.oldValue ?? "").trim();
  const rawNew = (change.newValue || change.dueDate || "").trim();
  const oldVal = rawOld === "—" ? "" : rawOld;
  const newVal = rawNew === "—" ? "" : rawNew;

  if (change.changeType === "due_date_changed") {
    const oldIso = parseDueDateToIso(oldVal);
    const newIso = parseDueDateToIso(newVal);
    if (oldIso && newIso) {
      if (newIso > oldIso) {
        return `Due date extended: ${oldVal} -> ${newVal}`;
      }
      if (newIso < oldIso) {
        return `Due date moved earlier: ${oldVal} -> ${newVal}`;
      }
    }
    if (oldVal && newVal) {
      return `Due date changed: ${oldVal} -> ${newVal}`;
    }
    if (newVal) {
      return `Due date updated to ${newVal}`;
    }
    return "Due date changed";
  }

  if (change.changeType === "addendum") {
    const probe = `${newVal} ${change.summary ?? ""}`;
    const numMatch = probe.match(/\b(?:Addendum|Amendment)\s*(?:No\.?|#)?\s*(\d+[A-Za-z]?)\b/i);
    if (numMatch) {
      const word = /amendment/i.test(numMatch[0]) ? "Amendment" : "Addendum No.";
      return `${word} ${numMatch[1]} posted`;
    }
    return "Addendum posted";
  }

  if (change.changeType === "documents_added") {
    if (newVal && /^(?:Q&A|Addendum|Amendment|Clarification|Documents)\b/i.test(newVal)) {
      return newVal;
    }
    return "Documents added";
  }

  return change.summary || "";
}

export function formatAssignmentSheetStatus(change: {
  changeType: string;
  oldValue?: string;
  newValue?: string;
  dueDate?: string;
}): string {
  if (change.changeType === "new_rfp") return "New";
  const oldVal = (change.oldValue ?? "").trim();
  const newVal = (change.newValue || change.dueDate || "").trim();

  if (change.changeType === "due_date_changed") {
    const oldIso = parseDueDateToIso(oldVal);
    const newIso = parseDueDateToIso(newVal);
    if (oldIso && newIso && newIso > oldIso) {
      return `Updated: due date extended to ${newVal}`;
    }
    return `Updated: due date changed to ${newVal || "new date"}`;
  }
  if (change.changeType === "addendum") return "Updated: addendum";
  if (change.changeType === "documents_added") return "Updated: documents added";
  return "New";
}
