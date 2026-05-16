import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";

export type PythonBridgeState = "stopped" | "starting" | "ready" | "degraded" | "restarting";

type BridgeMethod = "get_many" | "set_expr" | "ping";

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: unknown) => void;
  timeout: NodeJS.Timeout;
  startedAt: number;
};

type PythonResponse = {
  id?: unknown;
  ok?: unknown;
  result?: unknown;
  error?: unknown;
  bridgeState?: unknown;
  code?: unknown;
  type?: unknown;
};

type PythonBridgeHealth = {
  state: PythonBridgeState;
  starts: number;
  exits: number;
  restarts: number;
  timeouts: number;
  queueRejects: number;
  inFlight: number;
  averageLatencyMs: number;
  lastError: string | null;
};

const MOBIFLIGHT_PYTHON_REQUEST_TIMEOUT_MS = Number(
  process.env.MOBIFLIGHT_PYTHON_REQUEST_TIMEOUT_MS ?? 2000,
);
const MOBIFLIGHT_PYTHON_READ_TIMEOUT_MS = Number(
  process.env.MOBIFLIGHT_PYTHON_READ_TIMEOUT_MS ?? 5000,
);
const MOBIFLIGHT_PYTHON_MAX_IN_FLIGHT = Number(process.env.MOBIFLIGHT_PYTHON_MAX_IN_FLIGHT ?? 100);
const MOBIFLIGHT_PYTHON_RESTART_WINDOW_MS = Number(
  process.env.MOBIFLIGHT_PYTHON_RESTART_WINDOW_MS ?? 60000,
);
const MOBIFLIGHT_PYTHON_MAX_RESTARTS_PER_WINDOW = Number(
  process.env.MOBIFLIGHT_PYTHON_MAX_RESTARTS_PER_WINDOW ?? 8,
);
const MOBIFLIGHT_PYTHON_RESTART_BASE_MS = Number(process.env.MOBIFLIGHT_PYTHON_RESTART_BASE_MS ?? 1000);
const MOBIFLIGHT_PYTHON_RESTART_MAX_MS = Number(process.env.MOBIFLIGHT_PYTHON_RESTART_MAX_MS ?? 30000);
const MOBIFLIGHT_PYTHON_STARTUP_TIMEOUT_MS = Number(
  process.env.MOBIFLIGHT_PYTHON_STARTUP_TIMEOUT_MS ?? 10000,
);
const MOBIFLIGHT_PYTHON_VERBOSE = ["1", "true", "yes", "on"].includes(
  (process.env.MOBIFLIGHT_PYTHON_VERBOSE ?? "0").toLowerCase(),
);
const MOBIFLIGHT_PYTHON_HEALTHY_RESET_MS = Number(
  process.env.MOBIFLIGHT_PYTHON_HEALTHY_RESET_MS ?? 30000,
);

export class MobiFlightPythonClient {
  private process: ChildProcessWithoutNullStreams | null = null;
  private readlineClose: (() => void) | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private state: PythonBridgeState = "stopped";
  private startPromise: Promise<void> | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartAttempt = 0;
  private restartTimestamps: number[] = [];
  private requestTail: Promise<void> = Promise.resolve();
  private health: PythonBridgeHealth = {
    state: "stopped",
    starts: 0,
    exits: 0,
    restarts: 0,
    timeouts: 0,
    queueRejects: 0,
    inFlight: 0,
    averageLatencyMs: 0,
    lastError: null,
  };
  private latencySamples = 0;
  private readySinceMs: number | null = null;

  getHealth(): PythonBridgeHealth {
    return {
      ...this.health,
      state: this.state,
      inFlight: this.pending.size,
    };
  }

  isReady(): boolean {
    return this.state === "ready";
  }

  async connect(): Promise<void> {
    if (this.state === "ready" && this.process) {
      return;
    }

    if (this.startPromise) {
      return await this.startPromise;
    }

    this.startPromise = this.startInternal();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async getMany(names: string[]): Promise<Record<string, unknown>> {
    return await this.requestWithRecovery("get_many", { names }, MOBIFLIGHT_PYTHON_READ_TIMEOUT_MS);
  }

  async getOne(name: string): Promise<unknown> {
    const result = await this.getMany([name]);
    return result[name];
  }

  async setExpr(expr: string): Promise<void> {
    await this.requestWithRecovery("set_expr", { expr }, MOBIFLIGHT_PYTHON_REQUEST_TIMEOUT_MS);
  }

  async ping(): Promise<string> {
    const result = await this.requestWithRecovery("ping", {}, MOBIFLIGHT_PYTHON_REQUEST_TIMEOUT_MS);
    return String(result.value ?? "pong");
  }

  private async requestWithRecovery(
    method: BridgeMethod,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    try {
      return await this.request(method, payload, timeoutMs);
    } catch (error) {
      if (!this.shouldRestartForError(error)) {
        throw error;
      }

      this.transition("restarting");
      this.scheduleRestart("request-failure");
      throw error;
    }
  }

  private async request(
    method: BridgeMethod,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const run = this.requestTail.then(() => this.requestUnqueued(method, payload, timeoutMs));
    this.requestTail = run.then(
      () => undefined,
      () => undefined,
    );
    return await run;
  }

  private async requestUnqueued(
    method: BridgeMethod,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    await this.connect();

    if (this.pending.size >= MOBIFLIGHT_PYTHON_MAX_IN_FLIGHT) {
      this.health.queueRejects += 1;
      throw new Error(`PY_BRIDGE_QUEUE_FULL: in-flight limit ${MOBIFLIGHT_PYTHON_MAX_IN_FLIGHT} reached.`);
    }

    const id = this.nextId++;
    const process = this.process;
    if (!process || this.state !== "ready") {
      throw new Error("PY_BRIDGE_UNAVAILABLE: bridge is not ready.");
    }

    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const now = Date.now();
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        this.health.timeouts += 1;
        reject(new Error(`${timeoutCodeForMethod(method)}: ${method} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timeout, startedAt: now });

      const envelope = {
        id,
        method,
        sentAt: new Date(now).toISOString(),
        deadlineMs: timeoutMs,
        ...payload,
      };

      process.stdin.write(`${JSON.stringify(envelope)}\n`);
    });
  }

  private async startInternal(): Promise<void> {
    if (this.process && this.state === "ready") {
      return;
    }

    this.disposeChild("start-internal");
    this.transition("starting");

    const bridgeScript = resolve(process.cwd(), "src", "bridge", "mobiflight-python-bridge.py");
    const child = spawn("python", [bridgeScript], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.process = child;
    this.health.starts += 1;

    child.on("exit", (code, signal) => {
      this.health.exits += 1;
      this.rejectAllPending(new Error("PY_BRIDGE_EXITED: bridge process exited."));
      this.disposeChild("exit");
      this.transition("degraded");
      this.logVerbose(`bridge exit code=${code ?? "n/a"} signal=${signal ?? "n/a"}`);
      this.scheduleRestart("process-exit");
    });

    child.on("error", (error) => {
      this.health.lastError = error instanceof Error ? error.message : String(error);
      this.logVerbose(`bridge child error: ${this.health.lastError}`);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) {
        console.warn(`[MobiFlightPython] ${text}`);
      }
    });

    const rl = createInterface({ input: child.stdout });
    const lineHandler = (line: string) => this.handleLine(line);
    rl.on("line", lineHandler);
    this.readlineClose = () => {
      rl.off("line", lineHandler);
      rl.close();
    };

    await this.waitUntilReady();
  }

  private handleLine(line: string): void {
    let parsed: PythonResponse;
    try {
      parsed = JSON.parse(line) as PythonResponse;
    } catch {
      return;
    }

    if (parsed.type === "ready") {
      this.transition("ready");
      return;
    }

    if (typeof parsed.bridgeState === "string") {
      const next = this.normalizeBridgeState(parsed.bridgeState);
      if (next) {
        this.transition(next);
      }
    }

    const id = parsed.id;
    if (typeof id !== "number") {
      return;
    }

    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }

    this.pending.delete(id);
    clearTimeout(pending.timeout);
    this.recordLatency(Date.now() - pending.startedAt);

    if (parsed.ok === true) {
      const result = parsed.result;
      if (result === undefined) {
        pending.resolve({});
        return;
      }
      if (typeof result === "object" && result !== null) {
        pending.resolve(result as Record<string, unknown>);
        return;
      }
      pending.resolve({ value: result });
      return;
    }

    const code = typeof parsed.code === "string" ? parsed.code : "PY_BRIDGE_ERROR";
    const message = typeof parsed.error === "string" ? parsed.error : "Python bridge request failed.";
    pending.reject(new Error(`${code}: ${message}`));
  }

  private async waitUntilReady(): Promise<void> {
    const start = Date.now();

    while (this.state !== "ready") {
      if (!this.process) {
        throw new Error("PY_BRIDGE_UNAVAILABLE: process is not running.");
      }

      if (Date.now() - start > MOBIFLIGHT_PYTHON_STARTUP_TIMEOUT_MS) {
        this.transition("degraded");
        throw new Error(
          `PY_BRIDGE_STARTUP_TIMEOUT: not ready after ${MOBIFLIGHT_PYTHON_STARTUP_TIMEOUT_MS}ms.`,
        );
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  private scheduleRestart(reason: string): void {
    const now = Date.now();
    this.restartTimestamps = this.restartTimestamps.filter(
      (ts) => now - ts <= MOBIFLIGHT_PYTHON_RESTART_WINDOW_MS,
    );

    if (this.restartTimestamps.length >= MOBIFLIGHT_PYTHON_MAX_RESTARTS_PER_WINDOW) {
      this.health.lastError = `PY_BRIDGE_RESTART_THROTTLED: ${reason}`;
      this.transition("degraded");
      return;
    }

    if (this.restartTimer) {
      return;
    }

    this.restartAttempt += 1;
    const baseDelay = Math.min(
      MOBIFLIGHT_PYTHON_RESTART_MAX_MS,
      MOBIFLIGHT_PYTHON_RESTART_BASE_MS * Math.pow(2, Math.max(0, this.restartAttempt - 1)),
    );
    const jitter = Math.floor(baseDelay * (Math.random() * 0.3));
    const delay = Math.min(MOBIFLIGHT_PYTHON_RESTART_MAX_MS, baseDelay + jitter);
    this.transition("restarting");

    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.restartTimestamps.push(Date.now());
      this.health.restarts += 1;
      void this.connect().catch((error) => {
        this.health.lastError = error instanceof Error ? error.message : String(error);
        this.transition("degraded");
        this.scheduleRestart("connect-failed");
      });
    }, delay);
  }

  private disposeChild(_reason: string): void {
    if (this.readlineClose) {
      this.readlineClose();
      this.readlineClose = null;
    }

    if (this.process) {
      this.process.removeAllListeners();
      if (!this.process.killed) {
        this.process.kill();
      }
    }
    this.process = null;
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private recordLatency(latencyMs: number): void {
    this.latencySamples += 1;
    const current = this.health.averageLatencyMs;
    this.health.averageLatencyMs = current + (latencyMs - current) / this.latencySamples;
  }

  private transition(next: PythonBridgeState): void {
    const previous = this.state;
    this.state = next;
    this.health.state = next;
    if (next === "ready" && previous !== "ready") {
      this.readySinceMs = Date.now();
      this.maybeResetRestartBackoff();
    }
    if (next !== "ready") {
      this.readySinceMs = null;
    }
  }

  private normalizeBridgeState(value: unknown): PythonBridgeState | null {
    if (value === "stopped" || value === "starting" || value === "ready" || value === "degraded" || value === "restarting") {
      return value;
    }

    return null;
  }

  private shouldRestartForError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    return (
      error.message.includes("PY_BRIDGE_EXITED") ||
      error.message.includes("PY_BRIDGE_UNAVAILABLE")
    );
  }

  private logVerbose(message: string): void {
    if (MOBIFLIGHT_PYTHON_VERBOSE) {
      console.log(`[MobiFlightPythonClient] ${message}`);
    }
  }

  private maybeResetRestartBackoff(): void {
    if (this.readySinceMs === null) {
      return;
    }

    const elapsed = Date.now() - this.readySinceMs;
    if (elapsed < MOBIFLIGHT_PYTHON_HEALTHY_RESET_MS) {
      setTimeout(() => this.maybeResetRestartBackoff(), MOBIFLIGHT_PYTHON_HEALTHY_RESET_MS - elapsed);
      return;
    }

    if (this.state === "ready") {
      this.restartAttempt = 0;
      this.restartTimestamps = [];
      this.health.lastError = null;
    }
  }
}

const sharedMobiFlightPythonClient = new MobiFlightPythonClient();

export function getMobiFlightPythonClient(): MobiFlightPythonClient {
  return sharedMobiFlightPythonClient;
}

function timeoutCodeForMethod(method: BridgeMethod): string {
  if (method === "get_many") {
    return "PY_BRIDGE_READ_TIMEOUT";
  }

  if (method === "set_expr") {
    return "PY_BRIDGE_WRITE_TIMEOUT";
  }

  return "PY_BRIDGE_PING_TIMEOUT";
}
