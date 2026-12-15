"use client";

import { SessionProvider } from "next-auth/react";
import { Provider } from "react-redux";
import { appStore } from "@/store/store";
import { Toaster } from "./Toaster";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider refetchOnWindowFocus={false} refetchWhenOffline={false}>
      <Provider store={appStore}>
        {children}
        <Toaster />
      </Provider>
    </SessionProvider>
  );
}
