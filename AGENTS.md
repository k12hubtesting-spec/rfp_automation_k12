# Workspace UI Consistency Rulebook

All pages and new modules in `rfp_automation_k12` MUST follow the exact shared UI layout, filter tabs, search input, skeletons, and pagination design used across **All Schools**, **Crawl Errors**, **Filtered-Out Records**, and **Settings**:

1. **Page Header (`PageHeader`)**
   - Always render `<PageHeader icon={...} title="..." badge={...} subtitle="..." actions={...} />` from `src/components/PageHeader.tsx`.
   - Top-right `actions` use `bg-white border border-slate-200 rounded-xl shadow-2xs hover:bg-slate-50 text-xs font-medium text-slate-700` buttons (e.g. `Refresh`).

2. **Filter Bar (Segmented Pill Tabs + SearchInput)**
   - Initial loading state MUST render `<FilterBarSkeleton pillTabs />` from `src/components/Skeletons.tsx` (never ad-hoc inline `<Skeleton>` blocks).
   - Container: `bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-center justify-between gap-3`.
   - Segmented Pill Tabs container: `inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100/90 p-1 gap-0.5`.
   - Individual Tab buttons: `px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-all`, where:
     - Active: `bg-white text-slate-900 shadow-xs font-semibold` (white pill inside light slate track — never dark/black full buttons).
     - Inactive: `text-slate-600 hover:text-slate-900`.
   - Search box sits on the right side of the **same** flex filter bar row alongside any optional `<select>` filter (`h-9 ... rounded-xl text-xs`), using the shared debounced `<SearchInput />` (`src/components/SearchInput.tsx`) + `useDebouncedSearch` (`src/lib/useDebouncedSearch.ts`) with `className="flex-1 min-w-[230px] max-w-md"` and `inputClassName="rounded-xl"`.

3. **Content Card, Skeletons & Pagination**
   - Wrap the main table/card list and `<Pagination />` together inside `bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden`.
   - Use shared skeletons from `src/components/Skeletons.tsx` matching the content shape (`TableRowsSkeleton`, `FilteredCardsSkeleton`, `StatsRowSkeleton`, `PaginationSkeleton`).
   - Pagination MUST be capped at **25 rows per page** and rendered with `<Pagination loading={loading} ... />` inside the bottom of the main white card.

4. **Shared Modals, Drawers & Client Imports**
   - Reuse `<ChangeDetailDrawer />` with `showRawIso` passed explicitly for inspection/decision drawers.
   - Never import server-only modules (`@/db`, `pg`, `fs`, `src/lib/workspace/urlScope.ts`) inside `"use client"` components; keep client-safe helpers in `src/lib/workspace/labels.ts`.
