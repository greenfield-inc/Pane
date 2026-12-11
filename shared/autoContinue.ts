/** Whether Auto-continue Sessions is on for someone who never touched its switch. The only place the default lives. */
const AUTO_CONTINUE_DEFAULT = false;

/** Settings › Advanced › Experimental › Auto-continue Sessions, as saved on this computer. */
export function autoContinueEnabled(config: { autoContinueSessions?: boolean } | null | undefined): boolean {
  return config?.autoContinueSessions ?? AUTO_CONTINUE_DEFAULT;
}
