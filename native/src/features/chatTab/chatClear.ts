interface ClearSteps {
  /** Resolves once the computer is connected, or rejects with why nothing was sent. */
  whenConnected(): Promise<void>;
  /** Reads the chat again: whether a turn runs there now. */
  working(): Promise<boolean>;
  /** Asks whether to stop that turn. */
  ask(): Promise<boolean>;
  clear(): Promise<unknown>;
}

/**
 * /clear waits for a connection on its way back, as a send does, and only then looks whether a turn runs.
 * A clear held until the computer is back could stop a turn that began meanwhile, without asking.
 */
export async function clearChat({ whenConnected, working, ask, clear }: ClearSteps): Promise<void> {
  await whenConnected();
  if (await working()) {
    if (!await ask()) return;
    // The connection may have dropped while the question was open.
    await whenConnected();
  }
  await clear();
}
