// Use console logging for mutex operations since logger might not be available
const logger = {
  debug: (msg: string) => console.log(`[Mutex] ${msg}`),
  warn: (msg: string) => console.warn(`[Mutex] ${msg}`)
};

/**
 * A simple async mutex implementation for preventing race conditions
 * in critical sections of code. Supports named locks and timeouts.
 */
class Mutex {
  private locks = new Map<string, Promise<void>>();
  private defaultTimeout = 30000; // 30 seconds

  /**
   * Waits for the named lock and resolves with the function that releases it.
   * Throws when `timeout` ms pass before the lock is free.
   */
  async acquire(resourceName: string, timeout: number = this.defaultTimeout): Promise<() => void> {
    const startTime = Date.now();
    
    while (this.locks.has(resourceName)) {
      if (Date.now() - startTime > timeout) {
        throw new Error(`Mutex timeout after ${timeout}ms waiting for lock: ${resourceName}`);
      }
      
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    let releaseLock: (() => void) | null = null;
    const lockPromise = new Promise<void>(resolve => {
      releaseLock = resolve;
    });

    this.locks.set(resourceName, lockPromise);
    return () => {
      if (this.locks.get(resourceName) === lockPromise) {
        this.locks.delete(resourceName);
      }
      
      if (releaseLock) {
        releaseLock();
      }
    };
  }

  /**
   * Execute a function with a mutex lock
   */
  async withLock<T>(
    resourceName: string, 
    fn: () => Promise<T> | T, 
    timeout?: number
  ): Promise<T> {
    const release = await this.acquire(resourceName, timeout);
    
    try {
      return await fn();
    } finally {
      release();
    }
  }

  isLocked(resourceName: string): boolean {
    return this.locks.has(resourceName);
  }

  getActiveLockCount(): number {
    return this.locks.size;
  }

  getLockedResources(): string[] {
    return Array.from(this.locks.keys());
  }

  /**
   * Force release all locks (use with caution)
   */
  releaseAll(): void {
    logger.warn(`[Mutex] Force releasing all locks (${this.locks.size} active locks)`);
    this.locks.clear();
  }
}

// Global mutex instance for the application
const mutex = new Mutex();

/**
 * Convenience function to execute code with a named lock
 */
export async function withLock<T>(
  resourceName: string, 
  fn: () => Promise<T> | T, 
  timeout?: number
): Promise<T> {
  return mutex.withLock(resourceName, fn, timeout);
}
