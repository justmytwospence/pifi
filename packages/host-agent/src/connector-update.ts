const RECHECK_MS = 2_000;
const BINDING_WAIT_MS = 30_000;

export interface ConnectorUpdateState {
  targetFingerprint: string | null;
  readiness: "detached" | "current" | "ineligible" | "held" | "unbound" | "ready";
}

interface Options {
  state(): ConnectorUpdateState;
  attempt(targetFingerprint: string, isCurrent: () => boolean): Promise<"deferred" | "updated">;
  onPendingChange(): void;
  onFailure(error: unknown): void;
}

/** Schedules work for one live attachment, independently of the native runtime it contains. */
export class ConnectorUpdate {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private target: string | null = null;
  private generation = 0;
  private attempting: number | null = null;
  private finished = false;
  private unboundSince: number | null = null;
  private reportedPending = false;

  constructor(private readonly opts: Options) {}

  get pending(): boolean {
    return !this.disposed && (this.timer !== null || this.attempting === this.generation);
  }

  reconcile(): void {
    this.reconcileState();
    this.publishPending();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimer();
    this.publishPending();
  }

  private reconcileState(fromTimer = false): void {
    if (this.disposed) return;
    const generation = this.generation;
    const { targetFingerprint, readiness } = this.opts.state();
    if (readiness === "detached" || readiness === "current") this.setTarget(null);
    // A disconnect during native reload may temporarily remove the evidence. It is not a new
    // attachment and cannot retire its latch (or authorize a second command).
    else if (targetFingerprint !== null) this.setTarget(targetFingerprint);
    if (
      targetFingerprint === null ||
      readiness === "detached" ||
      readiness === "current" ||
      readiness === "ineligible" ||
      this.finished
    ) {
      this.clearTimer();
      this.unboundSince = null;
      return;
    }
    if (readiness === "unbound") this.unboundSince ??= Date.now();
    else this.unboundSince = null;
    if (this.attempting === this.generation) return;
    if (
      fromTimer &&
      this.unboundSince !== null &&
      Date.now() - this.unboundSince >= BINDING_WAIT_MS
    ) {
      this.fail(new Error("Pi's live resource binding did not become available"));
      return;
    }
    if (
      fromTimer &&
      this.generation === generation &&
      readiness === "ready" &&
      this.attempting === null
    ) {
      void this.attempt(targetFingerprint);
      return;
    }
    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.reconcileState(true);
        this.publishPending();
      }, RECHECK_MS);
      this.timer.unref?.();
    }
  }

  private async attempt(targetFingerprint: string): Promise<void> {
    const generation = this.generation;
    const isCurrent = () => !this.disposed && this.generation === generation;
    this.attempting = generation;
    try {
      const result = await this.opts.attempt(targetFingerprint, isCurrent);
      this.reconcileState();
      if (isCurrent() && result === "updated") this.finished = true;
    } catch (error) {
      this.reconcileState();
      if (isCurrent()) this.fail(error);
    } finally {
      this.attempting = null;
      this.reconcile();
    }
  }

  private setTarget(target: string | null): void {
    if (target === this.target) return;
    this.clearTimer();
    this.target = target;
    this.generation++;
    this.finished = false;
    this.unboundSince = null;
  }

  private fail(error: unknown): void {
    this.finished = true;
    this.opts.onFailure(error);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private publishPending(): void {
    if (this.pending === this.reportedPending) return;
    this.reportedPending = this.pending;
    this.opts.onPendingChange();
  }
}
