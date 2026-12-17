export interface UserRow {
  id: number;
  email: string;
  role: "admin" | "member";
  isActive: boolean;
  createdAt: string;
}

export interface ConnectionRow {
  id: number;
  name: string;
  ownerUserId: number;
  ownerEmail: string;
  workspaceId: string;
  apiKeyMasked: string;
  webhookSecretMasked: string;
  webhookSecretUpdatedAt?: string | null;
  credentialSource?: string;
  webhookTokenMasked: string;
  webhookUrl: string;
  webhookUrlFull?: string;
  isActive: boolean;
  lastImportAt: string | null;
}

export interface WebhookAttemptRow {
  id: number;
  attemptedAt: string;
  connectionId: number | null;
  connectionName: string | null;
  route: string;
  result: string;
  httpStatus: number;
  reason: string;
}

export interface AdminJobsData {
  recentWebhooks: Array<{
    id: number;
    receivedAt: string;
    dedupeKey: string;
    processStatus: string;
    error: string | null;
  }>;
  webhookAttempts?: WebhookAttemptRow[];
  attemptCounts?: Record<string, number>;
  lastWebhookReceivedAt?: string | null;
  lastWebhookRejectedAt?: string | null;
  rejectionsWithoutAcceptLastHour?: boolean;
  datasetStats?: { total: number; recallPct: number; precisionPct: number };
  coverageAlert?: boolean;
  coverageReasons?: string[];
  ledgerInvariant?: {
    ok: boolean;
    invalidOutcomeCount: number;
    analysedMissingReasonCount: number;
    statusReasonCount: number;
    missing48hChecks: Array<{ pageId: string; checkId: string }>;
    violations: string[];
  } | null;
  limiterStatus?: {
    model: string;
    rpmLimit: number;
    rpdLimit: number;
    liveReserve: number;
    callsLastMinute: number;
    callsToday: number;
    remainingToday: number;
    nonLiveRemaining: number;
    resetAtIso: string;
    resetAtIst: string;
    pausedUntil: string | null;
    pauseReason: string;
    last429Type: string | null;
    last429At: string | null;
    last429Detail: string;
    queueMode: "running" | "throttled" | "paused";
    summaryLine: string;
  } | null;
  lastReconciliation: {
    status: string;
    summary: Record<string, unknown>;
    startedAt: string;
  } | null;
  lastSheetSync: {
    status: string;
    summary: Record<string, unknown>;
    startedAt: string;
  } | null;
  syncStatus?: {
    newestOurCheckAt: string | null;
    newestPageCrawlAt: string | null;
    lagMinutes: number | null;
    lagAlert: boolean;
    lastPoll: { status: string; summary: Record<string, unknown>; startedAt: string; finishedAt?: string | null } | null;
    lastCatchup: { status: string; summary: Record<string, unknown>; startedAt: string; finishedAt?: string | null } | null;
    lastSuccessfulSync: { status: string; summary: Record<string, unknown>; startedAt: string; finishedAt?: string | null } | null;
    pollIntervalMinutes: number;
    webPort: string;
    configuredUrlPort: string;
    portMismatchWarning: boolean;
  };
  watchdog?: {
    anyAlerts: boolean;
    states: Array<{
      connectionId: number;
      connectionName: string | null;
      checkedAt: string;
      hookId: string;
      hookExists: boolean;
      hookActive: boolean;
      hookHost: string;
      expectedHost: string;
      hostMatches: boolean;
      eventsSubscribed: string[];
      lastPcStatus: string;
      lastAcceptedWebhookAt: string | null;
      lastTestAt: string | null;
      lastTestOk: boolean | null;
      lastTestError: string;
      selfHealAttemptedAt: string | null;
      selfHealResult: string;
      alerts: Array<{ code: string; severity: string; message: string }>;
    }>;
    logs: Array<{
      id: number;
      connectionId: number | null;
      logKind: string;
      severity: string;
      message: string;
      gapStartAt: string | null;
      gapEndAt: string | null;
      checksRecovered: number;
      createdAt: string;
    }>;
  };
  unreadableSchools?: Array<{
    id: number;
    name: string;
    contentState: string;
    contentErrorReason: string;
  }>;
}

export interface SourceRow {
  id: number;
  key: string;
  name: string;
  type: string;
  baseUrl: string;
  isActive: boolean;
  termsNote: string;
  schedule: string;
  lastRunAt: string | null;
  lastStatus: string;
  lastError: string;
  lastSummary: Record<string, unknown>;
}

export interface EmailSourceRow {
  id: number;
  connectionId: number;
  connectionName: string | null;
  ownerEmail: string | null;
  sourceKey: string;
  name: string;
  imapHost: string;
  imapPort: number;
  imapTls: boolean;
  username: string;
  passwordMasked: string;
  folder: string;
  senderRules: Record<string, string[]>;
  lastUid: number;
  isActive: boolean;
  lastPollAt: string | null;
  emailsProcessed: number;
  lastError: string;
}

export interface DuplicatePairSide {
  id: number;
  sourceKey: string;
  title: string;
  rfpNumber: string;
  dueDate: string;
  schoolId?: number | null;
  schoolName?: string;
  pageUrl?: string;
  pagecrawlLink?: string;
  latestChangeId?: number | null;
  reviewStatus?: "new" | "reviewed" | "flagged";
  detectedAt?: string | null;
}

export interface DuplicatePairRow {
  id: number;
  reason: string;
  similarity: number;
  agencyName: string;
  createdAt?: string;
  rfpA: DuplicatePairSide;
  rfpB: DuplicatePairSide;
}

export interface HiddenItemRow {
  refKind: "rfp_change" | "processing_log";
  id: number;
  schoolId?: number | null;
  schoolUrl?: string;
  pagecrawlLink?: string;
  sourceKey?: string;
  rfpId?: string;
  rfpTitle?: string;
  dueDate?: string;
  school: string;
  time: string;
  reason: string;
  reasonCategory: string;
  changedLines: string;
  diffSummary?: {
    addedLines: string[];
    editedLines: Array<{ old: string; new: string }>;
    removedLines: string[];
  };
  hasProcurementSignal: boolean;
  verdict: string | null;
  reviewStatus?: "new" | "reviewed" | "flagged";
  userTrainedNotRelevant?: boolean;
}

export interface QueueProgressData {
  pending: number;
  processing: number;
  done: number;
  failed: number;
  paused: number;
  isPaused: boolean;
  pausedUntil: string | null;
  pauseReason: string;
  activeModel?: string;
  callsToday?: number;
  rpm: number;
  etaMinutes: number;
}

export interface AssignmentsAdminData {
  settings: {
    writesEnabled: boolean;
    effectiveWritesEnabled: boolean;
    startFrom: string;
    lastAssignedAssigneeId: number | null;
    nextAssigneeName: string | null;
    lastError: string;
    lastErrorAt: string | null;
    publicBaseUrlIsLocalhost: boolean;
  };
  assignees: Array<{
    id: number;
    name: string;
    tabName: string;
    userId: number | null;
    userEmail: string | null;
    sortOrder: number;
    isActive: boolean;
    todayCount: number;
    weekCount: number;
  }>;
  adminUsers: Array<{ id: number; email: string }>;
  counts: {
    pendingWrite: number;
    written: number;
    failed: number;
    withdrawn: number;
    reassigned: number;
  };
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  assignments: Array<{
    id: number;
    rfpChangeId: number | null;
    assigneeId: number;
    assigneeName: string;
    tabName: string;
    assignedDateIst: string;
    dateHeader: string;
    schoolName: string;
    rfpNumber: string;
    rfpTitle: string;
    status: string;
    sheetRowNumber: number | null;
    sheetIndex: number | null;
    lastError: string;
    assignedAt: string;
    writtenAt: string | null;
  }>;
}

export interface AccessPolicyConfig {
  teamWideAccess: boolean;
  blockedPages: string[];
  blockedApis: string[];
  blockedFields: string[];
  blockedActions: string[];
}

export interface AccessHistoryRow {
  id: number;
  actorEmail: string;
  summary: string;
  createdAt: string;
}

export type AdminTab =
  | "connections"
  | "sources"
  | "mailboxes"
  | "assignments"
  | "users"
  | "access"
  | "jobs";

export interface AdminTabActionHelpers {
  isActionBusy: (key: string) => boolean;
  runAction: (key: string, fn: () => Promise<void>) => Promise<void>;
  setMessage: (msg: string, forceError?: boolean) => void;
  reload: () => Promise<void> | void;
}

/**
 * Safely parses JSON from a fetch Response, falling back to plain-text/status on 500s.
 */
export async function readApiJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return { error: text || `Request failed (HTTP ${res.status})` };
  }
}
