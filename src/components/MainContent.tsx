"use client";

export function MainContent({
  isBlocked,
  children,
}: {
  isBlocked: boolean;
  children: React.ReactNode;
}) {
  return (
    <main className="app-main flex-1 min-w-0 p-4 md:p-6 max-w-[1440px] mx-auto">
      {isBlocked ? (
        <div className="p-6 bg-white border border-red-200 rounded-xl text-sm text-red-800">
          Access to this page is currently blocked by your workspace access policy.
        </div>
      ) : (
        children
      )}
    </main>
  );
}
