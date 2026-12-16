import { AppShell } from "@/components/AppShell";
import { FilteredReportsClient } from "@/components/FilteredReportsClient";

export default function FilteredHiddenPage() {
  return (
    <AppShell>
      <FilteredReportsClient />
    </AppShell>
  );
}
