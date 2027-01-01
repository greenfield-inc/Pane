/**
 * Chat sends a client may still be resending through a dropped connection, by the message's operation
 * ID, so one the person takes back stops there. A request the computer already has can't be recalled.
 */
export class WithdrawableSends {
  private readonly running = new Map<string, Set<AbortController>>();

  async run<T>(operationId: string, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    // A retry goes out under the same ID while the first send may still be trying.
    const sends = this.running.get(operationId) ?? new Set();
    this.running.set(operationId, sends.add(controller));
    try { return await send(controller.signal); }
    finally {
      sends.delete(controller);
      if (!sends.size) this.running.delete(operationId);
    }
  }

  withdraw(operationId: string): void {
    for (const controller of this.running.get(operationId) ?? []) controller.abort();
  }
}
