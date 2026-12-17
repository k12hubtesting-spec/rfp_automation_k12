export interface NoiseRule {
  id: string;
  description: string;
  /** Regex pattern (case-insensitive) tested against a single changed line. */
  pattern: string;
  flags?: string;
}

/**
 * Editable rule-based noise filter configuration.
 * A diff is dropped as `filtered_noise` if EVERY changed line (added, removed,
 * and edited old/new) matches at least one rule below (or is whitespace/punctuation-only).
 * If at least one line does not match, the diff proceeds to the LLM classifier.
 */
export const NOISE_RULES: NoiseRule[] = [
  {
    id: "planholder_count",
    description: "DemandStar / OpenBids planholder count changes",
    pattern: "^(?:#?\\s*planholders?\\s*[:\\-]?\\s*[\\d,\\s]+$|[\\d,]+\\s+planholders?)$",
    flags: "i",
  },
  {
    id: "relative_due_countdown",
    description: "Relative countdown / time remaining ticks (e.g., due in N days, N days left, closes in)",
    pattern:
      "^(?:(?:b\\s*i\\s*d\\s*s?|bids?)\\s+)?(?:due|closes?|closing|ends?|ending|expires?)\\s+(?:in\\s+[\\d\\s]+(?:days?|hours?|hrs?|minutes?|mins?|weeks?|months?)|to\\s*day|to\\s*morrow)\\b.*$|^[\\d\\s]+(?:days?|hours?|hrs?|minutes?|mins?|weeks?)\\s+(?:left|remaining)\\b.*$",
    flags: "i",
  },
  {
    id: "relative_posted_ago",
    description: "Relative posted/updated timestamps (e.g., N days ago, posted N hours ago)",
    pattern:
      "^(?:posted|published|updated|added|modified|created)?\\s*[\\d\\s]+(?:seconds?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\\s+ago\\b.*$",
    flags: "i",
  },
  {
    id: "broadcast_timestamp",
    description: "Broadcast / posted / last updated timestamps",
    pattern:
      "^(?:broadcast|posted|published|last\\s+updated|updated\\s+on|modified|timestamp|refreshed)\\s*[:\\-]?\\s*(?:\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|[A-Za-z]{3,9}\\s+\\d{1,2},?\\s+\\d{4}|[\\d\\s]+(?:seconds?|minutes?|hours?|days?)\\s+ago|by\\s+\\w+\\s+on\\s+.*).*$",
    flags: "i",
  },
  {
    id: "date_time_only",
    description: "Standalone date or time string",
    pattern:
      "^(\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|[A-Za-z]{3,9}\\s+\\d{1,2},?\\s+\\d{4})(\\s+\\d{1,2}:\\d{2}(:\\d{2})?(\\s*(AM|PM|EST|CST|MST|PST|IST|UTC))?)?$",
    flags: "i",
  },
  {
    id: "visitor_counter",
    description: "Visitor / page view counters",
    pattern:
      "^(?:visitors?|page\\s*views?|views?|hits|total\\s+visits)\\s*[:\\-]?\\s*[\\d,]+$|^[\\d,]+\\s+(?:visitors?|page\\s*views?|views?|hits|visits)$",
    flags: "i",
  },
  {
    id: "copyright_year",
    description: "Copyright footer year updates",
    pattern: "^(©|copyright|\\(c\\))\\s*\\d{4}(\\s*[-–]\\s*\\d{4})?.*$",
    flags: "i",
  },
  {
    id: "rotating_banner",
    description: "Carousel / slider / rotating banner controls",
    pattern: "^(slide\\s+\\d+\\s+of\\s+\\d+|next\\s+slide|previous\\s+slide|carousel.*)$",
    flags: "i",
  },
  {
    id: "news_events_social",
    description: "News, calendar events, and social media feed snippets",
    pattern:
      "^(upcoming\\s+events|school\\s+calendar|latest\\s+news|follow\\s+us|twitter|facebook|instagram|youtube\\s+feed).*$",
    flags: "i",
  },
  {
    id: "translate_language_picker",
    description: "Website translation dropdowns and language name lists",
    pattern:
      "^(?:select\\s+language|choose\\s+language|translate\\s+page|arabic|bulgarian|chinese(?:\\s*\\([^)]+\\))?|croatian|czech|danish|dutch|english|estonian|finnish|french|german|greek|haitian\\s+creole|hebrew|hindi|hungarian|indonesian|italian|japanese|korean|latvian|lithuanian|malay|norwegian|persian|polish|portuguese|romanian|russian|serbian|slovak|slovenian|spanish|swahili|swedish|tagalog|thai|turkish|ukrainian|urdu|vietnamese|cantonese|mandarin|valitse\\s+kieli|suomi|arabia|bulgaria|englanti|espanja|filipino|haitinkreoli)$",
    flags: "i",
  },
  {
    id: "ui_navigation_chrome",
    description: "Generic website chrome, accessibility skip links, and unavailable banners",
    pattern:
      "^(?:skip\\s+to\\s+(?:main\\s+)?content|close|back\\s+to\\s+top|print(?:\\s+page)?|share|menu|search|log\\s*in|sign\\s*in|home|our\\s+district|business\\s+services|this\\s+page\\s+is\\s+currently\\s+unavailable\\.?|page\\s+not\\s+found|404\\s+not\\s+found)$",
    flags: "i",
  },
  {
    id: "file_meta_count_only",
    description: "Standalone folder item counts or raw file size lines without titles",
    pattern: "^(?:\\d[\\d\\s,]*\\s*items?(?:\\(s\\))?|\\d+(?:\\.\\d+)?\\s*(?:kb|mb|gb|bytes?))$",
    flags: "i",
  },
];
