import { describe, it, expect } from "vitest";
import {
  computeCanonicalRfpKey,
  diceSimilarity,
  levenshteinDistance,
  normalizeAgencyName,
  normalizeRfpNumber,
} from "@/lib/dedupe/normalize";
import { mergeMissingRfpFields, isRevisionOrSuffixMatch } from "@/lib/dedupe/service";
import { computeLineDiff } from "@/lib/pagecrawl/parsePayload";

describe("Part 3: Cross-Source Deduplication & Canonical Identity", () => {
  it("matches the same RFP from a PageCrawl page and from NC eVP by normalized agency + RFP number", () => {
    const agPc = normalizeAgencyName("Wake County Public Schools");
    const agEvp = normalizeAgencyName("Wake County Pub Sch");
    expect(agPc).toBe(agEvp);

    const k1 = computeCanonicalRfpKey(42, "RFP #2027-104", "Classroom Laptops", "2027-02-01");
    const k2 = computeCanonicalRfpKey(42, "2027-104", "Classroom Laptops (NC eVP)", "");
    expect(k1).toBe(k2);

    const merged = mergeMissingRfpFields(
      {
        title: "Classroom Laptops",
        rfpNumber: "RFP #2027-104",
        dueDate: "",
        status: "Open",
        description: "",
        detailUrl: "",
        documents: [],
        postedDate: "",
        fieldSources: { title: "pagecrawl" },
      },
      {
        sourceKey: "nc_evp",
        title: "Different Title Should Not Overwrite",
        dueDate: "2027-02-01",
        detailUrl: "https://evp.nc.gov/solicitations/details/?id=123",
        documents: [{ url: "https://evp.nc.gov/doc.pdf", label: "Doc", file_type: "pdf" }],
      }
    );
    expect(merged.title).toBeUndefined(); // non-empty title preserved
    expect(merged.dueDate).toBe("2027-02-01");
    expect(merged.detailUrl).toBe("https://evp.nc.gov/solicitations/details/?id=123");
    expect((merged.documents as Array<unknown>).length).toBe(1);
    expect((merged.fieldSources as Record<string, string>).dueDate).toBe("nc_evp");
  });

  it("keeps two different RFPs at one school with similar titles separate (never auto-merges on title alone) and never flags digit-only diffs", () => {
    const k1 = computeCanonicalRfpKey(10, "BID-2027-01", "Elementary School Roof Replacement", "2027-03-01");
    const k2 = computeCanonicalRfpKey(10, "BID-2027-02", "Elementary School Roof Replacement Phase 2", "2027-03-01");
    expect(k1).not.toBe(k2);
    expect(levenshteinDistance(normalizeRfpNumber("BID-2027-01"), normalizeRfpNumber("BID-2027-02"))).toBe(1);
    expect(isRevisionOrSuffixMatch(normalizeRfpNumber("BID 27-016"), normalizeRfpNumber("BID 27-017"))).toBeNull();
    expect(isRevisionOrSuffixMatch(normalizeRfpNumber("115C-PCC-016"), normalizeRfpNumber("115C-PCC-017"))).toBeNull();
    expect(isRevisionOrSuffixMatch(normalizeRfpNumber("274-2027-CM-P07"), normalizeRfpNumber("274-2027-CM-P07-2"))).toContain("Revision/suffix");
  });

  it("handles a renamed school via normalized agency & fuzzy similarity threshold", () => {
    const a = normalizeAgencyName("Kent ISD");
    const b = normalizeAgencyName("Kent Independent School District");
    expect(a).toBe(b);

    const sim = diceSimilarity(
      normalizeAgencyName("East Noble School Corp"),
      normalizeAgencyName("East Noble School Corporation")
    );
    expect(sim).toBeGreaterThanOrEqual(0.86);
  });

  it("treats a reordered table with the same listings as having zero added/removed lines", () => {
    const prev = "Header\nRFP 2027-01 Roof Repair | Due Jan 15\nRFP 2027-02 HVAC | Due Jan 20";
    const curr = "Header\nRFP 2027-02 HVAC | Due Jan 20\nRFP 2027-01 Roof Repair | Due Jan 15";
    const diff = computeLineDiff(prev, curr);
    expect(diff.added_lines).toHaveLength(0);
    expect(diff.removed_lines).toHaveLength(0);
  });

  it("keeps the same canonical key when due date is extended on a numbered RFP", () => {
    const kBefore = computeCanonicalRfpKey(7, "RFP/EUS 07-2627", "Medical Benefits", "January 8, 2027");
    const kAfter = computeCanonicalRfpKey(7, "RFP/EUS 07-2627", "Medical Benefits", "January 22, 2027");
    expect(kBefore).toBe(kAfter);
  });

  it("uses normalized title + due date when an RFP has no number", () => {
    const k1 = computeCanonicalRfpKey(9, "", "District-Wide Paving Services", "2027-04-10");
    const k2 = computeCanonicalRfpKey(9, "", "District Wide Paving Services!", "April 10, 2027");
    const k3 = computeCanonicalRfpKey(9, "", "District-Wide Paving Services", "2027-05-10");
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });
});
