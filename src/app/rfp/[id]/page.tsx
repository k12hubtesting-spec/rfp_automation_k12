import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import { auth } from "@/auth";
import { getDb, schema } from "@/db";
import { AppShell } from "@/components/AppShell";
import { ChangeDetail, ChangeDetailView } from "@/components/ChangeDetailDrawer";
import { connectionOrSharedScopeCondition, getAllowedConnectionIds } from "@/lib/api-auth";
import { trimRfpDetailsText, trimRawDiffContext } from "@/lib/pagecrawl/trimDiffContext";
import {
  isChangeAssignedToUser,
  lookupAssigneeNameForChange,
  lookupUserAssigneeName,
} from "@/lib/sheets/resolveAssignee";

export const dynamic = "force-dynamic";

export default async function RfpDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await auth();
  const rawUser = session?.user as { id?: string; email?: string; role?: string } | undefined;
  const userId = Number(rawUser?.id);
  const role = rawUser?.role;

  if (!session?.user || !Number.isInteger(userId) || userId <= 0 || (role !== "admin" && role !== "member")) {
    redirect("/login");
  }

  const { id } = await params;
  const changeId = Number(id);
  if (!Number.isInteger(changeId) || changeId <= 0) {
    notFound();
  }

  const allowedIds = await getAllowedConnectionIds({
    userId,
    email: rawUser?.email ?? "",
    role,
  });
  const scopeCond = connectionOrSharedScopeCondition(schema.rfpChanges.connectionId, allowedIds);
  const whereCond = scopeCond
    ? and(eq(schema.rfpChanges.id, changeId), scopeCond)
    : eq(schema.rfpChanges.id, changeId);

  const db = getDb();
  const selectFields = {
    change: schema.rfpChanges,
    school: {
      id: schema.schools.id,
      name: schema.schools.name,
      pageUrl: schema.schools.pageUrl,
      pagecrawlLink: schema.schools.pagecrawlLink,
    },
    rfp: {
      id: schema.rfps.id,
      detailUrl: schema.rfps.detailUrl,
      documents: schema.rfps.documents,
      linksFound: schema.rfps.linksFound,
      status: schema.rfps.status,
      agency: schema.rfps.agency,
      postedDate: schema.rfps.postedDate,
      sourceNotice: schema.rfps.sourceNotice,
      sourcePageUrl: schema.rfps.sourcePageUrl,
    },
  };

  let [row] = await db
    .select(selectFields)
    .from(schema.rfpChanges)
    .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
    .where(whereCond)
    .limit(1);

  if (!row && scopeCond && role === "member") {
    const [unscopedRow] = await db
      .select(selectFields)
      .from(schema.rfpChanges)
      .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
      .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
      .where(eq(schema.rfpChanges.id, changeId))
      .limit(1);
    if (
      unscopedRow &&
      (await isChangeAssignedToUser({
        changeId,
        rfpRowId: unscopedRow.change.rfpRowId,
        userId,
        email: rawUser?.email ?? "",
      }))
    ) {
      row = unscopedRow;
    }
  }

  if (!row) {
    notFound();
  }

  const { change, school, rfp } = row;
  const [updateHistory, assigneeName, memberAssigneeInfo, assignedDirectMatch] = await Promise.all([
    change.rfpRowId
      ? db
        .select({
          id: schema.rfpChanges.id,
          detectedAt: schema.rfpChanges.detectedAt,
          changeType: schema.rfpChanges.changeType,
          oldValue: schema.rfpChanges.oldValue,
          newValue: schema.rfpChanges.newValue,
          dueDate: schema.rfpChanges.dueDate,
          summary: schema.rfpChanges.summary,
          sourceNotice: schema.rfpChanges.sourceNotice,
        })
        .from(schema.rfpChanges)
        .where(eq(schema.rfpChanges.rfpRowId, change.rfpRowId))
        .orderBy(asc(schema.rfpChanges.detectedAt), asc(schema.rfpChanges.id))
      : Promise.resolve([]),
    lookupAssigneeNameForChange(change.id, change.rfpRowId),
    role === "member" && !change.needsReview
      ? lookupUserAssigneeName({
        userId,
        email: rawUser?.email ?? "",
      })
      : Promise.resolve(null),
    role === "member" && !change.needsReview
      ? isChangeAssignedToUser({
        changeId: change.id,
        rfpRowId: change.rfpRowId,
        userId,
        email: rawUser?.email ?? "",
      })
      : Promise.resolve(false),
  ]);
  if (role === "member" && !change.needsReview && memberAssigneeInfo) {
    const { assigneeName: memberAssignee, hasAssigneesConfigured } = memberAssigneeInfo;
    if (hasAssigneesConfigured) {
      const nameMatches = Boolean(
        memberAssignee &&
          assigneeName &&
          assigneeName.toLowerCase() === memberAssignee.toLowerCase()
      );
      if (!nameMatches && !assignedDirectMatch) {
        notFound();
      }
    }
  }

  const initialDetail: ChangeDetail = {
    id: change.id,
    schoolName: school?.name ?? change.agencyName ?? "Direct Source",
    schoolUrl: school?.pageUrl || rfp?.sourcePageUrl || "",
    pagecrawlLink: school?.pagecrawlLink ?? "",
    sourceKey: change.sourceKey,
    agencyName: change.agencyName || rfp?.agency || school?.name || "",
    postedDate: change.postedDate || rfp?.postedDate || "",
    rfpStatus: rfp?.status ?? "",
    sourceNotice: change.sourceNotice || rfp?.sourceNotice || "",
    assigneeName,
    detectedAt: change.detectedAt instanceof Date ? change.detectedAt.toISOString() : String(change.detectedAt),
    changeType: change.changeType,
    rfpTitle: change.rfpTitle,
    rfpId: change.rfpId,
    dueDate: change.dueDate,
    oldValue: change.oldValue,
    newValue: change.newValue,
    summary: change.summary,
    confidence: change.confidence,
    needsReview: change.needsReview,
    isImportant: change.isImportant,
    tags: change.tags ?? [],
    linksUnavailable: change.linksUnavailable,
    detailUrl: rfp?.detailUrl ?? "",
    documents: rfp?.documents ?? [],
    rfpDetails: trimRfpDetailsText(change.rfpDetails ?? {}),
    reviewStatus: (change.reviewStatus as "new" | "reviewed" | "flagged") || "new",
    adminCorrected: change.adminCorrected,
    notes: change.notes ?? "",
    rawDiff: trimRawDiffContext(change.rawDiff ?? {}),
    aiSummary: change.aiSummary ?? "",
    aiPriorityScore: change.aiPriorityScore ?? null,
    updateHistory: updateHistory.map((h) => ({
      ...h,
      detectedAt: h.detectedAt instanceof Date ? h.detectedAt.toISOString() : String(h.detectedAt),
    })),
  };

  return (
    <AppShell>
        <div className="max-w-5xl mx-auto space-y-5 pb-12">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-2xs"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to New RFPs
            </Link>
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-mono font-medium text-slate-600">
              Record #{change.id}
            </span>
          </div>

              <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm overflow-hidden flex flex-col">
                <div className="px-6 py-4 border-b border-slate-200/80 bg-gradient-to-r from-slate-50/90 via-white to-sky-50/40">
                  <h1 className="text-lg font-bold tracking-tight text-slate-900">RFP Change Details</h1>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Full solicitation links, documents, history, and quick status controls.
                  </p>
                </div>
                <ChangeDetailView
                  changeId={change.id}
                  initialDetail={initialDetail}
                  showRawIso={false}
                />
              </div>
            </div>
          </AppShell>
          );
}
