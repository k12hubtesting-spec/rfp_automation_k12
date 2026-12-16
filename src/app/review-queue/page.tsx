import { AppShell } from "@/components/AppShell";
import { ChangesDashboard } from "@/components/ChangesDashboard";

export default function ReviewQueuePage() {
  return (
    <AppShell>
      <ChangesDashboard defaultNeedsReview title="Review Queue" />
    </AppShell>
  );
}
