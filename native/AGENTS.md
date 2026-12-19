# Pane native app conventions

Read `README.md` first for running, testing and the folder map.

## Expo changes every SDK

This is Expo SDK 57. Check APIs against https://docs.expo.dev/versions/v57.0.0/ (and https://docs.expo.dev/llms.txt) instead of memory. The workspace enforces a 7-day minimum release age, so `npx expo install` can pick a version pnpm refuses; add the package with `pnpm add <pkg>@~57.0.0` (or the version from `npx expo install --check`) instead.

## Rules

- Routes live in `src/app/`. Keep components, hooks and logic in `src/features/<area>/`.
- Business logic goes in plain TS modules with no React Native imports, tested with Vitest (`src/**/*.test.ts`). Components stay thin.
- React Compiler is on. Do not add `useMemo`, `useCallback` or `React.memo` by hand. Derive values during render; use effects only to sync with outside systems.
- Every scrolling list uses Legend List (`@legendapp/list/react-native`), not `FlatList` or `ScrollView` over data.
- Animations and gestures use Reanimated and Gesture Handler on the UI thread, never React state.
- Use `@/ui` components and `useTheme()` tokens. No hard-coded colors outside `src/theme/`. Support light and dark.
- Daemon calls go through `useInvokeQuery` / `useInvokeMutation` / `invokeChannel`, which unwrap the desktop IPC `{ success, data }` envelope. Query keys start with the host's profile ID (`useDaemonQueryKey`).
- Screens never retry a mutation themselves. The client resends one through a dropped connection only when the host de-duplicates request ids; a `RemoteUnconfirmedResultError` is final and means the host may have applied it: refetch and show the state.
- Live updates come from `useDaemonEvent(channel, handler)`. The stream does not replay missed events; `DaemonProvider` refetches every query on reconnect.
- The bearer token only travels in headers. Never put it in a URL, a log or a push payload.
- A failed action says so with `toastFailure` from `@/ui`, never an alert: the toast stays until the person dismisses it (only “Couldn’t undo” on an approval closes by itself), later failures wait behind it, and it is read aloud. A `Modal` that an action can fail under renders its own `<ToastHost />` (as `ComposerSheet` does), or the toast is drawn behind it. Three things are not toasts: a field's own error stays beside the field, a failed chat send stays in the chat's `chat-error` banner beside the draft it kept, and a row that came back after a refused archive says why under the row. Only a choice that can't be undone asks in a dialog. A long press's menu is `showActionMenu`.
- On the folded iPhone Duo screens run the full width, under its status column too, and a screen's controls stack under that column as iOS stacks its own (HIG, Designing for iPhone Duo). A new screen's Back and symbol buttons go in a `ControlStrip` (`src/features/layout/ControlStrip.tsx`) when `useControlStrip()` is true, and in its bar otherwise. That covers the unfolded Duo too, where the strip is drawn in the window's side padding. Anything it rests near its top right (a bar, the first card of a page, the first rows of a list) goes in a `BesideColumn` (`src/features/layout/BesideColumn.tsx`). `Screen` does it for its own blocks. Back goes at the strip's top (one approval's goes at the bottom, in thumb reach) and a screen's actions in its bottom `group`; a screen with a text box keeps the whole sidebar (`useSidebarInset`, `KeepsSidebar`). Don't replace a native header there: iOS puts its Back button in the strip. See "Screen edges and the iPhone Duo" in the README.
- Give interactive elements a `testID` so Maestro flows can find them.
- Stacks use `fullScreenGestureEnabled` (swipe back from anywhere), which is iPhone-only. On Android `EdgeBack` (`src/features/layout/`) makes a rightward swipe from the window's left 20 dp press Back, for phones on 3-button navigation. Don't put a horizontal gesture on a pushed screen's left edge without checking it still swipes back on both.
- Native config goes in `app.json` or config plugins. `ios/` and `android/` are generated and ignored.
- A native change (a package with native code, a config plugin, native config in `app.json`, `targets/`) bumps `runtimeVersion` in `app.json`, because JavaScript ships over the air only to builds with the same runtime. The `Native Runtime` PR check enforces it.
