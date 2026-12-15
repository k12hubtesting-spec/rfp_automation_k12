import fs from "fs";

export interface LoadedGoogleCredentials {
  credentials: Record<string, unknown>;
  clientEmail: string;
}

function stripOuterQuotes(val: string): string {
  if (
    (val.startsWith("'") && val.endsWith("'") && val.length >= 2) ||
    (val.startsWith('"') && val.endsWith('"') && val.length >= 2)
  ) {
    return val.slice(1, -1).trim();
  }
  return val;
}

function tryDecodeBase64Json(val: string): string | null {
  if (!/^[A-Za-z0-9+/=\r\n_-]+$/.test(val) || val.length < 40) return null;
  try {
    const normalized = val.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
    const decoded = Buffer.from(normalized, "base64").toString("utf8").trim();
    if (decoded.startsWith("{") && decoded.includes("private_key")) {
      return decoded;
    }
  } catch {
    // not valid base64 JSON
  }
  return null;
}

function readCredentialSource(rawValue: string, sourceLabel: string): string {
  const unquoted = stripOuterQuotes(rawValue);
  if (unquoted.startsWith("{")) {
    return unquoted;
  }
  const base64Json = tryDecodeBase64Json(unquoted);
  if (base64Json) {
    return base64Json;
  }
  if (!fs.existsSync(rawValue)) {
    throw new Error(`${sourceLabel} is missing or unreadable`);
  }
  try {
    return fs.readFileSync(rawValue, "utf-8");
  } catch {
    throw new Error(`${sourceLabel} could not be read`);
  }
}

function parseCredentialJson(rawJson: string, sourceLabel: string): Record<string, unknown> {
  const attempts = [
    rawJson,
    // Handle JSON pasted into env UIs where \n inside "private_key" became literal newlines
    rawJson.replace(/\r?\n/g, (match, offset: number, full: string) => {
      const before = full.slice(0, offset);
      const quoteCount = (before.match(/(?<!\\)"/g) ?? []).length;
      return quoteCount % 2 === 1 ? "\\n" : match;
    }),
  ];

  for (const candidate of attempts) {
    try {
      const first = JSON.parse(candidate) as unknown;
      if (typeof first === "string" && first.trim().startsWith("{")) {
        const inner = JSON.parse(first) as unknown;
        if (inner && typeof inner === "object" && !Array.isArray(inner)) {
          return inner as Record<string, unknown>;
        }
      } else if (first && typeof first === "object" && !Array.isArray(first)) {
        return first as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }

  throw new Error(`${sourceLabel} does not contain valid JSON`);
}

/**
 * Load Google service-account credentials from GOOGLE_SERVICE_ACCOUNT_FILE
 * or GOOGLE_SERVICE_ACCOUNT_JSON (either accepts inline JSON starting with "{" or a file path).
 * Never includes key file paths, key contents, or private keys in error messages.
 */
export function loadGoogleServiceAccountCredentials(): LoadedGoogleCredentials | null {
  const fileEnv = (process.env.GOOGLE_SERVICE_ACCOUNT_FILE ?? "").trim();
  const jsonEnv = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? "").trim();

  const sourceLabel = fileEnv
    ? "GOOGLE_SERVICE_ACCOUNT_FILE"
    : jsonEnv
      ? "GOOGLE_SERVICE_ACCOUNT_JSON"
      : "";
  const rawInput = fileEnv || jsonEnv;
  if (!sourceLabel || !rawInput) {
    return null;
  }

  const rawJson = readCredentialSource(rawInput, sourceLabel);
  const parsed = parseCredentialJson(rawJson, sourceLabel);

  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const rawPrivateKey = typeof parsed.private_key === "string" ? parsed.private_key.trim() : "";
  const privateKey = rawPrivateKey.includes("\\n")
    ? rawPrivateKey.replace(/\\n/g, "\n")
    : rawPrivateKey;
  if (!clientEmail || !privateKey) {
    throw new Error(`${sourceLabel} is missing required client_email or private_key fields`);
  }

  return {
    credentials: { ...parsed, private_key: privateKey },
    clientEmail,
  };
}
