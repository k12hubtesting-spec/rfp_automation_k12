const EDUCATIONAL_AGENCY_PATTERNS: RegExp[] = [
  /\bschools?\b/i,
  /\bschool\s+district\b/i,
  /\bpublic\s+schools\b/i,
  /\bboard\s+of\s+education\b/i,
  /\bbd\s+of\s+education\b/i,
  /\bdepartment\s+of\s+public\s+instruction\b/i,
  /\b(ncdpi|dpi)\b/i,
  /\b(isd|usd|cusd|ucsd|msd|csd|rsd|esd)\b/i,
  /\bacademy\b/i,
  /\bcharter\b/i,
  /\bcommunity\s+college\b/i,
  /\btechnical\s+institute\b/i,
  /\buniversity\b/i,
  /\bcollege\b/i,
  /\bunc\b/i,
  /\beducation\b/i,
];

const NON_EDU_MUNICIPAL_AGENCY_PATTERNS: RegExp[] = [
  /^(city|town|village|county)\s+of\b/i,
  /\butility\s+authority\b/i,
  /\bwater\s*(&|and)\s*sewer\b/i,
  /\bstate\s+of\s+nc\s*-/i,
  /\bdepartment\s+of\s+(transportation|environmental|health|justice|agriculture|revenue|commerce|corrections|natural)\b/i,
  /\bdot\b/i,
];

const STRONG_EDU_PROGRAM_PATTERNS: RegExp[] = [
  /\be[-\s]?rate\b/i,
  /\bifcb\b/i,
  /\bform\s*470\b/i,
  /\bschool\s+district\b/i,
  /\bboard\s+of\s+education\b/i,
  /\bpublic\s+schools\b/i,
  /\b(nc\s+state\s+university|unc\s+system|community\s+college)\b/i,
];

export function isEducationRelevant(record: {
  agency?: string;
  title?: string;
  description?: string;
}): boolean {
  const agency = (record.agency ?? "").trim();
  const content = `${record.title ?? ""} ${record.description ?? ""}`;

  // 1. Agency name itself is clearly an educational institution / district
  if (agency && EDUCATIONAL_AGENCY_PATTERNS.some((re) => re.test(agency))) {
    return true;
  }

  // 2. If agency is a known municipal/utility/non-edu state office, require strong education program/institution terms
  if (agency && NON_EDU_MUNICIPAL_AGENCY_PATTERNS.some((re) => re.test(agency))) {
    return STRONG_EDU_PROGRAM_PATTERNS.some((re) => re.test(content));
  }

  // 3. Fallback when agency is missing/generic
  return STRONG_EDU_PROGRAM_PATTERNS.some((re) => re.test(content));
}

export type EducationLevel = "k12" | "higher_ed" | "other";

const HIGHER_ED_PATTERNS: RegExp[] = [
  /\bcommunity\s+college\b/i,
  /\btechnical\s+institute\b/i,
  /\buniversity\b/i,
  /\bcollege\b/i,
  /\bunc\b/i,
  /\bnc\s+state\b/i,
];

const K12_PATTERNS: RegExp[] = [
  /\bschools?\b/i,
  /\bschool\s+district\b/i,
  /\bpublic\s+schools\b/i,
  /\bboard\s+of\s+education\b/i,
  /\bbd\s+of\s+education\b/i,
  /\bdepartment\s+of\s+public\s+instruction\b/i,
  /\b(ncdpi|dpi)\b/i,
  /\b(isd|usd|cusd|ucsd|msd|csd|rsd|esd)\b/i,
  /\bacademy\b/i,
  /\bcharter\b/i,
  /\be[-\s]?rate\b/i,
  /\bifcb\b/i,
  /\bform\s*470\b/i,
  /\belementary\b/i,
  /\bmiddle\s+school\b/i,
  /\bhigh\s+school\b/i,
];

export function classifyEducationLevel(record: {
  agency?: string;
  title?: string;
  description?: string;
}): EducationLevel {
  if (!isEducationRelevant(record)) return "other";
  const agency = (record.agency ?? "").trim();
  const hay = `${agency} ${record.title ?? ""} ${record.description ?? ""}`;

  // K-12 agency or explicit K-12/E-Rate signals
  if (K12_PATTERNS.some((re) => re.test(agency))) return "k12";
  if (HIGHER_ED_PATTERNS.some((re) => re.test(agency)) || HIGHER_ED_PATTERNS.some((re) => re.test(hay))) {
    return "higher_ed";
  }
  if (K12_PATTERNS.some((re) => re.test(hay))) return "k12";
  return "other";
}
