import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { checkLoginRateLimit, clearLoginRateLimit } from "@/lib/auth-rate-limit";
import { authConfig } from "./auth.config";

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      name: "Admin Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email =
          typeof credentials?.email === "string" ? credentials.email.trim().toLowerCase() : "";
        const password = typeof credentials?.password === "string" ? credentials.password : "";

        if (!email || !password) return null;

        const rate = checkLoginRateLimit(email);
        if (!rate.allowed) {
          throw new Error(`Too many login attempts. Try again in ${rate.retryAfterSeconds ?? 60}s.`);
        }

        const db = getDb();
        const [user] = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.email, email))
          .limit(1);

        if (!user || !user.isActive || (user.role !== "admin" && user.role !== "member")) {
          return null;
        }

        const valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) {
          return null;
        }

        clearLoginRateLimit(email);
        return {
          id: String(user.id),
          email: user.email,
          role: user.role,
        };
      },
    }),
  ],
});
