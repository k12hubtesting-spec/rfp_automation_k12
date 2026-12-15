interface AttemptRecord {
  timestamps: number[];
}

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS = 5;

const attempts = new Map<string, AttemptRecord>();

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSeconds?: number } {
  const now = Date.now();
  const record = attempts.get(key) ?? { timestamps: [] };
  record.timestamps = record.timestamps.filter((ts) => now - ts < WINDOW_MS);

  if (record.timestamps.length >= MAX_ATTEMPTS) {
    const oldest = record.timestamps[0];
    const retryAfterSeconds = Math.ceil((WINDOW_MS - (now - oldest)) / 1000);
    attempts.set(key, record);
    return { allowed: false, retryAfterSeconds };
  }

  record.timestamps.push(now);
  attempts.set(key, record);
  return { allowed: true };
}

export function clearLoginRateLimit(key: string): void {
  attempts.delete(key);
}
