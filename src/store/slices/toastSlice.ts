import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export type ToastVariant = "success" | "error" | "info";

export interface ToastItem {
  id: string;
  variant: ToastVariant;
  message: string;
  durationMs?: number;
}

interface ToastState {
  items: ToastItem[];
}

const initialState: ToastState = {
  items: [],
};

let seq = 0;

const toastSlice = createSlice({
  name: "toast",
  initialState,
  reducers: {
    pushToast: {
      reducer(state, action: PayloadAction<ToastItem>) {
        state.items.push(action.payload);
        if (state.items.length > 5) {
          state.items.shift();
        }
      },
      prepare(payload: { variant?: ToastVariant; message: string; durationMs?: number }) {
        seq += 1;
        return {
          payload: {
            id: `toast-${Date.now()}-${seq}`,
            variant: payload.variant ?? "info",
            message: payload.message,
            durationMs: payload.durationMs ?? 3800,
          },
        };
      },
    },
    dismissToast(state, action: PayloadAction<string>) {
      state.items = state.items.filter((t) => t.id !== action.payload);
    },
    clearToasts(state) {
      state.items = [];
    },
  },
});

export const { pushToast, dismissToast, clearToasts } = toastSlice.actions;
export default toastSlice.reducer;
