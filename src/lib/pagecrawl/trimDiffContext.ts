const MAX_CONTEXT_CHARS = 25_000;

function trimString(val: unknown): unknown {
  if (typeof val !== "string" || val.length <= MAX_CONTEXT_CHARS) return val;
  return `${val.slice(0, MAX_CONTEXT_CHARS)}\n\n... (truncated for speed)`;
}

/**
 * Caps oversized scraped HTML/markdown context strings inside rawDiff and rfpDetails
 * before serializing RFP details over the network.
 */
export function trimRawDiffContext(
  rawDiff: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!rawDiff || typeof rawDiff !== "object") return {};
  return {
    ...rawDiff,
    ...(rawDiff.full_contents !== undefined
      ? { full_contents: trimString(rawDiff.full_contents) }
      : {}),
    ...(rawDiff.previous_contents !== undefined
      ? { previous_contents: trimString(rawDiff.previous_contents) }
      : {}),
    ...(rawDiff.context !== undefined ? { context: trimString(rawDiff.context) } : {}),
    ...(rawDiff.markdown_difference !== undefined
      ? { markdown_difference: trimString(rawDiff.markdown_difference) }
      : {}),
  };
}

export function trimRfpDetailsText<T extends { full_text?: string } | null | undefined>(
  details: T
): T {
  if (!details || typeof details !== "object" || typeof details.full_text !== "string") {
    return details;
  }
  if (details.full_text.length <= MAX_CONTEXT_CHARS) return details;
  return {
    ...details,
    full_text: String(trimString(details.full_text)),
  };
}
