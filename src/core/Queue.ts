export class Queue {
  private active = 0;
  private pending = 0;
  private tail: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    this.pending += 1;
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    this.pending -= 1;
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      release();
    }
  }

  stats(): { active: number; pending: number } {
    return { active: this.active, pending: this.pending };
  }
}
