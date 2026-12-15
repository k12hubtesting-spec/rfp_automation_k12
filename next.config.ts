import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  serverExternalPackages: ["pg", "pg-boss", "bcryptjs", "googleapis", "@anthropic-ai/sdk", "imapflow", "mailparser"],
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
};

export default nextConfig;
