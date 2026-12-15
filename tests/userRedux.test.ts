import { describe, it, expect, vi, afterEach } from "vitest";
import { makeStore } from "@/store/store";
import {
  clearUser,
  fetchCurrentUser,
  formatUserDisplay,
  setMustChangePassword,
  setShowOtherChangesPref,
  updateUserProfile,
} from "@/store/slices/userSlice";

describe("userSlice & Redux caching", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches /api/user/password once and skips duplicate calls once loaded unless forced", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        userId: 7,
        email: "vansh@example.com",
        role: "member",
        effectiveRole: "member",
        firstName: "Vansh",
        middleName: "",
        lastName: "Patel",
        mustChangePassword: false,
        blockedPages: [],
        blockedActions: [],
        showOtherChanges: true,
        assigneeName: "Vansh",
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const store = makeStore();
    await store.dispatch(fetchCurrentUser());
    await store.dispatch(fetchCurrentUser());
    await store.dispatch(fetchCurrentUser());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const state = store.getState().user;
    expect(state.loaded).toBe(true);
    expect(state.role).toBe("member");
    expect(state.assigneeName).toBe("Vansh");
    expect(state.showOtherChanges).toBe(true);
    expect(formatUserDisplay(state)).toEqual({
      fullName: "Vansh Patel",
      displayEmail: "vansh@example.com",
      displayName: "Vansh Patel",
      initials: "VP",
    });

    await store.dispatch(fetchCurrentUser({ force: true }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("updates profile, password flag, preference, and clears on logout without extra API calls", async () => {
    const store = makeStore();
    store.dispatch(
      updateUserProfile({
        email: "heet@example.com",
        role: "admin",
        firstName: "Heet",
        middleName: "R",
        lastName: "Shah",
      })
    );
    expect(store.getState().user.loaded).toBe(true);
    expect(store.getState().user.role).toBe("admin");
    expect(formatUserDisplay(store.getState().user).displayName).toBe("Heet R Shah");

    store.dispatch(setMustChangePassword(true));
    expect(store.getState().user.mustChangePassword).toBe(true);
    store.dispatch(setMustChangePassword(false));
    expect(store.getState().user.mustChangePassword).toBe(false);

    store.dispatch(setShowOtherChangesPref(true));
    expect(store.getState().user.showOtherChanges).toBe(true);

    store.dispatch(clearUser());
    expect(store.getState().user.loaded).toBe(false);
    expect(store.getState().user.email).toBe("");
    expect(store.getState().user.role).toBe("member");
  });
});
