import { normalizeRfpNumber, normalizeTitle } from "./normalize";

export interface RawDiffShape {
  added_lines?: unknown;
  edited_lines?: unknown;
  removed_lines?: unknown;
}

export interface SameMomentCandidateFields {
  id: number;
  rfpId: string | null;
  rfpTitle: string | null;
  rawDiff: Record<string, unknown> | null;
}

function extractRawDiffNormalizedText(rawDiff: Record<string, unknown> | null | undefined): {
  addedJoined: string;
  combinedJoined: string;
} {
  if (!rawDiff || typeof rawDiff !== "object") {
    return { addedJoined: "", combinedJoined: "" };
  }
  const rd = rawDiff as RawDiffShape;
  const added = Array.isArray(rd.added_lines)
    ? rd.added_lines.map((l) => String(l ?? "").trim()).filter(Boolean)
    : [];
  const edited = Array.isArray(rd.edited_lines)
    ? (rd.edited_lines as Array<{ new?: unknown }>)
        .map((e) => String(e?.new ?? "").trim())
        .filter(Boolean)
    : [];
  return {
    addedJoined: normalizeTitle(added.join(" ")),
    combinedJoined: normalizeTitle([...added, ...edited].join(" ")),
  };
}

/**
 * Checks whether an incoming observation and an existing same-(schoolId, detectedAt)
 * change row refer to the same underlying item, including cases where the existing row
 * lacked title/ID (e.g. classifier fallback / un-enriched Manual Review promotion).
 */
export function sameMomentItemsMatch(
  candidate: SameMomentCandidateFields,
  incoming: {
    rfpId: string | null | undefined;
    rfpTitle: string | null | undefined;
    addedLines?: string[];
    editedNewLines?: string[];
    rawDiff?: Record<string, unknown> | null;
  }
): boolean {
  const candId = normalizeRfpNumber(candidate.rfpId || "");
  const candTitle = normalizeTitle(candidate.rfpTitle || "");
  const inId = normalizeRfpNumber(incoming.rfpId || "");
  const inTitle = normalizeTitle(incoming.rfpTitle || "");

  // Two distinct non-empty RFP numbers from the same diff represent different opportunities
  if (candId && inId && candId !== inId) {
    return false;
  }

  if (candId && inId && candId === inId) {
    return true;
  }

  if (
    candTitle.length >= 6 &&
    inTitle.length >= 6 &&
    (candTitle === inTitle ||
      (candTitle.length >= 12 && inTitle.includes(candTitle)) ||
      (inTitle.length >= 12 && candTitle.includes(inTitle)))
  ) {
    return true;
  }

  const candText = extractRawDiffNormalizedText(candidate.rawDiff);
  const inText = incoming.rawDiff
    ? extractRawDiffNormalizedText(incoming.rawDiff)
    : {
        addedJoined: normalizeTitle((incoming.addedLines ?? []).join(" ")),
        combinedJoined: normalizeTitle(
          [...(incoming.addedLines ?? []), ...(incoming.editedNewLines ?? [])].join(" ")
        ),
      };

  // Fallback for empty-metadata rows (e.g. classifier failure saved rfpTitle="", rfpId="")
  if (!candId && !candTitle) {
    const idInCandRaw =
      inId.length >= 4 && normalizeRfpNumber(candText.combinedJoined).includes(inId);
    const titleInCandRaw =
      inTitle.length >= 6 && candText.combinedJoined.includes(inTitle);
    const identicalAdded =
      candText.addedJoined.length > 0 &&
      inText.addedJoined.length > 0 &&
      candText.addedJoined === inText.addedJoined;
    const identicalCombined =
      candText.combinedJoined.length > 0 &&
      inText.combinedJoined.length > 0 &&
      candText.combinedJoined === inText.combinedJoined;
    if (idInCandRaw || titleInCandRaw || identicalAdded || identicalCombined) {
      return true;
    }
  }

  // Symmetric case: incoming lacks title/ID while candidate has it and shares raw diff
  if (!inId && !inTitle) {
    const idInIncomingRaw =
      candId.length >= 4 && normalizeRfpNumber(inText.combinedJoined).includes(candId);
    const titleInIncomingRaw =
      candTitle.length >= 6 && inText.combinedJoined.includes(candTitle);
    const identicalAdded =
      candText.addedJoined.length > 0 &&
      inText.addedJoined.length > 0 &&
      candText.addedJoined === inText.addedJoined;
    if (idInIncomingRaw || titleInIncomingRaw || identicalAdded) {
      return true;
    }
  }

  return false;
}
