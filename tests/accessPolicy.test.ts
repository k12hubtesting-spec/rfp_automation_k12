import { describe, expect, it } from "vitest";
import {
  DEFAULT_ACCESS_POLICY,
  isActionBlocked,
  isApiBlocked,
  isFieldBlocked,
  isPageBlocked,
  stripBlockedFields,
  type AccessPolicyData,
} from "@/lib/accessPolicy";

describe("Access Policy & Block List Enforcement", () => {
  it("defaults to teamWideAccess=true and empty block lists", () => {
    expect(DEFAULT_ACCESS_POLICY).toEqual({
      teamWideAccess: true,
      blockedPages: [],
      blockedApis: [],
      blockedFields: [],
      blockedActions: [],
    });
  });

  it("enforces blocked pages, APIs, fields, and actions for members only", () => {
    const policy: AccessPolicyData = {
      teamWideAccess: true,
      blockedPages: ["/needs-review"],
      blockedApis: ["/api/admin/hidden"],
      blockedFields: ["confidence", "notes"],
      blockedActions: ["dismiss", "restore"],
    };

    expect(isPageBlocked("/needs-review", policy, "member")).toBe(true);
    expect(isPageBlocked("/review-queue", policy, "member")).toBe(true);
    expect(isPageBlocked("/manual-review", policy, "member")).toBe(true);
    expect(isPageBlocked("/needs-review", policy, "admin")).toBe(false);
    expect(isPageBlocked("/manual-review", policy, "admin")).toBe(false);

    const newRoutePolicy: AccessPolicyData = {
      ...policy,
      blockedPages: ["/crawl-errors", "/schools"],
    };
    expect(isPageBlocked("/crawl-errors", newRoutePolicy, "member")).toBe(true);
    expect(isPageBlocked("/portal-health", newRoutePolicy, "member")).toBe(true);
    expect(isPageBlocked("/errors", newRoutePolicy, "member")).toBe(true);
    expect(isPageBlocked("/portals/12", newRoutePolicy, "member")).toBe(true);
    expect(isPageBlocked("/schools/12", newRoutePolicy, "member")).toBe(true);

    const filteredPolicy: AccessPolicyData = {
      ...policy,
      blockedPages: ["/filtered-records"],
    };
    expect(isPageBlocked("/filtered-records", filteredPolicy, "member")).toBe(true);
    expect(isPageBlocked("/filtered-hidden", filteredPolicy, "member")).toBe(true);
    expect(isPageBlocked("/filtered", filteredPolicy, "member")).toBe(true);

    expect(isApiBlocked("/api/admin/hidden", policy, "member")).toBe(true);
    expect(isApiBlocked("/api/admin/hidden", policy, "admin")).toBe(false);

    expect(isActionBlocked("dismiss", policy, "member")).toBe(true);
    expect(isActionBlocked("dismiss", policy, "admin")).toBe(false);

    expect(isFieldBlocked("confidence", policy, "member")).toBe(true);
    expect(isFieldBlocked("confidence", policy, "admin")).toBe(false);

    const sample = {
      id: 1,
      rfpTitle: "Boiler Replacement",
      confidence: 0.92,
      notes: "Internal note",
      nested: [{ confidence: 0.5, ok: true }],
    };

    const strippedMember = stripBlockedFields(sample, policy, "member");
    expect(strippedMember).toEqual({
      id: 1,
      rfpTitle: "Boiler Replacement",
      nested: [{ ok: true }],
    });

    const unstrippedAdmin = stripBlockedFields(sample, policy, "admin");
    expect(unstrippedAdmin).toEqual(sample);
  });
});
