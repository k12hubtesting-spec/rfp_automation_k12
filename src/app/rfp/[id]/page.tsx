import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import { auth } from "@/auth";
import { getDb, schema } from "@/db";
import { AppShell } from "@/components/AppShell";
import { ChangeDetail, ChangeDetailView } from "@/components/ChangeDetailDrawer";
import { connectionOrSharedScopeCondition, getAllowedConnectionIds } from "@/lib/api-auth";
import { lookupAssigneeNameForChange, lookupUserAssigneeName } from "@/lib/sheets/resolveAssignee";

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
  const [row] = await db
    .select({
      change: schema.rfpChanges,
      school: schema.schools,
      rfp: schema.rfps,
    })
    .from(schema.rfpChanges)
    .leftJoin(schema.schools, eq(schema.rfpChanges.schoolId, schema.schools.id))
    .leftJoin(schema.rfps, eq(schema.rfpChanges.rfpRowId, schema.rfps.id))
    .where(whereCond)
    .limit(1);

  if (!row) {
    notFound();
  }

  const { change, school, rfp } = row;
  const updateHistory = change.rfpRowId
    ? await db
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
    : [];

  const assigneeName = await lookupAssigneeNameForChange(change.id, change.rfpRowId);
  if (role === "member" && !change.needsReview) {
    const { assigneeName: memberAssignee, hasAssigneesConfigured } = await lookupUserAssigneeName({
      userId,
      email: rawUser?.email ?? "",
    });
    if (hasAssigneesConfigured) {
      if (
        !memberAssignee ||
        !assigneeName ||
        assigneeName.toLowerCase() !== memberAssignee.toLowerCase()
      ) {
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
    rfpDetails: change.rfpDetails ?? {},
    reviewStatus: (change.reviewStatus as "new" | "reviewed" | "flagged") || "new",
    adminCorrected: change.adminCorrected,
    notes: change.notes ?? "",
    rawDiff: change.rawDiff ?? {},
    aiSummary: change.aiSummary ?? "",
    aiPriorityScore: change.aiPriorityScore ?? null,
    updateHistory: updateHistory.map((h) => ({
      ...h,
      detectedAt: h.detectedAt instanceof Date ? h.detectedAt.toISOString() : String(h.detectedAt),
    })),
  };

  return (
    <AppShell>
      <div className="max-w-5xl mx-auto space-y-4 pb-12">
        <Link href="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-600 hover:underline">
          <ArrowLeft className="w-4 h-4" /> Back to Dashboard
        </Link>

        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden flex flex-col">
          <div className="px-6 py-4 border-b border-slate-200 bg-white">
            <h1 className="text-lg font-semibold text-slate-900">RFP Change Details</h1>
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
