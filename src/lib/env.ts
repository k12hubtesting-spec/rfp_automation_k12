import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PAGECRAWL_API_KEY: z.string().optional().default(""),
  PAGECRAWL_WORKSPACE_ID: z.string().optional().default(""),
  PAGECRAWL_WEBHOOK_SECRET: z.string().optional().default(""),
  CLASSIFIER_PROVIDER: z.enum(["gemini", "anthropic"]).optional().default("gemini"),
  GEMINI_API_KEY: z.string().optional().default(""),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  CLASSIFIER_MODEL: z.string().optional().default("gemini-3.5-flash-lite"),
  GEMINI_RPM: z.coerce
    .number()
    .int()
    .min(1, "GEMINI_RPM must be at least 1")
    .max(15, "GEMINI_RPM cannot exceed 15 (Google free-tier RPM limit for Gemini 3.5 Flash Lite)")
    .optional()
    .default(12),
  GEMINI_RPD: z.coerce
    .number()
    .int()
    .min(1, "GEMINI_RPD must be at least 1")
    .max(500, "GEMINI_RPD cannot exceed 500 (Google free-tier daily limit for Gemini 3.5 Flash Lite)")
    .optional()
    .default(500),
  CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).optional().default(0.7),
  GOOGLE_SERVICE_ACCOUNT_JSON: z.string().optional().default(""),
  GOOGLE_SERVICE_ACCOUNT_FILE: z.string().optional().default(""),
  GOOGLE_SHEET_ID: z.string().optional().default(""),
  GOOGLE_ASSIGN_SHEET_ID: z.string().optional().default(""),
  SHEETS_ASSIGN_ENABLED: z.string().optional().default("false"),
  SYNC_POLL_MINUTES: z.coerce
    .number()
    .int()
    .min(5, "SYNC_POLL_MINUTES must be at least 5")
    .optional()
    .default(10),
  APP_PORT: z.coerce.number().int().min(1).max(65535).optional().default(3000),
  AUTH_SECRET: z.string().min(1, "AUTH_SECRET is required"),
  APP_URL: z.string().optional().default("http://localhost:3000"),
  PUBLIC_BASE_URL: z.string().optional().default(""),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;
const warnedKeys = new Set<string>();

export function warnOnce(key: string, message: string): void {
  if (!warnedKeys.has(key)) {
    warnedKeys.add(key);
    console.warn(`[env] WARNING: ${message}`);
  }
}

export function getEnv(options: { requireAuth?: boolean; requireDb?: boolean } = {}): AppEnv {
  const { requireAuth = true, requireDb = true } = options;

  const providerRaw = process.env.CLASSIFIER_PROVIDER === "anthropic" ? "anthropic" : "gemini";
  const raw = {
    DATABASE_URL: process.env.DATABASE_URL ?? (requireDb ? "" : "postgresql://localhost:5432/rfp_monitor"),
    PAGECRAWL_API_KEY: process.env.PAGECRAWL_API_KEY,
    PAGECRAWL_WORKSPACE_ID: process.env.PAGECRAWL_WORKSPACE_ID,
    PAGECRAWL_WEBHOOK_SECRET: process.env.PAGECRAWL_WEBHOOK_SECRET,
    CLASSIFIER_PROVIDER: providerRaw,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    CLASSIFIER_MODEL:
      process.env.CLASSIFIER_MODEL ||
      (providerRaw === "anthropic" ? "claude-sonnet-4-20250514" : "gemini-3.5-flash-lite"),
    GEMINI_RPM: process.env.GEMINI_RPM || "12",
    GEMINI_RPD: process.env.GEMINI_RPD || "500",
    CONFIDENCE_THRESHOLD: process.env.CONFIDENCE_THRESHOLD || "0.7",
    GOOGLE_SERVICE_ACCOUNT_JSON: process.env.GOOGLE_SERVICE_ACCOUNT_JSON,
    GOOGLE_SERVICE_ACCOUNT_FILE: process.env.GOOGLE_SERVICE_ACCOUNT_FILE,
    GOOGLE_SHEET_ID: process.env.GOOGLE_SHEET_ID,
    GOOGLE_ASSIGN_SHEET_ID: process.env.GOOGLE_ASSIGN_SHEET_ID,
    SHEETS_ASSIGN_ENABLED: process.env.SHEETS_ASSIGN_ENABLED || "false",
    SYNC_POLL_MINUTES: process.env.SYNC_POLL_MINUTES || "10",
    APP_PORT: process.env.APP_PORT || process.env.PORT || "3000",
    AUTH_SECRET: process.env.AUTH_SECRET ?? (requireAuth ? "" : "dev-placeholder-secret"),
    APP_URL: process.env.APP_URL || "http://localhost:3000",
    PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL || "",
  };

  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Missing or invalid environment configuration: ${issues}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function checkOptionalKeys(): void {
  if (!process.env.PAGECRAWL_API_KEY) {
    warnOnce("PAGECRAWL_API_KEY", "PAGECRAWL_API_KEY is not set; live PageCrawl API calls will be skipped.");
  }
  if (!process.env.PAGECRAWL_WEBHOOK_SECRET) {
    warnOnce("PAGECRAWL_WEBHOOK_SECRET", "PAGECRAWL_WEBHOOK_SECRET is not set; webhook signature verification will reject requests unless unconfigured.");
  }

  const provider = process.env.CLASSIFIER_PROVIDER === "anthropic" ? "anthropic" : "gemini";
  if (provider === "gemini" && !process.env.GEMINI_API_KEY) {
    warnOnce("GEMINI_API_KEY", "GEMINI_API_KEY is not set; LLM classification will be skipped (items routed to needs_review).");
  } else if (provider === "anthropic" && !process.env.ANTHROPIC_API_KEY) {
    warnOnce("ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY is not set; LLM classification will be skipped (items routed to needs_review).");
  }

  if (!process.env.GOOGLE_SERVICE_ACCOUNT_JSON || !process.env.GOOGLE_SHEET_ID) {
    warnOnce("GOOGLE_SHEETS", "GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SHEET_ID is not set; Google Sheet sync will be skipped.");
  }
}
