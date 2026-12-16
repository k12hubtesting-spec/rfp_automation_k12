"use client";

import { SessionProvider } from "next-auth/react";
import { SkeletonTheme } from "react-loading-skeleton";
import { Provider } from "react-redux";
import { appStore } from "@/store/store";
import { Toaster } from "./Toaster";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider refetchOnWindowFocus={false} refetchWhenOffline={false}>
      <Provider store={appStore}>
        <SkeletonTheme baseColor="#e2e8f0" highlightColor="#f8fafc" borderRadius={8}>
          {children}
          <Toaster />
        </SkeletonTheme>
      </Provider>
    </SessionProvider>
  );
}
