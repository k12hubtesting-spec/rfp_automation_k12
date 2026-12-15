import { describe, it, expect } from "vitest";
import { getPaginationPages } from "@/components/Pagination";
import { makeStore } from "@/store/store";
import { clearToasts, dismissToast, pushToast } from "@/store/slices/toastSlice";
import { resolveAssigneeNameForUser } from "@/lib/sheets/resolveAssignee";

describe("Pagination helper", () => {
  it("returns all pages when totalPages <= 7", () => {
    expect(getPaginationPages(1, 1)).toEqual([1]);
    expect(getPaginationPages(3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(getPaginationPages(7, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("inserts ellipses cleanly for large page counts so user can jump directly", () => {
    expect(getPaginationPages(1, 15)).toEqual([1, 2, "...", 15]);
    expect(getPaginationPages(9, 15)).toEqual([1, "...", 8, 9, 10, "...", 15]);
    expect(getPaginationPages(15, 15)).toEqual([1, "...", 14, 15]);
  });
});

describe("toastSlice", () => {
  it("pushes, caps at 5, dismisses, and clears notifications", () => {
    const store = makeStore();
    for (let i = 1; i <= 6; i++) {
      store.dispatch(pushToast({ variant: "success", message: `Toast ${i}` }));
    }
    expect(store.getState().toast.items).toHaveLength(5);
    expect(store.getState().toast.items[0].message).toBe("Toast 2");

    const firstId = store.getState().toast.items[0].id;
    store.dispatch(dismissToast(firstId));
    expect(store.getState().toast.items).toHaveLength(4);

    store.dispatch(clearToasts());
    expect(store.getState().toast.items).toHaveLength(0);
  });
});

describe("resolveAssigneeNameForUser", () => {
  const assignees = [
    { name: "daksh", tabName: "daksh", userId: null },
    { name: "vansh", tabName: "vansh", userId: 90 },
    { name: "priyansh", tabName: "priyansh", userId: null },
  ];

  it("matches by linked userId first, and falls back to email prefix or first name", () => {
    expect(
      resolveAssigneeNameForUser(assignees, { userId: 90, email: "other@example.com" })
    ).toBe("vansh");
    expect(
      resolveAssigneeNameForUser(assignees, { userId: 88, email: "priyansh.sprigstack@outlook.com" })
    ).toBe("priyansh");
    expect(
      resolveAssigneeNameForUser(assignees, { userId: 99, email: "x@example.com", firstName: "Daksh" })
    ).toBe("daksh");
    expect(
      resolveAssigneeNameForUser(assignees, { userId: 81, email: "heet.sprigstack@gmail.com" })
    ).toBeNull();
  });
});
