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

export const fetchCurrentUser = createAsyncThunk<
  UserBootstrapPayload | null,
  { force?: boolean } | undefined,
  { state: { user: UserState } }
>(
  "user/fetchCurrentUser",
  async () => {
    const res = await fetch("/api/user/password", { cache: "no-store" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as UserBootstrapPayload;
  },
  {
    condition: (arg, { getState }) => {
      const { user } = getState();
      if (user.loading) return false;
      if (!arg?.force && user.loaded) return false;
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
      })
      .addCase(fetchCurrentUser.fulfilled, (state, action) => {
        state.loading = false;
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
        state.error = action.error.message ?? "Failed to load user profile";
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
