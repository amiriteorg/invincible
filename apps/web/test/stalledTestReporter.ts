// A test that never gives a browser tab back stops every event, and vitest then waits until the CI
// job's limit kills the run without naming anything. This names the files still running and fails.

/** Longer than any test or hook may run (15 s), so only a run that is stuck goes this long silent. */
const STALL_MS = 120_000;

interface TestModule {
  readonly moduleId: string;
}

export default class StalledTestReporter {
  private readonly running = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly stallMs: number;
  private readonly fail: (message: string) => void;

  // Vitest builds a reporter named on the command line with its own options object.
  constructor(
    options: { readonly stallMs?: number; readonly fail?: (message: string) => void } = {},
  ) {
    this.stallMs = options.stallMs ?? STALL_MS;
    // Exit once stderr has taken the message: on a pipe the write can still be pending.
    this.fail = options.fail ?? ((message) => process.stderr.write(message, () => process.exit(1)));
  }

  private heard(): void {
    clearTimeout(this.timer);
    if (this.running.size === 0) return;
    this.timer = setTimeout(() => {
      const files = [...this.running].map((file) => `  ${file}`).join("\n");
      this.fail(
        `No test reported anything for ${this.stallMs / 1000} s; still running:\n${files}\n`,
      );
    }, this.stallMs);
    // Never the reason the process stays up: a run that ends without onTestRunEnd still exits.
    this.timer.unref?.();
  }

  onTestModuleStart(module: TestModule): void {
    this.running.add(module.moduleId);
    this.heard();
  }

  onTestModuleEnd(module: TestModule): void {
    this.running.delete(module.moduleId);
    this.heard();
  }

  onTestCaseReady(): void {
    this.heard();
  }

  onTestCaseResult(): void {
    this.heard();
  }

  onTestRunEnd(): void {
    this.running.clear();
    clearTimeout(this.timer);
  }
}
