import { configureStore } from "@reduxjs/toolkit";
import userReducer from "./slices/userSlice";
import toastReducer from "./slices/toastSlice";

export function makeStore() {
  return configureStore({
    reducer: {
      user: userReducer,
      toast: toastReducer,
    },
  });
}

export const appStore = makeStore();

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore["getState"]>;
export type AppDispatch = AppStore["dispatch"];
