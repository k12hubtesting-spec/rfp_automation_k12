---
description: Shared UI layout, segmented pill tabs, debounced SearchInput, Skeletons, and Pagination rules for all pages in RFP Monitor.
---

# UI Consistency Rules (RFP Central)

When creating or updating any Next.js page or module in `src/`:

1. **Page Header**: Always use `<PageHeader />` (`src/components/PageHeader.tsx`) with icon, title, count/role badge, subtitle, and `rounded-xl` action buttons.
2. **Tabs**: Always use the shared segmented light-slate pill switcher (`inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100/90 p-1 gap-0.5`) with active white pill (`bg-white text-slate-900 shadow-xs font-semibold`) and inactive (`text-slate-600 hover:text-slate-900`). Never invent separate dark pill or underline tab bars.
3. **Search Bar**: Always place `<SearchInput />` (`src/components/SearchInput.tsx`) + `useDebouncedSearch` on the right side of the same filter bar row (`bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-xs flex flex-wrap items-center justify-between gap-3`) with `className="flex-1 min-w-[230px] max-w-md"` and `inputClassName="rounded-xl"`.
4. **Loading Skeletons**: Always use the matching shared skeleton components from `src/components/Skeletons.tsx` (`FilterBarSkeleton`, `FilteredCardsSkeleton`, `TableRowsSkeleton`, `StatsRowSkeleton`, `PaginationSkeleton`).
5. **Card & Pagination**: Place `<Pagination />` (`25` items per page max, `loading={loading}`) inside the bottom of the main `bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden` container.
