import { eslintCompatPlugin } from "@oxlint/plugins";

import { lintDisableHygieneRule } from "./rules/lint-disable-hygiene.ts";
import { noBareTodoNumberRule } from "./rules/no-bare-todo-number.ts";
import { noBareWindowsSpawnRule } from "./rules/no-bare-windows-spawn.ts";
import { noDiscardedIpcResultRule } from "./rules/no-discarded-ipc-result.ts";
import { noFileUrlOpenExternalRule } from "./rules/no-file-url-open-external.ts";
import { noSymlinkFollowingGuardRule } from "./rules/no-symlink-following-guard.ts";
import { requireImeSafeKeydownRule } from "./rules/require-ime-safe-keydown.ts";
import { requireOutboundTimeoutRule } from "./rules/require-outbound-timeout.ts";
import { requirePaneErrorRule } from "./rules/require-pane-error.ts";

/** Pane's own Oxlint rules, for invariants specific to this codebase (docs/lint/oxlint.md). */
const panePlugin = eslintCompatPlugin({
  meta: { name: "pane" },
  rules: {
    "lint-disable-hygiene": lintDisableHygieneRule,
    "no-bare-todo-number": noBareTodoNumberRule,
    "no-bare-windows-spawn": noBareWindowsSpawnRule,
    "no-discarded-ipc-result": noDiscardedIpcResultRule,
    "no-file-url-open-external": noFileUrlOpenExternalRule,
    "no-symlink-following-guard": noSymlinkFollowingGuardRule,
    "require-ime-safe-keydown": requireImeSafeKeydownRule,
    "require-outbound-timeout": requireOutboundTimeoutRule,
    "require-pane-error": requirePaneErrorRule,
  },
});

export default panePlugin;
