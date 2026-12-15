import { AppShell } from "@/components/AppShell";
import { ChangesDashboard } from "@/components/ChangesDashboard";

export default function NeedsReviewPage() {
  return (
    <AppShell>
      <ChangesDashboard defaultNeedsReview title="Needs Review" />
    </AppShell>
  );
}
