export interface SupportingDocMatch {
  isSupporting: boolean;
  kind: "qa" | "addendum" | "amendment" | "clarification" | "results" | null;
  label: string;
  targetChangeType: "documents_added" | "addendum" | "closed_or_awarded";
}

const QA_REGEX = /\b(?:q\s*(?:&|and|_)\s*a|qanda|questions?\s*(?:&|and)\s*answers?)\b/i;
const ADDENDUM_REGEX = /\baddend(?:um|a)(?:\s*(?:no\.?|#)?\s*(\d+[a-z]?))?\b/i;
const AMENDMENT_REGEX = /\bamendment(?:\s*(?:no\.?|#)?\s*(\d+[a-z]?))?\b/i;
const CLARIFICATION_REGEX = /\bclarifications?\b/i;
const RESULTS_REGEX = /\b(?:bid\s*results?|bid\s*tabulation|tabulation)\b/i;

/**
 * Detects whether a listing/document title represents a supporting document
 * (Q&A, Addendum, Amendment, Clarification, Bid Results/Tabulation) rather than
 * a brand-new standalone RFP.
 */
export function detectSupportingDocument(title: string): SupportingDocMatch {
  const t = (title || "").trim();
  if (!t) {
    return { isSupporting: false, kind: null, label: "", targetChangeType: "documents_added" };
  }

  if (RESULTS_REGEX.test(t)) {
    return {
      isSupporting: true,
      kind: "results",
      label: "Bid results posted",
      targetChangeType: "closed_or_awarded",
    };
  }

  if (QA_REGEX.test(t)) {
    return {
      isSupporting: true,
      kind: "qa",
      label: "Q&A posted",
      targetChangeType: "documents_added",
    };
  }

  const addMatch = t.match(ADDENDUM_REGEX);
  if (addMatch) {
    const num = addMatch[1];
    return {
      isSupporting: true,
      kind: "addendum",
      label: num ? `Addendum No. ${num} posted` : "Addendum posted",
      targetChangeType: "addendum",
    };
  }

  const amendMatch = t.match(AMENDMENT_REGEX);
  if (amendMatch) {
    const num = amendMatch[1];
    return {
      isSupporting: true,
      kind: "amendment",
      label: num ? `Amendment ${num} posted` : "Amendment posted",
      targetChangeType: "addendum",
    };
  }

  if (CLARIFICATION_REGEX.test(t)) {
    return {
      isSupporting: true,
      kind: "clarification",
      label: "Clarification posted",
      targetChangeType: "documents_added",
    };
  }

  return { isSupporting: false, kind: null, label: "", targetChangeType: "documents_added" };
}
