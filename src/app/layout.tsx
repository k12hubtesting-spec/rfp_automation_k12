import type { Metadata } from "next";
import { Providers } from "@/components/Providers";
import "react-loading-skeleton/dist/skeleton.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "RFP Central",
  description: "School and district procurement solicitation hub for K-12 RFP tracking",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
