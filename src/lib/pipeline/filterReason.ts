import { isDueDatePastIst } from "@/lib/dateUtils";

export interface FilterReasonInput {
  explicitReason?: string | null;
  changeType?: string | null;
  hiddenByAdmin?: boolean | null;
  userTrainedNotRelevant?: boolean | null;
  dueDate?: string | null;
  needsReview?: boolean | null;
}

const CHANGE_TYPE_FILTER_REASONS: Record<string, string> = {
  filtered_noise: "Filtered as template noise, boilerplate, or navigation change.",
  not_relevant: "Classified as not relevant (non-RFP or outside tracked procurement scope).",
  other: "Classified as 'Other' — minor page change rather than a solicitation.",
  closed_or_awarded: "Solicitation was closed, cancelled, or awarded.",
  removed: "Solicitation listing was removed from the monitored page.",
  status_changed: "Existing solicitation status changed (not a new RFP).",
  title_or_id_changed: "Existing solicitation title or ID was updated.",
  due_date_changed: "Existing solicitation due date was modified.",
  docs_added: "Documents were added or updated on an existing solicitation.",
};

/** Derive a concise human-readable reason why an item appeared in Filtered / Hidden views. */
export function deriveFilterReason(input: FilterReasonInput): string | undefined {
  const explicit = input.explicitReason?.trim();
  if (explicit) return explicit;

  const reasons: string[] = [];

  if (input.userTrainedNotRelevant) {
    reasons.push("Marked as Not New RFP / not relevant by reviewer training.");
  }

  if (input.dueDate && isDueDatePastIst(input.dueDate)) {
    reasons.push(`Due date (${input.dueDate}) is in the past.`);
  }

  if (input.changeType && CHANGE_TYPE_FILTER_REASONS[input.changeType]) {
    reasons.push(CHANGE_TYPE_FILTER_REASONS[input.changeType]);
  }

  if (reasons.length === 0 && input.hiddenByAdmin) {
    reasons.push("Hidden from the active RFP Changes feed.");
  }

  if (reasons.length === 0 && input.needsReview) {
    reasons.push("Flagged for manual classification review.");
  }

  return reasons.length > 0 ? reasons.join(" ") : undefined;
}

/** Describe which queue/tab a matched rfp_changes record currently appears in. */
export function describeMatchedChangeLocation(
  row: {
    changeType?: string | null;
    needsReview?: boolean | null;
    dueDateParsed?: string | null;
  },
  todayIst: string,
  visibleTypes: readonly string[]
): string {
  const isPastDue = Boolean(row.dueDateParsed && row.dueDateParsed < todayIst);
  if (isPastDue) return "Filtered-Out Records (Past Due)";
  if (row.needsReview) return "Manual Review";
  const ct = row.changeType || "";
  if (visibleTypes.includes(ct)) return "New RFPs";
  if (ct === "not_relevant") return "Filtered-Out Records (Not Relevant)";
  if (ct === "filtered_noise") return "Filtered-Out Records (Filtered Noise)";
  return ct ? `Filtered-Out Records (${ct})` : "Filtered-Out Records";
}
