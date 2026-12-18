import {
  pgTable,
  serial,
  text,
  timestamp,
  boolean,
  real,
  jsonb,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    email: text("email").notNull(),
    firstName: text("first_name").notNull().default(""),
    middleName: text("middle_name").notNull().default(""),
    lastName: text("last_name").notNull().default(""),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("admin"), // admin | member
    isActive: boolean("is_active").notNull().default(true),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    showOtherChanges: boolean("show_other_changes").notNull().default(false),
    hidePastDue: boolean("hide_past_due").notNull().default(true),
    autoAssociateAllSchools: boolean("auto_associate_all_schools").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("users_email_idx").on(table.email)]
);

export const pagecrawlConnections = pgTable(
  "pagecrawl_connections",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    ownerUserId: integer("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    apiKeyEnc: text("api_key_enc").notNull().default(""),
    workspaceId: text("workspace_id").notNull().default(""),
    webhookSecretEnc: text("webhook_secret_enc").notNull().default(""),
    webhookSecretUpdatedAt: timestamp("webhook_secret_updated_at", { withTimezone: true }),
    webhookToken: text("webhook_token").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    lastImportAt: timestamp("last_import_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("pagecrawl_connections_webhook_token_idx").on(table.webhookToken),
    index("pagecrawl_connections_owner_idx").on(table.ownerUserId),
  ]
);

export const schools = pgTable(
  "schools",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    pageUrl: text("page_url").notNull(),
    normalizedUrl: text("normalized_url").notNull().default(""),
    pagecrawlPageId: text("pagecrawl_page_id").notNull(),
    pagecrawlLink: text("pagecrawl_link").notNull().default(""),
    labels: jsonb("labels").$type<string[]>().notNull().default([]),
    /** Raw PageCrawl status label (debug metadata only; never used for pipeline/UI decisions). */
    status: text("status").notNull().default("ok"),
    lastContentSeenAt: timestamp("last_content_seen_at", { withTimezone: true }),
    lastContentChangeAt: timestamp("last_content_change_at", { withTimezone: true }),
    lastContentHash: text("last_content_hash"),
    lastContentSnapshot: text("last_content_snapshot").notNull().default(""),
    contentState: text("content_state").notNull().default("no_data"),
    contentStateReason: text("content_state_reason").notNull().default(""),
    lastRfpChangeAt: timestamp("last_rfp_change_at", { withTimezone: true }),
    rfpChangeCount: integer("rfp_change_count").notNull().default(0),
    isProcurementPage: boolean("is_procurement_page").notNull().default(false),
    agencyId: integer("agency_id"),
    isTest: boolean("is_test").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("schools_conn_pagecrawl_page_id_idx").on(table.connectionId, table.pagecrawlPageId),
    index("schools_connection_id_idx").on(table.connectionId),
    index("schools_name_idx").on(table.name),
    index("schools_normalized_url_idx").on(table.normalizedUrl),
    index("schools_status_idx").on(table.status),
    index("schools_is_test_idx").on(table.isTest),
  ]
);

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "cascade",
    }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    headers: jsonb("headers").$type<Record<string, string>>().notNull(),
    rawBody: text("raw_body").notNull(),
    parsedBody: jsonb("parsed_body").$type<Record<string, unknown> | null>(),
    dedupeKey: text("dedupe_key").notNull(),
    processStatus: text("process_status").notNull().default("pending"),
    processingStartedAt: timestamp("processing_started_at", { withTimezone: true }),
    classificationAttempts: integer("classification_attempts").notNull().default(0),
    error: text("error"),
  },
  (table) => [
    uniqueIndex("webhook_events_dedupe_key_idx").on(table.dedupeKey),
    index("webhook_events_connection_id_idx").on(table.connectionId),
    index("webhook_events_received_at_idx").on(table.receivedAt),
    index("webhook_events_process_status_idx").on(table.processStatus),
    index("webhook_events_status_received_idx").on(table.processStatus, table.receivedAt),
  ]
);

export interface RfpDocumentLink {
  url: string;
  label: string;
  file_type: string;
  size?: string;
  first_seen?: string;
}

export const rfps = pgTable(
  "rfps",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "cascade",
    }),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "cascade" }),
    agencyId: integer("agency_id"),
    sourceKey: text("source_key").notNull().default("pagecrawl"),
    externalId: text("external_id"),
    rfpKey: text("rfp_key").notNull(),
    title: text("title").notNull(),
    rfpNumber: text("rfp_number").notNull().default(""),
    agency: text("agency").notNull().default(""),
    state: text("state").notNull().default(""),
    postedDate: text("posted_date").notNull().default(""),
    dueDate: text("due_date").notNull().default(""),
    status: text("status").notNull().default("open"),
    description: text("description").notNull().default(""),
    detailUrl: text("detail_url").notNull().default(""),
    documents: jsonb("documents").$type<RfpDocumentLink[]>().notNull().default([]),
    canonicalKey: text("canonical_key"),
    fieldSources: jsonb("field_sources").$type<Record<string, string>>().notNull().default({}),
    sourcePageUrl: text("source_page_url").notNull().default(""),
    linksFound: boolean("links_found").notNull().default(false),
    isBaseline: boolean("is_baseline").notNull().default(false),
    isEducation: boolean("is_education").notNull().default(true),
    educationLevel: text("education_level").notNull().default("other"),
    sourceNotice: text("source_notice").notNull().default(""),
    raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("rfps_school_rfp_key_idx").on(table.schoolId, table.rfpKey),
    uniqueIndex("rfps_source_external_id_idx").on(table.sourceKey, table.externalId),
    uniqueIndex("rfps_canonical_key_idx").on(table.canonicalKey),
    index("rfps_agency_id_idx").on(table.agencyId),
    index("rfps_connection_id_idx").on(table.connectionId),
    index("rfps_school_id_idx").on(table.schoolId),
    index("rfps_source_key_idx").on(table.sourceKey),
    index("rfps_is_education_idx").on(table.isEducation),
    index("rfps_due_date_idx").on(table.dueDate),
  ]
);

export const rfpChanges = pgTable(
  "rfp_changes",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "cascade",
    }),
    changeKey: text("change_key").notNull(),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "cascade" }),
    agencyId: integer("agency_id"),
    sourceKey: text("source_key").notNull().default("pagecrawl"),
    agencyName: text("agency_name").notNull().default(""),
    isEducation: boolean("is_education").notNull().default(true),
    educationLevel: text("education_level").notNull().default("k12"),
    dedupeSignature: text("dedupe_signature"),
    postedDate: text("posted_date").notNull().default(""),
    sourceNotice: text("source_notice").notNull().default(""),
    rfpRowId: integer("rfp_row_id").references(() => rfps.id, { onDelete: "set null" }),
    linksUnavailable: boolean("links_unavailable").notNull().default(false),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull(),
    changeType: text("change_type").notNull(),
    rfpTitle: text("rfp_title").notNull().default(""),
    rfpId: text("rfp_id").notNull().default(""),
    dueDate: text("due_date").notNull().default(""),
    dueDateParsed: text("due_date_parsed").notNull().default(""),
    oldValue: text("old_value").notNull().default(""),
    newValue: text("new_value").notNull().default(""),
    summary: text("summary").notNull().default(""),
    confidence: real("confidence").notNull().default(0),
    classifierModel: text("classifier_model").notNull().default(""),
    pipelineVersion: text("pipeline_version").notNull().default(""),
    needsReclassify: boolean("needs_reclassify").notNull().default(false),
    adminCorrected: boolean("admin_corrected").notNull().default(false),
    needsReview: boolean("needs_review").notNull().default(false),
    isImportant: boolean("is_important").notNull().default(false),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    rfpDetails: jsonb("rfp_details").$type<{
      scope?: string;
      agency?: string;
      contact?: string;
      submission_method?: string;
      estimated_value?: string;
      documents?: string[];
      full_text?: string;
    }>().notNull().default({}),
    reviewStatus: text("review_status").notNull().default("new"),
    notes: text("notes").notNull().default(""),
    rawDiff: jsonb("raw_diff").$type<Record<string, unknown>>().notNull(),
    aiSummary: text("ai_summary").notNull().default(""),
    aiPriorityScore: real("ai_priority_score"),
    sheetSyncedAt: timestamp("sheet_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("rfp_changes_change_key_idx").on(table.changeKey),
    uniqueIndex("rfp_changes_dedupe_sig_idx").on(table.dedupeSignature),
    index("rfp_changes_detected_at_idx").on(table.detectedAt),
    index("rfp_changes_created_at_idx").on(table.createdAt),
    index("rfp_changes_rfp_row_id_idx").on(table.rfpRowId),
    index("rfp_changes_school_id_idx").on(table.schoolId),
    index("rfp_changes_change_type_idx").on(table.changeType),
    index("rfp_changes_review_status_idx").on(table.reviewStatus),
    index("rfp_changes_due_date_idx").on(table.dueDate),
    index("rfp_changes_due_date_parsed_idx").on(table.dueDateParsed),
    index("rfp_changes_needs_review_idx").on(table.needsReview),
    index("rfp_changes_is_important_idx").on(table.isImportant),
    index("rfp_changes_connection_id_idx").on(table.connectionId),
    index("rfp_changes_source_key_idx").on(table.sourceKey),
    index("rfp_changes_is_education_idx").on(table.isEducation),
    index("rfp_changes_needs_review_detected_idx").on(table.needsReview, table.detectedAt),
    index("rfp_changes_change_type_created_idx").on(table.changeType, table.createdAt),
    index("rfp_changes_school_detected_idx").on(table.schoolId, table.detectedAt),
  ]
);

export const processingLog = pgTable(
  "processing_log",
  {
    id: serial("id").primaryKey(),
    webhookEventId: integer("webhook_event_id").references(() => webhookEvents.id, {
      onDelete: "set null",
    }),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "set null" }),
    changeKey: text("change_key").notNull().default(""),
    outcome: text("outcome").notNull(), // saved | filtered_noise | needs_review | error
    details: text("details").notNull().default(""),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("processing_log_processed_at_idx").on(table.processedAt),
    index("processing_log_outcome_idx").on(table.outcome),
    index("processing_log_change_key_idx").on(table.changeKey),
    index("processing_log_webhook_event_id_idx").on(table.webhookEventId),
    index("processing_log_webhook_event_id_id_idx").on(table.webhookEventId, table.id),
    index("processing_log_outcome_processed_idx").on(table.outcome, table.processedAt),
  ]
);

export const pageErrors = pgTable(
  "page_errors",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "cascade",
    }),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    errorMessage: text("error_message").notNull().default(""),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    sheetSyncedAt: timestamp("sheet_synced_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("page_errors_school_id_idx").on(table.schoolId),
    index("page_errors_connection_id_idx").on(table.connectionId),
    index("page_errors_last_seen_idx").on(table.lastSeen),
  ]
);

export const jobRuns = pgTable(
  "job_runs",
  {
    id: serial("id").primaryKey(),
    jobType: text("job_type").notNull(), // reconciliation | sheet_sync
    status: text("status").notNull(), // running | completed | failed
    summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [index("job_runs_type_started_idx").on(table.jobType, table.startedAt)]
);

export const sources = pgTable("sources", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  type: text("type").notNull(), // open_json | open_html | email_imap
  baseUrl: text("base_url").notNull().default(""),
  isActive: boolean("is_active").notNull().default(true),
  termsNote: text("terms_note").notNull().default(""),
  schedule: text("schedule").notNull().default("0 */6 * * *"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastStatus: text("last_status").notNull().default("idle"),
  lastError: text("last_error").notNull().default(""),
  lastSummary: jsonb("last_summary").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const emailSources = pgTable(
  "email_sources",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id")
      .notNull()
      .references(() => pagecrawlConnections.id, { onDelete: "cascade" }),
    sourceKey: text("source_key").notNull().default("multi"),
    name: text("name").notNull(),
    imapHost: text("imap_host").notNull(),
    imapPort: integer("imap_port").notNull().default(993),
    imapTls: boolean("imap_tls").notNull().default(true),
    username: text("username").notNull(),
    passwordEnc: text("password_enc").notNull(),
    folder: text("folder").notNull().default("INBOX"),
    senderRules: jsonb("sender_rules").$type<Record<string, string[]>>().notNull().default({}),
    lastUid: integer("last_uid").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    lastPollAt: timestamp("last_poll_at", { withTimezone: true }),
    emailsProcessed: integer("emails_processed").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("email_sources_connection_id_idx").on(table.connectionId)]
);

export const rawEmails = pgTable(
  "raw_emails",
  {
    id: serial("id").primaryKey(),
    emailSourceId: integer("email_source_id")
      .notNull()
      .references(() => emailSources.id, { onDelete: "cascade" }),
    connectionId: integer("connection_id")
      .notNull()
      .references(() => pagecrawlConnections.id, { onDelete: "cascade" }),
    uid: integer("uid").notNull(),
    messageId: text("message_id").notNull().default(""),
    fromAddress: text("from_address").notNull().default(""),
    subject: text("subject").notNull().default(""),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    headers: jsonb("headers").$type<Record<string, unknown>>().notNull().default({}),
    spfDkimStatus: text("spf_dkim_status").notNull().default("unknown"),
    textBody: text("text_body").notNull().default(""),
    htmlBody: text("html_body").notNull().default(""),
    processStatus: text("process_status").notNull().default("pending"),
    error: text("error").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("raw_emails_source_uid_idx").on(table.emailSourceId, table.uid),
    index("raw_emails_connection_id_idx").on(table.connectionId),
  ]
);

export const agencies = pgTable("agencies", {
  id: serial("id").primaryKey(),
  canonicalName: text("canonical_name").notNull(),
  normalizedName: text("normalized_name").notNull().unique(),
  state: text("state").notNull().default(""),
  type: text("type").notNull().default("school_district"),
  educationLevel: text("education_level").notNull().default("other"),
  pageUrl: text("page_url").notNull().default(""),
  domain: text("domain").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agencyAliases = pgTable(
  "agency_aliases",
  {
    id: serial("id").primaryKey(),
    agencyId: integer("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    aliasName: text("alias_name").notNull(),
    normalizedAlias: text("normalized_alias").notNull().unique(),
    sourceKey: text("source_key").notNull().default("pagecrawl"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("agency_aliases_agency_id_idx").on(table.agencyId)]
);

export const rfpSources = pgTable(
  "rfp_sources",
  {
    id: serial("id").primaryKey(),
    rfpId: integer("rfp_id")
      .notNull()
      .references(() => rfps.id, { onDelete: "cascade" }),
    sourceKey: text("source_key").notNull(),
    externalId: text("external_id").notNull(),
    sourceUrl: text("source_url").notNull().default(""),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    uniqueIndex("rfp_sources_source_ext_idx").on(table.sourceKey, table.externalId),
    index("rfp_sources_rfp_id_idx").on(table.rfpId),
  ]
);

export const possibleDuplicates = pgTable(
  "possible_duplicates",
  {
    id: serial("id").primaryKey(),
    rfpIdA: integer("rfp_id_a")
      .notNull()
      .references(() => rfps.id, { onDelete: "cascade" }),
    rfpIdB: integer("rfp_id_b")
      .notNull()
      .references(() => rfps.id, { onDelete: "cascade" }),
    agencyId: integer("agency_id").references(() => agencies.id, { onDelete: "set null" }),
    reason: text("reason").notNull(),
    similarity: real("similarity").notNull().default(0),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("possible_duplicates_pair_idx").on(table.rfpIdA, table.rfpIdB),
    index("possible_duplicates_status_created_idx").on(table.status, table.createdAt),
  ]
);

export const diffCache = pgTable("diff_cache", {
  diffHash: text("diff_hash").primaryKey(),
  items: jsonb("items").$type<Array<Record<string, unknown>>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export interface ModelQuotaEntry {
  pausedUntil: string | null;
  pauseReason: string;
  callsToday: number;
  callsDate: string;
}

export const workerControl = pgTable("worker_control", {
  id: integer("id").primaryKey().default(1),
  isPaused: boolean("is_paused").notNull().default(false),
  pausedUntil: timestamp("paused_until", { withTimezone: true }),
  pauseReason: text("pause_reason").notNull().default(""),
  modelQuotas: jsonb("model_quotas").$type<Record<string, ModelQuotaEntry>>().notNull().default({}),
  rpmLimit: integer("rpm_limit").notNull().default(15),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const geminiRateLimits = pgTable("gemini_rate_limits", {
  bucketKey: text("bucket_key").primaryKey(),
  pacificDate: text("pacific_date").notNull(),
  callsToday: integer("calls_today").notNull().default(0),
  recentTimestamps: jsonb("recent_timestamps").$type<number[]>().notNull().default([]),
  pausedUntil: timestamp("paused_until", { withTimezone: true }),
  pauseReason: text("pause_reason").notNull().default(""),
  last429Type: text("last_429_type"),
  last429At: timestamp("last_429_at", { withTimezone: true }),
  last429Detail: text("last_429_detail").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const typeCorrections = pgTable(
  "type_corrections",
  {
    id: serial("id").primaryKey(),
    changeId: integer("change_id").references(() => rfpChanges.id, { onDelete: "cascade" }),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "set null" }),
    diffSignature: text("diff_signature").notNull().default(""),
    oldType: text("old_type").notNull(),
    correctedType: text("corrected_type").notNull(),
    correctedBy: integer("corrected_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("type_corrections_change_id_idx").on(table.changeId)]
);

export const webhookAttempts = pgTable(
  "webhook_attempts",
  {
    id: serial("id").primaryKey(),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull().defaultNow(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "set null",
    }),
    route: text("route").notNull(),
    result: text("result").notNull(),
    httpStatus: integer("http_status").notNull(),
    reason: text("reason").notNull().default(""),
  },
  (table) => [
    index("webhook_attempts_attempted_at_idx").on(table.attemptedAt),
    index("webhook_attempts_result_idx").on(table.result),
    index("webhook_attempts_result_attempted_idx").on(table.result, table.attemptedAt),
  ]
);

export const labelledDataset = pgTable(
  "labelled_dataset",
  {
    id: serial("id").primaryKey(),
    dedupeKey: text("dedupe_key").notNull(),
    source: text("source").notNull(),
    schoolName: text("school_name").notNull().default(""),
    diffJson: jsonb("diff_json").$type<Record<string, unknown>>().notNull(),
    isRfpChange: boolean("is_rfp_change").notNull(),
    changeType: text("change_type").notNull(),
    rfpTitle: text("rfp_title").notNull().default(""),
    rfpNumber: text("rfp_number").notNull().default(""),
    dueDate: text("due_date").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("labelled_dataset_dedupe_key_idx").on(table.dedupeKey),
    index("labelled_dataset_source_idx").on(table.source),
  ]
);

export const hiddenSampleReviews = pgTable(
  "hidden_sample_reviews",
  {
    id: serial("id").primaryKey(),
    refKind: text("ref_kind").notNull(),
    refId: integer("ref_id").notNull(),
    schoolName: text("school_name").notNull().default(""),
    reason: text("reason").notNull().default(""),
    changedLines: text("changed_lines").notNull().default(""),
    verdict: text("verdict").notNull(),
    reviewedBy: integer("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("hidden_sample_reviews_ref_idx").on(table.refKind, table.refId)]
);

export const checkLedger = pgTable(
  "check_ledger",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "cascade",
    }),
    pageId: text("page_id").notNull(),
    checkId: text("check_id").notNull(),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "set null" }),
    webhookEventId: integer("webhook_event_id").references(() => webhookEvents.id, {
      onDelete: "set null",
    }),
    sourcePath: text("source_path").notNull(), // live_webhook | history | reconcile | analyze_all | import
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    contentHash: text("content_hash").notNull().default(""),
    previousContentHash: text("previous_content_hash").notNull().default(""),
    hasDiff: boolean("has_diff").notNull().default(false),
    diffSize: integer("diff_size").notNull().default(0),
    contentsSize: integer("contents_size").notNull().default(0),
    /** Raw PageCrawl status stored as metadata only; never used in decisions. */
    rawPagecrawlStatus: text("raw_pagecrawl_status").notNull().default(""),
    outcome: text("outcome").notNull().default("pending"), // analysed | no_content_change | unreadable_content | pending
    outcomeDetail: text("outcome_detail").notNull().default(""),
    linkedChangeIds: jsonb("linked_change_ids").$type<number[]>().notNull().default([]),
    adminPreserved: boolean("admin_preserved").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("check_ledger_conn_page_check_idx").on(table.connectionId, table.pageId, table.checkId),
    index("check_ledger_outcome_idx").on(table.outcome),
    index("check_ledger_received_at_idx").on(table.receivedAt),
    index("check_ledger_updated_at_idx").on(table.updatedAt),
    index("check_ledger_webhook_event_id_idx").on(table.webhookEventId),
    index("check_ledger_school_updated_idx").on(table.schoolId, table.updatedAt),
  ]
);

export const assignmentAssignees = pgTable(
  "assignment_assignees",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    tabName: text("tab_name").notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    sortOrder: integer("sort_order").notNull().default(1),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("assignment_assignees_tab_name_idx").on(table.tabName),
    index("assignment_assignees_sort_order_idx").on(table.sortOrder),
  ]
);

export const assignmentSettings = pgTable("assignment_settings", {
  id: integer("id").primaryKey().default(1),
  writesEnabled: boolean("writes_enabled").notNull().default(false),
  startFrom: timestamp("start_from", { withTimezone: true }).notNull().defaultNow(),
  lastAssignedAssigneeId: integer("last_assigned_assignee_id").references(
    () => assignmentAssignees.id,
    { onDelete: "set null" }
  ),
  lastError: text("last_error").notNull().default(""),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  sheetSchemaVersion: integer("sheet_schema_version").notNull().default(2),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rfpAssignments = pgTable(
  "rfp_assignments",
  {
    id: serial("id").primaryKey(),
    canonicalIdentity: text("canonical_identity").notNull(),
    rfpChangeId: integer("rfp_change_id").references(() => rfpChanges.id, { onDelete: "set null" }),
    rfpRowId: integer("rfp_row_id").references(() => rfps.id, { onDelete: "set null" }),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "set null" }),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "set null",
    }),
    assigneeId: integer("assignee_id")
      .notNull()
      .references(() => assignmentAssignees.id, { onDelete: "restrict" }),
    assigneeName: text("assignee_name").notNull(),
    tabName: text("tab_name").notNull(),
    assignedDateIst: text("assigned_date_ist").notNull(),
    dateHeader: text("date_header").notNull(),
    schoolName: text("school_name").notNull().default(""),
    rfpNumber: text("rfp_number").notNull().default(""),
    rfpTitle: text("rfp_title").notNull().default(""),
    portalUrl: text("portal_url").notNull().default(""),
    assignmentKind: text("assignment_kind").notNull().default("initial"), // initial | update
    sheetStatusText: text("sheet_status_text").notNull().default("New"),
    status: text("status").notNull().default("pending_write"), // pending_write | written | failed | withdrawn | reassigned
    sheetRowNumber: integer("sheet_row_number"),
    sheetIndex: integer("sheet_index"),
    writeAttempts: integer("write_attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
    writtenAt: timestamp("written_at", { withTimezone: true }),
    reassignedFromId: integer("reassigned_from_id"),
    isTest: boolean("is_test").notNull().default(false),
  },
  (table) => [
    index("rfp_assignments_status_assigned_idx").on(table.status, table.assignedAt),
    index("rfp_assignments_date_ist_idx").on(table.assignedDateIst),
    index("rfp_assignments_assignee_idx").on(table.assigneeId),
    index("rfp_assignments_change_id_idx").on(table.rfpChangeId),
    index("rfp_assignments_rfp_row_id_idx").on(table.rfpRowId),
    index("rfp_assignments_change_status_idx").on(table.rfpChangeId, table.status),
  ]
);

export interface WatchdogAlert {
  code: string;
  severity: "warning" | "error" | "info";
  message: string;
}

export const webhookWatchdogState = pgTable(
  "webhook_watchdog_state",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id")
      .notNull()
      .references(() => pagecrawlConnections.id, { onDelete: "cascade" }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    hookId: text("hook_id").notNull().default(""),
    hookExists: boolean("hook_exists").notNull().default(false),
    hookActive: boolean("hook_active").notNull().default(false),
    hookHost: text("hook_host").notNull().default(""),
    expectedHost: text("expected_host").notNull().default(""),
    hostMatches: boolean("host_matches").notNull().default(false),
    eventsSubscribed: jsonb("events_subscribed").$type<string[]>().notNull().default([]),
    lastPcStatus: text("last_pc_status").notNull().default(""),
    lastAcceptedWebhookAt: timestamp("last_accepted_webhook_at", { withTimezone: true }),
    lastTestAt: timestamp("last_test_at", { withTimezone: true }),
    lastTestOk: boolean("last_test_ok"),
    lastTestError: text("last_test_error").notNull().default(""),
    selfHealAttemptedAt: timestamp("self_heal_attempted_at", { withTimezone: true }),
    selfHealResult: text("self_heal_result").notNull().default(""),
    alerts: jsonb("alerts").$type<WatchdogAlert[]>().notNull().default([]),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("webhook_watchdog_state_conn_idx").on(table.connectionId)]
);

export const webhookWatchdogLogs = pgTable(
  "webhook_watchdog_logs",
  {
    id: serial("id").primaryKey(),
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "cascade",
    }),
    logKind: text("event_type").notNull(), // alert | self_heal | test | url_update | gap_recovery
    severity: text("severity").notNull().default("info"), // info | warning | error
    message: text("message").notNull(),
    gapStartAt: timestamp("gap_start_at", { withTimezone: true }),
    gapEndAt: timestamp("gap_end_at", { withTimezone: true }),
    checksRecovered: integer("checks_recovered").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("webhook_watchdog_logs_created_idx").on(table.createdAt),
    index("webhook_watchdog_logs_conn_idx").on(table.connectionId),
  ]
);

export const accessPolicyConfig = pgTable("access_policy_config", {
  id: integer("id").primaryKey().default(1),
  teamWideAccess: boolean("team_wide_access").notNull().default(true),
  blockedPages: jsonb("blocked_pages").$type<string[]>().notNull().default([]),
  blockedApis: jsonb("blocked_apis").$type<string[]>().notNull().default([]),
  blockedFields: jsonb("blocked_fields").$type<string[]>().notNull().default([]),
  blockedActions: jsonb("blocked_actions").$type<string[]>().notNull().default([]),
  updatedByUserId: integer("updated_by_user_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const accessPolicyHistory = pgTable(
  "access_policy_history",
  {
    id: serial("id").primaryKey(),
    actorUserId: integer("actor_user_id"),
    actorEmail: text("actor_email").notNull().default(""),
    summary: text("summary").notNull().default(""),
    previousConfig: jsonb("previous_config").$type<Record<string, unknown>>().notNull().default({}),
    nextConfig: jsonb("next_config").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("access_policy_history_created_idx").on(table.createdAt)]
);

export const userSchools = pgTable(
  "user_schools",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    accessSource: text("access_source").notNull().default("workspace_sync"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("user_schools_user_school_idx").on(table.userId, table.schoolId),
    index("user_schools_user_id_idx").on(table.userId),
    index("user_schools_school_id_idx").on(table.schoolId),
  ]
);

export const urlRotationState = pgTable(
  "url_rotation_state",
  {
    id: serial("id").primaryKey(),
    normalizedUrl: text("normalized_url").notNull(),
    lastAssignedAssigneeId: integer("last_assigned_assignee_id").references(
      () => assignmentAssignees.id,
      { onDelete: "set null" }
    ),
    lastAssignedUserId: integer("last_assigned_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    assignmentCount: integer("assignment_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("url_rotation_state_norm_url_idx").on(table.normalizedUrl)]
);

export const dismissedRecords = pgTable(
  "dismissed_records",
  {
    id: serial("id").primaryKey(),
    refKind: text("ref_kind").notNull(), // rfp_change | check_ledger | processing_log
    refId: integer("ref_id").notNull(),
    dismissedByUserId: integer("dismissed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    dismissedByEmail: text("dismissed_by_email").notNull().default(""),
    sourceSection: text("source_section").notNull().default("new_rfps"), // new_rfps | manual_review | filtered_records
    connectionId: integer("connection_id").references(() => pagecrawlConnections.id, {
      onDelete: "set null",
    }),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "set null" }),
    schoolName: text("school_name").notNull().default(""),
    schoolUrl: text("school_url").notNull().default(""),
    pagecrawlLink: text("pagecrawl_link").notNull().default(""),
    sourceKey: text("source_key").notNull().default("pagecrawl"),
    rfpTitle: text("rfp_title").notNull().default(""),
    rfpId: text("rfp_id").notNull().default(""),
    dueDate: text("due_date").notNull().default(""),
    summary: text("summary").notNull().default(""),
    diffLines: text("diff_lines").notNull().default(""),
    previousChangeType: text("previous_change_type").notNull().default("other"),
    previousNeedsReview: boolean("previous_needs_review").notNull().default(false),
    previousReviewStatus: text("previous_review_status").notNull().default("new"),
    previousIsImportant: boolean("previous_is_important").notNull().default(false),
    status: text("status").notNull().default("pending"), // pending | restored | soft_deleted
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByUserId: integer("resolved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("dismissed_records_ref_idx").on(table.refKind, table.refId),
    index("dismissed_records_user_status_idx").on(
      table.dismissedByUserId,
      table.status,
      table.expiresAt
    ),
    index("dismissed_records_status_expires_idx").on(table.status, table.expiresAt),
  ]
);
