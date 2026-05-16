import WebSocket from "ws";

const FSUIPC_WEBSOCKET_URL = process.env.FSUIPC_WEBSOCKET_URL ?? "ws://localhost:2048/fsuipc/";
const FSUIPC_WEBSOCKET_PROTOCOL = process.env.FSUIPC_WEBSOCKET_PROTOCOL ?? "fsuipc";
const FSUIPC_REQUEST_TIMEOUT_MS = Number(process.env.FSUIPC_REQUEST_TIMEOUT_MS ?? 3000);
const FSUIPC_READ_TIMEOUT_MS = Number(process.env.FSUIPC_READ_TIMEOUT_MS ?? 5000);
const FSUIPC_CONNECT_TIMEOUT_MS = Number(process.env.FSUIPC_CONNECT_TIMEOUT_MS ?? 10000);
const FSUIPC_DEBUG = ["1", "true", "yes", "on"].includes((process.env.FSUIPC_DEBUG ?? "0").toLowerCase());

export type FsuipcBridgeState = "stopped" | "starting" | "ready" | "degraded" | "restarting";

export type FsuipcBridgeStatus = {
  state: FsuipcBridgeState;
  ready: boolean;
  connecting: boolean;
  failed: boolean;
  reason?: string;
  lastAttemptAt?: string;
  retryAfterMs?: number;
};

type PendingRequest = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: unknown) => void;
  timeout: NodeJS.Timeout;
  command: string;
  name: string;
};

type FsuipcResponseEnvelope = {
  name?: unknown;
  command?: unknown;
  error?: unknown;
  value?: unknown;
  result?: unknown;
  values?: unknown;
  vars?: unknown;
  data?: unknown;
  type?: unknown;
  success?: unknown;
};

export class FsuipcWebSocketClient {
  private socket: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private state: FsuipcBridgeState = "stopped";
  private lastError: string | null = null;
  private lastAttemptAtMs: number | null = null;
  private nextRetryAtMs: number | null = null;
  private pending: PendingRequest | null = null;
  private requestTail: Promise<void> = Promise.resolve();
  private requestCounter = 0;
  private readonly declaredReadGroups = new Map<string, string>();
  private declaredReadGroupCounter = 0;

  getStatus(): FsuipcBridgeStatus {
    const now = Date.now();
    const retryAfterMs =
      this.state === "degraded" && this.nextRetryAtMs && this.nextRetryAtMs > now
        ? this.nextRetryAtMs - now
        : undefined;

    const status: FsuipcBridgeStatus = {
      state: this.state,
      ready: this.state === "ready",
      connecting: this.state === "starting" || this.state === "restarting",
      failed: this.state === "degraded",
    };

    if (this.lastError) {
      status.reason = this.lastError;
    }

    if (typeof retryAfterMs === "number") {
      status.retryAfterMs = retryAfterMs;
    }

    if (this.lastAttemptAtMs) {
      status.lastAttemptAt = new Date(this.lastAttemptAtMs).toISOString();
    }

    return status;
  }

  isConnected(): boolean {
    return this.state === "ready" && this.socket?.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    if (this.isConnected()) {
      return;
    }

    if (this.connectPromise) {
      return await this.connectPromise;
    }

    this.connectPromise = this.connectInternal();

    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  async getMany(names: string[]): Promise<Record<string, unknown>> {
    const canonicalNames = this.canonicalizeNames(names);
    if (canonicalNames.length === 0) {
      return {};
    }

    const run = this.requestTail.then(() => this.readDeclaredGroup(canonicalNames));

    this.requestTail = run.then(
      () => undefined,
      () => undefined,
    );

    return await run;
  }

  async getOne(name: string): Promise<unknown> {
    const values = await this.getMany([name]);
    return values[name];
  }

  async setExpr(expr: string): Promise<void> {
    await this.ensureReady();

    const run = this.requestTail.then(() =>
      this.requestUnqueued("vars.calc", "calc", { code: expr }, FSUIPC_REQUEST_TIMEOUT_MS),
    );

    this.requestTail = run.then(
      () => undefined,
      () => undefined,
    );

    await run;
    this.invalidateDeclaredReadGroups();
  }

  async writeVariable(name: string, value: number | string | boolean): Promise<void> {
    const numeric = typeof value === "boolean" ? (value ? 1 : 0) : value;
    await this.setExpr(`${numeric} (>L:${name})`);
  }

  async disconnect(): Promise<void> {
    this.state = "stopped";
    this.lastError = null;
    this.nextRetryAtMs = null;

    if (this.pending) {
      clearTimeout(this.pending.timeout);
      this.pending.reject(new Error("Disconnected from FSUIPC WebSocket Server."));
      this.pending = null;
    }

    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.close();
      this.socket = null;
    }
  }

  private async ensureReady(): Promise<void> {
    await this.connect();
    if (!this.isConnected()) {
      throw new Error("FSUIPC websocket bridge is not ready.");
    }
  }

  private async connectInternal(): Promise<void> {
    if (this.isConnected()) {
      return;
    }

    const now = Date.now();
    if (this.state === "degraded" && this.nextRetryAtMs && now < this.nextRetryAtMs) {
      throw new Error(`FSUIPC bridge cooldown active for ${this.nextRetryAtMs - now}ms.`);
    }

    this.state = "starting";
    this.lastAttemptAtMs = now;

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(FSUIPC_WEBSOCKET_URL, FSUIPC_WEBSOCKET_PROTOCOL);
      this.socket = socket;

      const timeout = setTimeout(() => {
        cleanup();
        this.state = "degraded";
        this.lastError = `FSUIPC connect timeout after ${FSUIPC_CONNECT_TIMEOUT_MS}ms.`;
        socket.terminate();
        reject(new Error(this.lastError));
      }, FSUIPC_CONNECT_TIMEOUT_MS);

      const cleanup = () => {
        clearTimeout(timeout);
      };

      socket.on("open", () => {
        cleanup();
        this.state = "ready";
        this.lastError = null;
        this.nextRetryAtMs = null;
        this.debug(`connected to ${FSUIPC_WEBSOCKET_URL}`);
        resolve();
      });

      socket.on("message", (raw) => {
        this.handleMessage(raw.toString());
      });

      socket.on("error", (error) => {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.debug(`socket error: ${this.lastError}`);
      });

      socket.on("close", () => {
        cleanup();
        this.handleClose();
      });
    });
  }

  private async requestUnqueued(
    command: string,
    name: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    await this.connect();

    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error("FSUIPC websocket bridge is not connected.");
    }

    if (this.pending) {
      throw new Error(`FSUIPC bridge busy while sending ${command}:${name}.`);
    }

    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending = null;
        reject(new Error(`${timeoutCodeForCommand(command)}: ${command} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pending = {
        resolve,
        reject,
        timeout,
        command,
        name,
      };

      const envelope = {
        command,
        name,
        ...payload,
      };

      this.debug(`sending ${JSON.stringify(envelope)}`);
      this.socket!.send(JSON.stringify(envelope));
    });
  }

  private async readDeclaredGroup(names: string[]): Promise<Record<string, unknown>> {
    await this.ensureReady();

    const signature = names.join("\u0000");
    let groupName = this.declaredReadGroups.get(signature);

    if (!groupName) {
      groupName = `fbw_read_${++this.declaredReadGroupCounter}`;
      await this.requestUnqueued(
        "vars.declare",
        groupName,
        {
          vars: names.map((name) => ({ name })),
        },
        FSUIPC_REQUEST_TIMEOUT_MS,
      );
      this.declaredReadGroups.set(signature, groupName);
    }

    const response = await this.requestUnqueued("vars.read", groupName, {}, FSUIPC_READ_TIMEOUT_MS);
    return response;
  }

  private canonicalizeNames(names: string[]): string[] {
    return Array.from(new Set(names)).sort((left, right) => left.localeCompare(right));
  }

  private invalidateDeclaredReadGroups(): void {
    this.declaredReadGroups.clear();
  }

  private handleMessage(raw: string): void {
    const pending = this.pending;
    const parsed = parseIncoming(raw);

    if (!pending) {
      this.debug(`unsolicited ${raw}`);
      return;
    }

    if (isErrorResponse(parsed)) {
      clearTimeout(pending.timeout);
      this.pending = null;
      pending.reject(new Error(extractErrorMessage(parsed)));
      return;
    }

    if (isAcknowledgementResponse(parsed)) {
      clearTimeout(pending.timeout);
      this.pending = null;
      pending.resolve(extractAcknowledgementValue(parsed));
      return;
    }

    const extracted = extractResponseValue(parsed, pending.name);
    if (extracted !== null) {
      clearTimeout(pending.timeout);
      this.pending = null;
      pending.resolve(extracted);
      return;
    }

    // If we get a plain acknowledgement without a payload, accept it for calc/write commands.
    if (pending.command === "vars.calc" || pending.command === "vars.write") {
      clearTimeout(pending.timeout);
      this.pending = null;
      pending.resolve({});
    }
  }

  private handleClose(): void {
    if (this.pending) {
      clearTimeout(this.pending.timeout);
      this.pending.reject(new Error("FSUIPC websocket closed before response."));
      this.pending = null;
    }

    if (this.state === "ready") {
      this.state = "degraded";
      this.lastError = "FSUIPC websocket closed.";
      this.nextRetryAtMs = Date.now() + 5000;
    } else if (this.state !== "stopped") {
      this.state = "stopped";
    }
  }

  private debug(message: string): void {
    if (!FSUIPC_DEBUG) {
      return;
    }

    console.log(`[FSUIPCWebSocketClient] ${message}`);
  }
}

function parseIncoming(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

function isErrorResponse(value: unknown): value is { error: string } {
  if (typeof value === "object" && value !== null) {
    const error = (value as FsuipcResponseEnvelope).error;
    const errorMessage = (value as { errorMessage?: unknown }).errorMessage;
    if (typeof error === "string" && error.length > 0) {
      return true;
    }

    if (typeof errorMessage === "string" && errorMessage.length > 0) {
      return true;
    }

    const success = (value as { success?: unknown }).success;
    if (success === false) {
      return true;
    }
  }

  if (typeof value === "string") {
    return /^error\b/i.test(value) || /failed/i.test(value);
  }

  return false;
}

function isAcknowledgementResponse(value: unknown): value is { success: boolean } {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const success = (value as { success?: unknown }).success;
  return success === true;
}

function extractErrorMessage(value: unknown): string {
  if (typeof value === "object" && value !== null) {
    const envelope = value as FsuipcResponseEnvelope & { errorMessage?: unknown; errorCode?: unknown };
    if (typeof envelope.error === "string" && envelope.error.length > 0) {
      return envelope.error;
    }

    if (typeof envelope.errorMessage === "string" && envelope.errorMessage.length > 0) {
      if (typeof envelope.errorCode === "string" && envelope.errorCode.length > 0) {
        return `${envelope.errorCode}: ${envelope.errorMessage}`;
      }

      return envelope.errorMessage;
    }
  }

  return "FSUIPC websocket request failed.";
}

function extractAcknowledgementValue(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return {};
  }

  const envelope = value as FsuipcResponseEnvelope;
  if (envelope.data !== undefined) {
    if (typeof envelope.data === "object" && envelope.data !== null) {
      return envelope.data as Record<string, unknown>;
    }

    return { value: envelope.data };
  }

  if (envelope.result !== undefined) {
    if (typeof envelope.result === "object" && envelope.result !== null) {
      return envelope.result as Record<string, unknown>;
    }

    return { value: envelope.result };
  }

  if (envelope.value !== undefined) {
    return { value: envelope.value };
  }

  return {};
}

function extractResponseValue(value: unknown, name: string): Record<string, unknown> | null {
  if (typeof value === "string") {
    const parsed = parseKeyValueResponse(value, name);
    if (parsed) {
      return parsed;
    }

    const primitive = coercePrimitiveOrNull(value);
    if (primitive !== null) {
      return { value: primitive };
    }

    return null;
  }

  if (typeof value !== "object" || value === null) {
    return null;
  }

  const envelope = value as FsuipcResponseEnvelope;
  const directValue =
    envelope.result ??
    envelope.value ??
    (typeof envelope.name === "string" && envelope.name === name ? envelope.data : undefined);

  if (directValue !== undefined) {
    if (typeof directValue === "object" && directValue !== null) {
      return directValue as Record<string, unknown>;
    }

    return { value: directValue };
  }

  const containerCandidates = [envelope.values, envelope.vars, envelope.data];
  for (const candidate of containerCandidates) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }

    const asRecord = candidate as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(asRecord, name)) {
      const entry = asRecord[name];
      if (typeof entry === "object" && entry !== null) {
        return entry as Record<string, unknown>;
      }

      return { value: entry };
    }
  }

  if (typeof envelope.name === "string" && envelope.name === name) {
    const flattened = flattenKnownValue(envelope);
    if (flattened !== null) {
      return flattened;
    }
  }

  return null;
}

function parseKeyValueResponse(raw: string, name: string): Record<string, unknown> | null {
  const kvMatch = raw.match(new RegExp(`^${escapeRegExp(name)}\\s*[:=]\\s*(.+)$`, "i"));
  if (kvMatch && kvMatch[1]) {
    return { value: coercePrimitive(kvMatch[1]) };
  }

  const genericMatch = raw.match(/^([A-Za-z0-9_.:-]+)\s*[:=]\s*(.+)$/);
  if (genericMatch && genericMatch[1] && genericMatch[2]) {
    return {
      [genericMatch[1]]: coercePrimitive(genericMatch[2]),
    };
  }

  return null;
}

function flattenKnownValue(value: FsuipcResponseEnvelope): Record<string, unknown> | null {
  if (value.result !== undefined) {
    if (typeof value.result === "object" && value.result !== null) {
      return value.result as Record<string, unknown>;
    }

    return { value: value.result };
  }

  if (value.value !== undefined) {
    return { value: value.value };
  }

  if (value.data !== undefined) {
    if (typeof value.data === "object" && value.data !== null) {
      return value.data as Record<string, unknown>;
    }

    return { value: value.data };
  }

  return null;
}

function coercePrimitive(value: string): string | number | boolean {
  const trimmed = value.trim();
  if (/^(true|false)$/i.test(trimmed)) {
    return trimmed.toLowerCase() === "true";
  }

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) {
    return numeric;
  }

  return trimmed;
}

function coercePrimitiveOrNull(value: string): string | number | boolean | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^(true|false)$/i.test(trimmed)) {
    return trimmed.toLowerCase() === "true";
  }

  if (/^[+-]?(?:\d+\.?\d*|\d*\.\d+)$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }

  if (/^0x[0-9a-f]+$/i.test(trimmed)) {
    const numeric = Number.parseInt(trimmed, 16);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }

  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function timeoutCodeForCommand(command: string): string {
  if (command === "vars.read" || command === "vars.list" || command === "vars.declare" || command === "vars.reload") {
    return "FSUIPC_READ_TIMEOUT";
  }

  return "FSUIPC_WRITE_TIMEOUT";
}

const sharedFsuipcWebSocketClient = new FsuipcWebSocketClient();

export function getFsuipcWebSocketClient(): FsuipcWebSocketClient {
  return sharedFsuipcWebSocketClient;
}
