import fs from "fs";

export interface LoadedGoogleCredentials {
  credentials: Record<string, unknown>;
  clientEmail: string;
}

function readCredentialSource(rawValue: string, sourceLabel: string): string {
  if (rawValue.startsWith("{")) {
    return rawValue;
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

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    throw new Error(`${sourceLabel} does not contain valid JSON`);
  }

  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const privateKey = typeof parsed.private_key === "string" ? parsed.private_key.trim() : "";
  if (!clientEmail || !privateKey) {
    throw new Error(`${sourceLabel} is missing required client_email or private_key fields`);
  }

  return {
    credentials: parsed,
    clientEmail,
  };
}
