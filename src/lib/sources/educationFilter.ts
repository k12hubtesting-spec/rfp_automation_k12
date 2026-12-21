const EDUCATIONAL_AGENCY_PATTERNS: RegExp[] = [
  /\bschools?\b/i,
  /\bschool\s+district\b/i,
  /\bpublic\s+schools\b/i,
  /\bboard\s+of\s+education\b/i,
  /\bbd\s+of\s+education\b/i,
  /\bdepartment\s+of\s+public\s+instruction\b/i,
  /\boffice\s+of\s+education\b/i,
  /\b(ncdpi|dpi)\b/i,
  /\b(isd|usd|cusd|ucsd|msd|csd|rsd|esd|uhsd|juhsd)\b/i,
  /\bunified\b/i,
  /\bunion\s+high\b/i,
  /\belementary\s+district\b/i,
  /\bacademy\b/i,
  /\bcharter\b/i,
  /\bpublic\s+charter\b/i,
  /\bkipp\b/i,
  /\bpcs\b/i,
  /\bcareer\s+center\b/i,
  /\bvoc(?:ational)?\s+center\b/i,
  /\bboces\b/i,
  /\bk[- ]?12\b/i,
  /\bcommunity\s+college\b/i,
  /\btechnical\s+institute\b/i,
  /\buniversity\b/i,
  /\bcollege\b/i,
  /\bunc\b/i,
  /\beducation\b/i,
];

const EDUCATIONAL_URL_HOST_PATTERNS: RegExp[] = [
  /\.edu(?:\/|$)/i,
  /\.k12\.[a-z]{2}\.us(?:\/|$)/i,
  /schools?\.(?:org|net|com|us|gov)/i,
  /(?:usd|isd|hsd|kcsd|ccsd|ocde|mcoe)\.(?:org|net|us|com)/i,
];

const NON_EDU_MUNICIPAL_AGENCY_PATTERNS: RegExp[] = [
  /^(city|town|village|county)\s+of\b/i,
  /\butility\s+authority\b/i,
  /\bwater\s*(&|and)\s*sewer\b/i,
  /\bstate\s+of\s+nc\s*-/i,
  /\bstate\s+bureau\b/i,
  /\bgotriangle\b/i,
  /\btransit\b/i,
  /\bhousing\s+authority\b/i,
  /\bchildren'?s\s+home\b/i,
  /\bdepartment\s+of\s+(transportation|environmental|health|justice|agriculture|revenue|commerce|corrections|natural|adult\s+correction|public\s+safety|administration|information\s+technology)\b/i,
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

function extractUrlHost(rawUrl?: string): string {
  const s = (rawUrl ?? "").trim();
  if (!s) return "";
  try {
    return new URL(s).hostname.toLowerCase();
  } catch {
    return s.toLowerCase();
  }
}

export function isExplicitNonEducationAgency(record: {
  agency?: string;
  pageUrl?: string;
}): boolean {
  const agency = (record.agency ?? "").trim();
  if (!agency) return false;
  if (EDUCATIONAL_AGENCY_PATTERNS.some((re) => re.test(agency))) return false;
  const host = extractUrlHost(record.pageUrl);
  if (host && EDUCATIONAL_URL_HOST_PATTERNS.some((re) => re.test(host))) return false;
  return NON_EDU_MUNICIPAL_AGENCY_PATTERNS.some((re) => re.test(agency));
}

export function isEducationRelevant(record: {
  agency?: string;
  title?: string;
  description?: string;
  pageUrl?: string;
}): boolean {
  const agency = (record.agency ?? "").trim();
  const content = `${record.title ?? ""} ${record.description ?? ""}`;
  const host = extractUrlHost(record.pageUrl);

  // 1. Agency name itself is clearly an educational institution / district
  if (agency && EDUCATIONAL_AGENCY_PATTERNS.some((re) => re.test(agency))) {
    return true;
  }

  // 2. Host itself is a known educational domain (.edu, .k12.*.us, *schools.*)
  if (host && EDUCATIONAL_URL_HOST_PATTERNS.some((re) => re.test(host))) {
    return true;
  }

  // 3. If agency is a known municipal/utility/non-edu state office, require strong education program/institution terms
  if (agency && NON_EDU_MUNICIPAL_AGENCY_PATTERNS.some((re) => re.test(agency))) {
    return STRONG_EDU_PROGRAM_PATTERNS.some((re) => re.test(content));
  }

  // 4. Fallback when agency is missing/generic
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
  /\.edu(?:\/|$)/i,
];

const K12_PATTERNS: RegExp[] = [
  /\bschools?\b/i,
  /\bschool\s+district\b/i,
  /\bpublic\s+schools\b/i,
  /\bboard\s+of\s+education\b/i,
  /\bbd\s+of\s+education\b/i,
  /\bdepartment\s+of\s+public\s+instruction\b/i,
  /\boffice\s+of\s+education\b/i,
  /\b(ncdpi|dpi)\b/i,
  /\b(isd|usd|cusd|ucsd|msd|csd|rsd|esd|uhsd|juhsd)\b/i,
  /\bunified\b/i,
  /\bunion\s+high\b/i,
  /\belementary\s+district\b/i,
  /\bacademy\b/i,
  /\bcharter\b/i,
  /\bpublic\s+charter\b/i,
  /\bkipp\b/i,
  /\bpcs\b/i,
  /\bcareer\s+center\b/i,
  /\bvoc(?:ational)?\s+center\b/i,
  /\bboces\b/i,
  /\bk[- ]?12\b/i,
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
  pageUrl?: string;
}): EducationLevel {
  if (!isEducationRelevant(record)) return "other";
  const agency = (record.agency ?? "").trim();
  const host = extractUrlHost(record.pageUrl);
  const hay = `${agency} ${host} ${record.title ?? ""} ${record.description ?? ""}`;

  // K-12 agency or explicit K-12/E-Rate signals
  if (K12_PATTERNS.some((re) => re.test(agency))) return "k12";
  if (
    HIGHER_ED_PATTERNS.some((re) => re.test(agency)) ||
    (host && /\.edu(?:\/|$)/i.test(host) && !/\.k12\./i.test(host)) ||
    HIGHER_ED_PATTERNS.some((re) => re.test(hay))
  ) {
    return "higher_ed";
  }
  if (K12_PATTERNS.some((re) => re.test(hay)) || (host && /schools?|\.k12\./i.test(host))) return "k12";
  return "other";
}
