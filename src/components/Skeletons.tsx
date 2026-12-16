"use client";

import Skeleton from "react-loading-skeleton";
import type { AdminTab } from "./admin/types";

export function StatsRowSkeleton({ count = 5 }: { count?: number }) {
  const colsCls =
    count === 6
      ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6"
      : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-5";

  return (
    <div className={`grid ${colsCls} gap-3`}>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="p-3.5 rounded-2xl bg-white border border-slate-200/90 shadow-2xs space-y-2"
        >
          <Skeleton width="60%" height={11} />
          <Skeleton width="35%" height={24} />
        </div>
      ))}
    </div>
  );
}

export function FilterBarSkeleton({
  showSecondaryRow = false,
  pillTabs = false,
}: {
  showSecondaryRow?: boolean;
  pillTabs?: boolean;
}) {
  return (
    <div className="bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {pillTabs ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {Array.from({ length: 5 }).map((_, idx) => (
              <Skeleton key={idx} width={idx === 0 ? 64 : 88} height={30} borderRadius={8} />
            ))}
          </div>
        ) : (
          <div className="flex-1 min-w-[220px]">
            <Skeleton height={36} borderRadius={8} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {pillTabs ? (
            <>
              <Skeleton width={220} height={36} borderRadius={8} />
              <Skeleton width={130} height={36} borderRadius={8} />
            </>
          ) : (
            <>
              <Skeleton width={135} height={36} borderRadius={8} />
              <Skeleton width={115} height={36} borderRadius={8} />
              <Skeleton width={145} height={36} borderRadius={8} />
              <Skeleton width={120} height={36} borderRadius={8} />
            </>
          )}
        </div>
      </div>
      {showSecondaryRow && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <Skeleton width={260} height={16} />
          <div className="flex items-center gap-2">
            <Skeleton width={140} height={32} borderRadius={8} />
            <Skeleton width={140} height={32} borderRadius={8} />
          </div>
        </div>
      )}
    </div>
  );
}

export function PaginationSkeleton() {
  return (
    <div className="px-4 py-3 border-t border-slate-200/80 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
      <Skeleton width={155} height={14} />
      <div className="flex items-center gap-1.5">
        <Skeleton width={64} height={32} borderRadius={8} />
        <Skeleton width={32} height={32} borderRadius={8} />
        <Skeleton width={32} height={32} borderRadius={8} />
        <Skeleton width={32} height={32} borderRadius={8} />
        <Skeleton width={64} height={32} borderRadius={8} />
      </div>
    </div>
  );
}

export function TableRowsSkeleton({
  cols = 6,
  rows = 8,
  hasCheckboxCol = false,
}: {
  cols?: number;
  rows?: number;
  hasCheckboxCol?: boolean;
}) {
  const titleColIdx = hasCheckboxCol ? 1 : 0;
  return (
    <>
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <tr key={rowIdx}>
          {Array.from({ length: cols }).map((__, colIdx) => {
            if (hasCheckboxCol && colIdx === 0) {
              return (
                <td key={colIdx} className="px-3 py-3.5 w-8">
                  <Skeleton width={16} height={16} borderRadius={4} />
                </td>
              );
            }
            const pillColIdx = hasCheckboxCol ? 2 : 1;
            return (
              <td key={colIdx} className="px-4 py-3.5">
                {colIdx === titleColIdx ? (
                  <div className="space-y-1.5">
                    <Skeleton width="65%" height={14} />
                    <Skeleton width="85%" height={10} />
                  </div>
                ) : (
                  <Skeleton
                    width={colIdx === cols - 1 ? 96 : colIdx === pillColIdx ? 76 : "72%"}
                    height={colIdx === pillColIdx ? 20 : 14}
                    borderRadius={colIdx === pillColIdx ? 999 : 6}
                  />
                )}
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}

export function FilteredCardsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="divide-y divide-slate-200/80">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-2 flex-1 min-w-[240px]">
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton width={180} height={16} />
                <Skeleton width={70} height={20} borderRadius={999} />
                <Skeleton width={95} height={20} borderRadius={999} />
                <Skeleton width={65} height={20} borderRadius={999} />
              </div>
              <Skeleton width="55%" height={14} />
              <div className="flex items-center gap-3">
                <Skeleton width={120} height={12} />
                <Skeleton width={90} height={12} />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Skeleton width={88} height={32} borderRadius={8} />
              <Skeleton width={104} height={32} borderRadius={8} />
            </div>
          </div>
          <Skeleton width="70%" height={13} />
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
            <Skeleton count={2} height={12} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SchoolDetailSkeleton() {
  return (
    <div className="space-y-5">
      <div className="bg-white p-6 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 flex-1 min-w-[240px]">
          <Skeleton width={44} height={44} borderRadius={14} />
          <div className="space-y-2 flex-1">
            <Skeleton width="50%" height={24} />
            <div className="flex gap-2">
              <Skeleton width={150} height={28} borderRadius={8} />
              <Skeleton width={135} height={28} borderRadius={8} />
            </div>
          </div>
        </div>
        <div className="flex gap-3">
          <Skeleton width={96} height={58} borderRadius={12} />
          <Skeleton width={96} height={58} borderRadius={12} />
        </div>
      </div>

      {[1, 2].map((section) => (
        <div
          key={section}
          className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/70">
            <Skeleton width={210} height={16} />
          </div>
          <div className="divide-y divide-slate-200/80">
            {[1, 2, 3].map((row) => (
              <div key={row} className="p-4 space-y-2">
                <div className="flex justify-between gap-4">
                  <Skeleton width="55%" height={16} />
                  <Skeleton width={80} height={22} borderRadius={8} />
                </div>
                <Skeleton width="35%" height={12} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ProfileSkeleton() {
  return (
    <div className="space-y-5">
      <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Skeleton width={56} height={56} borderRadius={16} />
          <div className="space-y-2">
            <Skeleton width={180} height={18} />
            <Skeleton width={220} height={13} />
          </div>
        </div>
        <Skeleton width={100} height={26} borderRadius={999} />
      </div>

      {[1, 2].map((card) => (
        <div
          key={card}
          className="bg-white p-6 rounded-2xl border border-slate-200/90 shadow-xs space-y-4"
        >
          <Skeleton width={170} height={18} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Skeleton height={40} borderRadius={12} />
            <Skeleton height={40} borderRadius={12} />
            <Skeleton height={40} borderRadius={12} />
            <Skeleton height={40} borderRadius={12} />
          </div>
          <Skeleton width={130} height={36} borderRadius={12} />
        </div>
      ))}
    </div>
  );
}

export function ChangeDetailSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-5">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200/80">
        <div className="space-y-2 flex-1">
          <div className="flex items-center gap-2">
            <Skeleton width={64} height={14} />
            <Skeleton width={84} height={20} borderRadius={999} />
            <Skeleton width={96} height={20} borderRadius={999} />
          </div>
          <Skeleton width="68%" height={24} />
          <Skeleton width={170} height={14} />
        </div>
        <Skeleton width={188} height={36} borderRadius={12} />
      </div>

      <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200/80 flex items-center justify-between gap-3">
        <div className="space-y-1.5 flex-1">
          <Skeleton width={130} height={14} />
          <Skeleton width="75%" height={12} />
        </div>
        <Skeleton width={96} height={32} borderRadius={8} />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50/80 p-4 rounded-2xl border border-slate-200/90">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="space-y-1.5">
            <Skeleton width={68} height={11} />
            <Skeleton width={115} height={15} />
          </div>
        ))}
      </div>

      <div className="p-4 rounded-2xl border border-slate-200/90 bg-white space-y-2.5">
        <Skeleton width={80} height={12} />
        <Skeleton width="75%" height={18} />
        <div className="pt-2">
          <Skeleton count={3} height={13} />
        </div>
      </div>
    </div>
  );
}

export function SettingsContentSkeleton({ tab = "jobs" }: { tab?: AdminTab }) {
  if (tab === "assignments") {
    return (
      <div className="space-y-4">
        <StatsRowSkeleton count={5} />
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Skeleton width={175} height={20} />
            <Skeleton width={210} height={32} borderRadius={10} />
            <Skeleton width={105} height={32} borderRadius={10} />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton width={96} height={32} borderRadius={10} />
            <Skeleton width={120} height={32} borderRadius={10} />
            <Skeleton width={92} height={32} borderRadius={10} />
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200/80 bg-slate-50/70">
            <Skeleton width={170} height={14} />
          </div>
          <table className="w-full">
            <tbody className="divide-y divide-slate-200">
              <TableRowsSkeleton cols={6} rows={3} />
            </tbody>
          </table>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200/80 bg-slate-50/70">
            <Skeleton width={140} height={14} />
          </div>
          <table className="w-full">
            <tbody className="divide-y divide-slate-200">
              <TableRowsSkeleton cols={7} rows={6} />
            </tbody>
          </table>
          <PaginationSkeleton />
        </div>
      </div>
    );
  }

  if (tab === "connections" || tab === "mailboxes") {
    const fieldCount = tab === "mailboxes" ? 9 : 6;
    return (
      <div className="space-y-5">
        <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-3">
          <Skeleton width={210} height={16} />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {Array.from({ length: fieldCount }).map((_, idx) => (
              <Skeleton key={idx} height={38} borderRadius={10} />
            ))}
          </div>
          <Skeleton width={145} height={36} borderRadius={10} />
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200/80 flex items-center justify-between">
            <Skeleton width={190} height={16} />
            <Skeleton width={260} height={12} />
          </div>
          <div className="divide-y divide-slate-200">
            {[1, 2].map((row) => (
              <div key={row} className="p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Skeleton width={280} height={16} />
                  <div className="flex gap-2">
                    <Skeleton width={105} height={28} borderRadius={8} />
                    <Skeleton width={90} height={28} borderRadius={8} />
                  </div>
                </div>
                <Skeleton width="65%" height={12} />
                <Skeleton width="45%" height={12} />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (tab === "sources") {
    return (
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/70">
          <Skeleton width={160} height={16} />
        </div>
        <div className="divide-y divide-slate-200">
          {[1, 2, 3].map((row) => (
            <div key={row} className="p-4 flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-2 flex-1 min-w-[240px]">
                <div className="flex items-center gap-2">
                  <Skeleton width={160} height={16} />
                  <Skeleton width={64} height={20} borderRadius={6} />
                  <Skeleton width={52} height={20} borderRadius={999} />
                </div>
                <Skeleton width="55%" height={12} />
              </div>
              <Skeleton width={92} height={32} borderRadius={10} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (tab === "users") {
    return (
      <div className="space-y-5">
        <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-4">
          <div className="flex items-center gap-2.5">
            <Skeleton width={32} height={32} borderRadius={8} />
            <div className="space-y-1">
              <Skeleton width={140} height={15} />
              <Skeleton width={230} height={12} />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <Skeleton height={38} borderRadius={10} />
            <Skeleton height={38} borderRadius={10} />
            <Skeleton height={38} borderRadius={10} />
            <Skeleton height={38} borderRadius={10} />
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <table className="w-full">
            <tbody className="divide-y divide-slate-200">
              <TableRowsSkeleton cols={5} rows={5} />
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (tab === "access") {
    return (
      <div className="space-y-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-1.5">
              <Skeleton width={190} height={18} />
              <Skeleton width={340} height={12} />
            </div>
            <Skeleton width={135} height={20} />
          </div>
          <Skeleton width={380} height={18} />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Skeleton height={54} borderRadius={10} />
            <Skeleton height={54} borderRadius={10} />
            <Skeleton height={54} borderRadius={10} />
            <Skeleton height={54} borderRadius={10} />
          </div>
          <Skeleton width={150} height={36} borderRadius={10} />
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200/90 shadow-xs space-y-2.5">
          <Skeleton width={200} height={16} />
          <Skeleton count={3} height={24} />
        </div>
      </div>
    );
  }

  // Default: "jobs" (Jobs & Sync)
  return (
    <div className="space-y-4">
      {[1, 2].map((card) => (
        <div
          key={card}
          className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-2 flex-1 min-w-[240px]">
              <Skeleton width={280} height={16} />
              <Skeleton width="72%" height={12} />
              <Skeleton width="48%" height={12} />
            </div>
            <Skeleton width={104} height={34} borderRadius={10} />
          </div>
        </div>
      ))}

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <Skeleton width={220} height={16} />
          <Skeleton width={110} height={30} borderRadius={10} />
        </div>
        <StatsRowSkeleton count={5} />
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200/80">
          <Skeleton width={180} height={16} />
        </div>
        <table className="w-full">
          <tbody className="divide-y divide-slate-200">
            <TableRowsSkeleton cols={5} rows={4} />
          </tbody>
        </table>
      </div>
    </div>
  );
}
