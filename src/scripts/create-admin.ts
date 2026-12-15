import "dotenv/config";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { getDb, getPool, schema } from "@/db";

async function main() {
  const args = process.argv.slice(2);
  const email = args[0]?.trim().toLowerCase();
  const password = args[1];

  if (!email || !password) {
    console.error("Usage: npm run create-admin -- <email> <password>");
    process.exit(1);
  }

  if (password.length < 8) {
    console.error("Password must be at least 8 characters long.");
    process.exit(1);
  }

  const db = getDb();
  const passwordHash = await bcrypt.hash(password, 12);

  const [existing] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);

  if (existing) {
    await db
      .update(schema.users)
      .set({ passwordHash, role: "admin" })
      .where(eq(schema.users.id, existing.id));
    console.log(`[create-admin] Updated existing admin user: ${email}`);
  } else {
    await db.insert(schema.users).values({
      email,
      passwordHash,
      role: "admin",
    });
    console.log(`[create-admin] Created new admin user: ${email}`);
  }

  await getPool().end();
}

main().catch((err) => {
  console.error("[create-admin] Error:", err);
  process.exit(1);
});
