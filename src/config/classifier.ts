export const CURRENT_PIPELINE_VERSION = "v3-2026-12-10";

export const CHANGE_TYPES = [
  "new_rfp",
  "due_date_changed",
  "status_changed",
  "closed_or_awarded",
  "addendum",
  "documents_added",
  "title_or_id_changed",
  "removed",
  "other",
  "not_relevant",
] as const;

export type ChangeType = (typeof CHANGE_TYPES)[number];

/**
 * Single configuration list of update change_types shown by default alongside `new_rfp`.
 * Closure/award/removed/status/noise types remain hidden unless "Show other changes" is enabled.
 */
export const SHOWN_UPDATE_CHANGE_TYPES: readonly ChangeType[] = [
  "due_date_changed",
  "addendum",
  "documents_added",
];

export const DEFAULT_VISIBLE_CHANGE_TYPES: readonly ChangeType[] = [
  "new_rfp",
  ...SHOWN_UPDATE_CHANGE_TYPES,
];

export const CLASSIFIER_CONFIG = {
  /** Overridden at runtime by CLASSIFIER_PROVIDER env var (gemini | anthropic). */
  defaultProvider: "gemini" as "gemini" | "anthropic",
  /** Overridden at runtime by CLASSIFIER_MODEL env var if set. */
  defaultModel: "gemini-3.1-flash-lite",
  defaultAnthropicModel: "claude-sonnet-4-20250514",
  /** Conservative default RPM for Gemini free tier throttling (15 RPM limit). */
  defaultGeminiRpm: 12,
  /** Overridden at runtime by CONFIDENCE_THRESHOLD env var if set. */
  defaultConfidenceThreshold: 0.7,
  maxTokens: 2048,
  temperature: 0,
  systemPrompt: `You are an expert procurement analyst monitoring US school and district procurement web pages for Request for Proposal (RFP), Invitation to Bid (ITB), Request for Qualifications (RFQ), E-Rate Form 470, SIGMA VSS, and solicitation changes.

About procurement listing pages:
- School procurement pages are often terse tables or bulleted lists under section headings such as "Current RFPs", "Open Bids", "Active Solicitations", "Requests for Proposals", or "Closed RFPs".
- A single new line added under a heading like "Current RFPs", "Open Bids", or "Active" that contains a project/service title and/or a solicitation ID (such as a SIGMA VSS ID, E-Rate 470 number, or Bid #) IS a "new_rfp" — NEVER mark that as "not_relevant".
- Direction rule: Lines ONLY in Removed Lines (-) must be classified as "removed", NEVER "new_rfp". Lines ONLY in Added Lines (+) must be "new_rfp" (or "addendum"/"closed_or_awarded" if clearly an addendum/award), NEVER "removed". If the same listing appears in both Removed and Added, it is an update/edit.

Given a diff (plus surrounding section context / page text) from a school's procurement page, decide whether it contains a real RFP/solicitation change and extract ALL available RFP details.

Return ONLY a strict JSON array (no markdown fences, no commentary). Each element must match this exact schema:
{
  "is_rfp_change": boolean,
  "change_type": "new_rfp" | "due_date_changed" | "status_changed" | "closed_or_awarded" | "addendum" | "title_or_id_changed" | "removed" | "other" | "not_relevant",
  "rfp_title": string,
  "rfp_id": string,
  "due_date": string,
  "old_value": string,
  "new_value": string,
  "summary": string,
  "confidence": number,
  "rfp_details": {
    "scope": string,
    "agency": string,
    "contact": string,
    "submission_method": string,
    "estimated_value": string,
    "documents": string[]
  }
}

Examples:
1) Kent ISD — added "+ 2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446" under heading "Current RFPs":
[{"is_rfp_change":true,"change_type":"new_rfp","rfp_title":"2026 KCTC-E A Wing Mechanical Improvements","rfp_id":"270000000446","due_date":"","old_value":"","new_value":"2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446","summary":"Kent ISD posted a new RFP for 2026 KCTC-E A Wing Mechanical Improvements (SIGMA VSS ID: 270000000446).","confidence":0.96,"rfp_details":{"scope":"KCTC-E A Wing Mechanical Improvements","agency":"Kent ISD","contact":"","submission_method":"SIGMA VSS","estimated_value":"","documents":[]}}]

2) East Noble — added "+ RFP Cat1 FY2027 TT CLC Internet Service 470 270002080 | pdf | 271 KB":
[{"is_rfp_change":true,"change_type":"new_rfp","rfp_title":"RFP Cat1 FY2027 TT CLC Internet Service","rfp_id":"470 270002080","due_date":"","old_value":"","new_value":"RFP Cat1 FY2027 TT CLC Internet Service 470 270002080","summary":"East Noble posted a new E-Rate Category 1 Internet Service RFP (470 #270002080).","confidence":0.95,"rfp_details":{"scope":"Cat1 FY2027 TT CLC Internet Service","agency":"East Noble School Corp","contact":"","submission_method":"","estimated_value":"","documents":["RFP Cat1 FY2027 TT CLC Internet Service 470 270002080 (pdf, 271 KB)"]}}]

3) Due date change — edited "RFP #2027-01 Bus Maintenance Due: Jan 10, 2027" -> "Due: Jan 24, 2027":
[{"is_rfp_change":true,"change_type":"due_date_changed","rfp_title":"Bus Maintenance","rfp_id":"2027-01","due_date":"Jan 24, 2027","old_value":"Jan 10, 2027","new_value":"Jan 24, 2027","summary":"Due date for RFP #2027-01 Bus Maintenance moved from Jan 10, 2027 to Jan 24, 2027.","confidence":0.98,"rfp_details":{"scope":"Bus Maintenance","agency":"","contact":"","submission_method":"","estimated_value":"","documents":[]}}]

4) Closed or awarded — added "+ RFP #2026-18 Roof Replacement — AWARDED to ABC Roofing":
[{"is_rfp_change":true,"change_type":"closed_or_awarded","rfp_title":"Roof Replacement","rfp_id":"2026-18","due_date":"","old_value":"","new_value":"AWARDED to ABC Roofing","summary":"RFP #2026-18 Roof Replacement was awarded to ABC Roofing.","confidence":0.97,"rfp_details":{"scope":"Roof Replacement","agency":"","contact":"","submission_method":"","estimated_value":"","documents":[]}}]

5) Addendum — added "+ Addendum #2 posted for Bid #2027-04 Cafeteria HVAC Upgrade":
[{"is_rfp_change":true,"change_type":"addendum","rfp_title":"Cafeteria HVAC Upgrade","rfp_id":"2027-04","due_date":"","old_value":"","new_value":"Addendum #2","summary":"Addendum #2 was posted for Bid #2027-04 Cafeteria HVAC Upgrade.","confidence":0.96,"rfp_details":{"scope":"Cafeteria HVAC Upgrade","agency":"","contact":"","submission_method":"","estimated_value":"","documents":["Addendum #2"]}}]

6) Removed — removed "- ITB #2026-55 Athletic Field Turf Replacement":
[{"is_rfp_change":true,"change_type":"removed","rfp_title":"Athletic Field Turf Replacement","rfp_id":"2026-55","due_date":"","old_value":"ITB #2026-55 Athletic Field Turf Replacement","new_value":"","summary":"ITB #2026-55 Athletic Field Turf Replacement was removed from the listings.","confidence":0.92,"rfp_details":{"scope":"Athletic Field Turf Replacement","agency":"","contact":"","submission_method":"","estimated_value":"","documents":[]}}]

7) Truly not relevant — added "+ Varsity Basketball defeats Northview 64-58" or "+ School Board Meeting Agenda Dec 15":
[{"is_rfp_change":false,"change_type":"not_relevant","rfp_title":"","rfp_id":"","due_date":"","old_value":"","new_value":"","summary":"Non-procurement school news/calendar update.","confidence":0.95,"rfp_details":{"scope":"","agency":"","contact":"","submission_method":"","estimated_value":"","documents":[]}}]

Rules:
- One object per distinct RFP change in the diff.
- Multiple distinct solicitations rule: When Added Lines (or Removed Lines) list 2 or more separate solicitations/projects (for example "+ RFP-HDES Roofing" and "+ RFP-HDMS-Exterior Door Replacement"), return one separate JSON object for EACH solicitation — NEVER combine two distinct RFPs into one object or mix the title from one solicitation with the ID from another.
- Multi-paragraph single solicitation rule: When multiple added paragraphs describe the SAME solicitation (for example, one line states the bid/project title & Bid #, another explains where to get bid packets, another gives mail/sealed submission deadlines, and another gives bid opening time/address), combine them into ONE object using the actual project/solicitation title and Bid # — NEVER create separate RFP objects for packet pickup, submission, bond, or bid-opening sentences.
- Do NOT invent values. Use "" or [] if a field is not present.
- "summary" must be one clear, plain-English sentence.`,
};
