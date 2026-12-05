/**
 * The live shim's stdout toward the agent host, one line in flight at a
 * time. Each write's callback then means the host has taken that line, so
 * the time since the last callback says whether the host is still reading.
 * (Node otherwise batches queued writes into one, whose callback waits for
 * the whole batch, however steadily the host reads.) Times come from a
 * monotonic clock, which wall-clock changes do not move.
 */
export class HostOutput {
  private readonly lines: string[] = [];
  private writing = false;
  private progressAt: number;
  private readonly idle: (() => void)[] = [];

  constructor(
    private readonly stdout: NodeJS.WritableStream,
    private readonly now: () => number = () => performance.now()
  ) {
    this.progressAt = now();
  }

  /** Queues one line (with its newline) for the host, in order. */
  write(line: string): void {
    this.lines.push(line);
    this.pump();
  }

  /** Resolves once every line queued so far has reached the host. */
  drained(): Promise<void> {
    if (!this.writing && this.lines.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idle.push(resolve));
  }

  /** Restarts the stall clock, as if the host had just taken a line. */
  markProgress(): void {
    this.progressAt = this.now();
  }

  /** Milliseconds since the host last took a line (or `markProgress`). */
  stalledFor(): number {
    return this.now() - this.progressAt;
  }

  private pump(): void {
    if (this.writing) return;
    const line = this.lines.shift();
    if (line === undefined) {
      for (const resolve of this.idle.splice(0)) resolve();
      return;
    }
    this.writing = true;
    this.stdout.write(line, () => {
      this.writing = false;
      this.progressAt = this.now();
      this.pump();
    });
  }
}
