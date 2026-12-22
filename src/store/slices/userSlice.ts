import { createAsyncThunk, createSlice, type PayloadAction } from "@reduxjs/toolkit";

export interface UserState {
  userId: number | null;
  email: string;
  role: "admin" | "member";
  effectiveRole: "admin" | "member";
  firstName: string;
  middleName: string;
  lastName: string;
  mustChangePassword: boolean;
  blockedPages: string[];
  blockedActions: string[];
  showOtherChanges: boolean;
  assigneeName: string | null;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  errorStatus: number | null;
}

export const initialUserState: UserState = {
  userId: null,
  email: "",
  role: "member",
  effectiveRole: "member",
  firstName: "",
  middleName: "",
  lastName: "",
  mustChangePassword: false,
  blockedPages: [],
  blockedActions: [],
  showOtherChanges: false,
  assigneeName: null,
  loaded: false,
  loading: false,
  error: null,
  errorStatus: null,
};

export interface UserBootstrapPayload {
  userId?: number | null;
  email?: string;
  role?: "admin" | "member";
  effectiveRole?: "admin" | "member";
  firstName?: string;
  middleName?: string;
  lastName?: string;
  mustChangePassword?: boolean;
  blockedPages?: string[];
  blockedActions?: string[];
  showOtherChanges?: boolean;
  assigneeName?: string | null;
}

export interface FetchCurrentUserReject {
  message: string;
  status: number | null;
}

/**
 * Shared guard for effects that auto-bootstrap the signed-in user once.
 * Stops automatic retries once `error` is populated so failed `/api/user/password`
 * calls do not trigger an infinite render/fetch loop; manual recovery still works
 * via `fetchCurrentUser({ force: true })`.
 */
export function shouldAutoFetchCurrentUser(
  user: Pick<UserState, "loaded" | "loading" | "error">
): boolean {
  return !user.loaded && !user.loading && user.error === null;
}

export const fetchCurrentUser = createAsyncThunk<
  UserBootstrapPayload | null,
  { force?: boolean } | undefined,
  { state: { user: UserState }; rejectValue: FetchCurrentUserReject }
>(
  "user/fetchCurrentUser",
  async (_arg, { rejectWithValue }) => {
    try {
      const res = await fetch("/api/user/password", { cache: "no-store" });
      if (!res.ok) {
        return rejectWithValue({
          message: `HTTP ${res.status}`,
          status: res.status,
        });
      }
      return (await res.json()) as UserBootstrapPayload;
    } catch (err) {
      return rejectWithValue({
        message: err instanceof Error ? err.message : "Failed to load user profile",
        status: null,
      });
    }
  },
  {
    condition: (arg, { getState }) => {
      const { user } = getState();
      if (user.loading) return false;
      if (!arg?.force && (user.loaded || user.error !== null)) return false;
      return true;
    },
  }
);

const userSlice = createSlice({
  name: "user",
  initialState: initialUserState,
  reducers: {
    setUserFromSession(
      state,
      action: PayloadAction<{
        userId?: number | null;
        email?: string;
        role?: "admin" | "member";
      }>
    ) {
      if (typeof action.payload.userId !== "undefined") {
        state.userId = action.payload.userId;
      }
      if (typeof action.payload.email === "string") {
        state.email = action.payload.email;
      }
      if (action.payload.role === "admin" || action.payload.role === "member") {
        state.role = action.payload.role;
      }
    },
    updateUserProfile(
      state,
      action: PayloadAction<{
        email?: string;
        role?: "admin" | "member";
        firstName: string;
        middleName?: string;
        lastName: string;
      }>
    ) {
      if (typeof action.payload.email === "string" && action.payload.email) {
        state.email = action.payload.email;
      }
      if (action.payload.role === "admin" || action.payload.role === "member") {
        state.role = action.payload.role;
      }
      state.firstName = action.payload.firstName ?? "";
      state.middleName = action.payload.middleName ?? "";
      state.lastName = action.payload.lastName ?? "";
      state.loaded = true;
      state.error = null;
      state.errorStatus = null;
    },
    setMustChangePassword(state, action: PayloadAction<boolean>) {
      state.mustChangePassword = action.payload;
    },
    setShowOtherChangesPref(state, action: PayloadAction<boolean>) {
      state.showOtherChanges = action.payload;
    },
    clearUser() {
      return initialUserState;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchCurrentUser.pending, (state) => {
        state.loading = true;
        state.error = null;
        state.errorStatus = null;
      })
      .addCase(fetchCurrentUser.fulfilled, (state, action) => {
        state.loading = false;
        state.error = null;
        state.errorStatus = null;
        const d = action.payload;
        if (!d) return;
        state.userId = d.userId ?? state.userId;
        state.email = d.email ?? state.email;
        if (d.role === "admin" || d.role === "member") {
          state.role = d.role;
        }
        if (d.effectiveRole === "admin" || d.effectiveRole === "member") {
          state.effectiveRole = d.effectiveRole;
        } else {
          state.effectiveRole = state.role;
        }
        state.firstName = d.firstName ?? "";
        state.middleName = d.middleName ?? "";
        state.lastName = d.lastName ?? "";
        state.mustChangePassword = Boolean(d.mustChangePassword);
        state.blockedPages = Array.isArray(d.blockedPages) ? d.blockedPages : [];
        state.blockedActions = Array.isArray(d.blockedActions) ? d.blockedActions : [];
        if (typeof d.showOtherChanges === "boolean") {
          state.showOtherChanges = d.showOtherChanges;
        }
        if (typeof d.assigneeName !== "undefined") {
          state.assigneeName = d.assigneeName ?? null;
        }
        state.loaded = true;
      })
      .addCase(fetchCurrentUser.rejected, (state, action) => {
        state.loading = false;
        state.error =
          action.payload?.message ?? action.error.message ?? "Failed to load user profile";
        state.errorStatus = action.payload?.status ?? null;
      });
  },
});

export const {
  setUserFromSession,
  updateUserProfile,
  setMustChangePassword,
  setShowOtherChangesPref,
  clearUser,
} = userSlice.actions;

export function formatUserDisplay(user: Pick<UserState, "email" | "firstName" | "middleName" | "lastName">) {
  const fullName = [user.firstName, user.middleName, user.lastName]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" ");
  const displayEmail = user.email;
  const displayName = fullName || displayEmail || "User";
  const initials = fullName
    ? `${user.firstName?.[0] ?? ""}${user.lastName?.[0] ?? user.firstName?.[1] ?? ""}`.toUpperCase()
    : (displayEmail[0] ?? "U").toUpperCase();
  return { fullName, displayEmail, displayName, initials };
}

export default userSlice.reducer;
