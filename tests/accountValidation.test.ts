import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { validatePasswordComplexity, validateProfileFields } from "@/lib/validation/account";

const { mockSelectLimit, mockUpdateWhere } = vi.hoisted(() => ({
  mockSelectLimit: vi.fn(),
  mockUpdateWhere: vi.fn(),
}));

vi.mock("@/lib/api-auth", () => ({
  requireSessionApi: async () => ({
    ok: true,
    user: { userId: 12, email: "member@example.com", role: "member" as const },
  }),
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: mockSelectLimit,
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: mockUpdateWhere,
      }),
    }),
  }),
  schema: { users: { id: "id" } },
}));

import { PATCH as patchProfile } from "@/app/api/user/profile/route";
import { POST as postPassword } from "@/app/api/user/password/route";

describe("Account Validation (Profile & Password Policy)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enforces min 8 characters, 1 uppercase letter, and 1 special character", () => {
    expect(validatePasswordComplexity("Ab1!").valid).toBe(false);
    expect(validatePasswordComplexity("lowercase123!").valid).toBe(false);
    expect(validatePasswordComplexity("NoSpecial123").valid).toBe(false);
    expect(validatePasswordComplexity("ValidPass!9").valid).toBe(true);
    expect(validatePasswordComplexity("Admin@2026").checks).toEqual({
      minLength: true,
      hasUppercase: true,
      hasSpecialChar: true,
    });
  });

  it("rejects empty firstName or lastName in profile validation", () => {
    const emptyRes = validateProfileFields({ firstName: "   ", middleName: "", lastName: "" });
    expect(emptyRes.valid).toBe(false);
    expect(emptyRes.errors.firstName).toBe("First name is required.");
    expect(emptyRes.errors.lastName).toBe("Last name is required.");

    const validRes = validateProfileFields({ firstName: " Heet ", middleName: "", lastName: " Shah " });
    expect(validRes.valid).toBe(true);
    expect(validRes.trimmed).toEqual({ firstName: "Heet", middleName: "", lastName: "Shah" });
  });

  it("returns 400 on PATCH /api/user/profile when firstName or lastName is empty", async () => {
    const req = new NextRequest("http://localhost:3000/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ firstName: "   ", middleName: "", lastName: "Shah" }),
    });
    const res = await patchProfile(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("First name");
  });

  it("returns 400 on POST /api/user/password when password lacks uppercase, special char, or length", async () => {
    for (const badPw of ["short!A", "lowercase1!", "NoSpecial123"]) {
      const req = new NextRequest("http://localhost:3000/api/user/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: "OldPassword!1", newPassword: badPw }),
      });
      const res = await postPassword(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("uppercase");
    }
  });

  it("rejects password update when currentPassword does not match user's actual password", async () => {
    const actualHash = await bcrypt.hash("ActualPass!2026", 4);
    mockSelectLimit.mockResolvedValueOnce([{ id: 12, passwordHash: actualHash }]);

    const req = new NextRequest("http://localhost:3000/api/user/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currentPassword: "WrongPassword!1",
        newPassword: "NewValidPass!9",
      }),
    });
    const res = await postPassword(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.field).toBe("currentPassword");
    expect(json.error).toContain("Current password does not match");
    expect(mockUpdateWhere).not.toHaveBeenCalled();
  });

  it("updates password when currentPassword matches actual password and policy is met", async () => {
    const actualHash = await bcrypt.hash("ActualPass!2026", 4);
    mockSelectLimit.mockResolvedValueOnce([{ id: 12, passwordHash: actualHash }]);
    mockUpdateWhere.mockResolvedValueOnce([]);

    const req = new NextRequest("http://localhost:3000/api/user/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currentPassword: "ActualPass!2026",
        newPassword: "NewValidPass!9",
      }),
    });
    const res = await postPassword(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(mockUpdateWhere).toHaveBeenCalledTimes(1);
  });
});
