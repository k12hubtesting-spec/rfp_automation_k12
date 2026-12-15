export interface EditedLine {
  old: string;
  new: string;
}

export interface NormalizedDiff {
  page_id: string;
  school_name: string;
  page_url: string;
  pagecrawl_link: string;
  detected_at: string;
  added_lines: string[];
  removed_lines: string[];
  edited_lines: EditedLine[];
  labels: string[];
  /** Raw text context if available */
  context?: string;
  /** Raw extracted page text if available */
  full_contents?: string;
  /** Previous check's full contents if available (to verify new listings are genuinely new) */
  previous_contents?: string;
}

export interface ParsedWebhookEvent {
  eventType: "change_detected" | "error";
  checkId: string;
  /** Raw PageCrawl status label (debug metadata only). */
  status: string;
  errorMessage: string;
  aiSummary: string;
  aiPriorityScore: number | null;
  needsApiDiffFetch: boolean;
  isBaselineFromErrorOrEmpty?: boolean;
  baselineReason?: string;
  diff: NormalizedDiff;
}

export interface PageCrawlPage {
  id: string;
  name: string;
  url: string;
  link: string;
  status: string;
  labels: string[];
  last_checked_at?: string;
  last_changed_at?: string;
  latest_check_id?: string;
}

export interface PageCrawlCheck {
  id: string;
  changed_at: string;
  status: string;
  markdown_difference?: string;
  human_difference?: string;
  short_summary?: string;
  ai_summary?: string;
  ai_priority_score?: number;
}
