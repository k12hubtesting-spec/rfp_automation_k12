import { AppShell } from "@/components/AppShell";
import { ChangesDashboard } from "@/components/ChangesDashboard";

export default function ManualReviewPage() {
  return (
    <AppShell>
      <ChangesDashboard defaultNeedsReview title="Manual Review" />
    </AppShell>
  );
}
