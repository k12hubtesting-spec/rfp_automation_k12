import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userReducer, {
  clearUser,
  fetchCurrentUser,
  shouldAutoFetchCurrentUser,
} from "@/store/slices/userSlice";

function createTestStore() {
  return configureStore({
    reducer: {
      user: userReducer,
    },
  });
}

describe("frontend user bootstrap error handling", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("does not re-fetch /api/user/password in an infinite loop when API returns 500", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: "Database timeout" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      })
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const store = createTestStore();

    // Simulate multiple React effect passes like AppShell / Profile mount+re-renders
    for (let renderPass = 0; renderPass < 5; renderPass++) {
      const state = store.getState().user;
      if (shouldAutoFetchCurrentUser(state)) {
        await store.dispatch(fetchCurrentUser());
      }
      // Also verify direct non-forced dispatch is blocked after failure
      if (renderPass > 0) {
        await store.dispatch(fetchCurrentUser());
      }
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const userState = store.getState().user;
    expect(userState.loaded).toBe(false);
    expect(userState.loading).toBe(false);
    expect(userState.error).toBe("HTTP 500");
    expect(userState.errorStatus).toBe(500);
    expect(shouldAutoFetchCurrentUser(userState)).toBe(false);
  });

  it("records 401 status without looping and recovers on explicit force retry or clearUser", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            userId: 7,
            email: "member@example.com",
            role: "member",
            effectiveRole: "member",
            firstName: "Priyansh",
            middleName: "",
            lastName: "Savani",
            mustChangePassword: false,
            blockedPages: [],
            blockedActions: [],
            showOtherChanges: false,
            assigneeName: "Priyansh",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      );
    globalThis.fetch = fetchMock as typeof fetch;

    const store = createTestStore();

    // Pass 1 triggers fetch and fails with 401
    expect(shouldAutoFetchCurrentUser(store.getState().user)).toBe(true);
    await store.dispatch(fetchCurrentUser());
    expect(store.getState().user.errorStatus).toBe(401);
    expect(store.getState().user.error).toBe("HTTP 401");

    // Subsequent auto-check must NOT loop
    expect(shouldAutoFetchCurrentUser(store.getState().user)).toBe(false);
    await store.dispatch(fetchCurrentUser());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Explicit force retry succeeds and clears error state
    await store.dispatch(fetchCurrentUser({ force: true }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.getState().user.loaded).toBe(true);
    expect(store.getState().user.error).toBeNull();
    expect(store.getState().user.errorStatus).toBeNull();
    expect(store.getState().user.assigneeName).toBe("Priyansh");

    // Logout resets state so next login auto-fetches cleanly
    store.dispatch(clearUser());
    expect(shouldAutoFetchCurrentUser(store.getState().user)).toBe(true);
  });

  it("handles network rejection cleanly without re-triggering auto-fetch", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const store = createTestStore();
    if (shouldAutoFetchCurrentUser(store.getState().user)) {
      await store.dispatch(fetchCurrentUser());
    }
    expect(shouldAutoFetchCurrentUser(store.getState().user)).toBe(false);
    expect(store.getState().user.error).toBe("Failed to fetch");
    expect(store.getState().user.errorStatus).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
