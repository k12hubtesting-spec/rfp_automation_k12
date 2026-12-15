export function extractDomain(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

export function normalizeAgencyName(name: string): string {
  if (!name) return "";
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\bsch\s+dist\b/g, "school district")
    .replace(/\bpub\s+sch(ools)?\b/g, "public schools")
    .replace(/\bcusd\b/g, "community unit school district")
    .replace(/\bisd\b/g, "independent school district")
    .replace(/\busd\b/g, "unified school district")
    .replace(/\besd\b/g, "education service district")
    .replace(/\bcnty\b/g, "county")
    .replace(/\bco\b/g, "county")
    .replace(/\btw[pn]\b/g, "township")
    .replace(/\bdept\b/g, "department")
    .replace(/\buniv\b/g, "university")
    .replace(/\bcorp\b/g, "corporation")
    .replace(/\bdist\b/g, "district")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeRfpNumber(num: string): string {
  if (!num) return "";
  const strippedPrefix = num
    .trim()
    .replace(/^(?:RFP|RFQ|ITB|IFB|IFCB|BID|SOLICITATION)(?:\/[A-Z]+)?[\s#:.-]*/i, "")
    .replace(/^(?:NO\.?|NUMBER)[\s#:.-]*/i, "");
  const core = strippedPrefix.replace(/[^a-z0-9]/gi, "").toUpperCase();
  if (core) return core;
  return num.replace(/[^a-z0-9]/gi, "").toUpperCase();
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeDueDate(dueDate: string): string {
  if (!dueDate) return "";
  const trimmed = dueDate.trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  return trimmed.toLowerCase().replace(/\s+/g, " ");
}

export function computeCanonicalRfpKey(
  agencyId: number | null,
  rfpNumber: string,
  title: string,
  dueDate: string
): string {
  const scope = agencyId ? `ag:${agencyId}` : "ag:0";
  const normNum = normalizeRfpNumber(rfpNumber);
  if (normNum) {
    return `${scope}:num:${normNum}`;
  }
  const normTitle = normalizeTitle(title).slice(0, 120);
  const normDue = normalizeDueDate(dueDate);
  return `${scope}:title:${normTitle}:due:${normDue}`;
}

export function diceSimilarity(a: string, b: string): number {
  const s1 = a.trim().toLowerCase();
  const s2 = b.trim().toLowerCase();
  if (!s1 && !s2) return 1;
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;

  const bigrams = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) ?? 0) + 1);
  }

  let matches = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams.get(bg) ?? 0;
    if (count > 0) {
      bigrams.set(bg, count - 1);
      matches++;
    }
  }

  return (2 * matches) / (s1.length - 1 + (s2.length - 1));
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}
