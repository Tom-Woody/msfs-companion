import { EventEmitter } from "node:events";
import {
  ClientDataPeriod,
  ClientDataRequestFlag,
  Protocol,
  RawBuffer,
  open,
  type ConnectionHandle,
  type RecvException,
  type RecvSimObjectData,
} from "node-simconnect/dist/index.js";

const SIMCONNECT_HOST = process.env.SIMCONNECT_HOST ?? "127.0.0.1";
const SIMCONNECT_PORT = Number(process.env.SIMCONNECT_PORT ?? 500);
const MOBIFLIGHT_CLIENT_NAME = process.env.MOBIFLIGHT_CLIENT_NAME ?? "SimCompanion";
const MOBIFLIGHT_WASM_CONNECT_COOLDOWN_MS = Number(process.env.MOBIFLIGHT_WASM_CONNECT_COOLDOWN_MS ?? 8000);
const MOBIFLIGHT_PING_RETRIES = Number(process.env.MOBIFLIGHT_PING_RETRIES ?? 3);
const MOBIFLIGHT_COMMAND_WARMUP_DELAY_MS = Number(process.env.MOBIFLIGHT_COMMAND_WARMUP_DELAY_MS ?? 150);
const MOBIFLIGHT_LEGACY_DEFAULT_CHANNEL_MODE = ["1", "true", "yes", "on"].includes(
  (process.env.MOBIFLIGHT_LEGACY_DEFAULT_CHANNEL_MODE ?? "0").toLowerCase(),
);
const MOBIFLIGHT_CUSTOM_CLIENT_TIMEOUT_MS = Number(process.env.MOBIFLIGHT_CUSTOM_CLIENT_TIMEOUT_MS ?? 10000);
const MOBIFLIGHT_LVAR_WAIT_TIMEOUT_MS = Number(process.env.MOBIFLIGHT_LVAR_WAIT_TIMEOUT_MS ?? 5000);
const MOBIFLIGHT_WASM_DEBUG = ["1", "true", "yes", "on"].includes(
  (process.env.MOBIFLIGHT_WASM_DEBUG ?? "").toLowerCase(),
);

// Use higher ID ranges for external clients to avoid collisions with simulator/internal allocations.
// MobiFlight guidance for external clients is to start around 10000.
const DEFAULT_COMMAND_CHANNEL_ID = 10000;
const DEFAULT_RESPONSE_CHANNEL_ID = 10001;
const DEFAULT_CUSTOM_CHANNEL_ID = 10100;

const DEFAULT_COMMAND_DEFINITION_ID = 12000;
const DEFAULT_RESPONSE_DEFINITION_ID = 12001;
const DEFAULT_CUSTOM_RESPONSE_DEFINITION_ID = 12002;
const DEFAULT_CUSTOM_LVAR_DEFINITION_BASE_ID = 13000;

type ClientDataChannel = {
  clientDataId: number;
  definitionId: number;
  requestId: number;
  size: number;
};

type PendingResponse = {
  predicate: (value: string) => boolean;
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
};

type LVarEntry = {
  requestId: number;
  value: number | null;
};

type BootstrapState = "idle" | "connecting" | "ready" | "failed";

export type MobiFlightWasmStatus = {
  ready: boolean;
  connecting: boolean;
  failed: boolean;
  reason?: string;
  retryAfterMs?: number;
  lastAttemptAt?: string;
};

export class MobiFlightWasmClient {
  private readonly events = new EventEmitter();
  private handle: ConnectionHandle | null = null;
  private connecting = false;
  private connected = false;
  private connectPromise: Promise<void> | null = null;
  private commandChannel: ClientDataChannel | null = null;
  private responseChannel: ClientDataChannel | null = null;
  private customChannels: {
    command: ClientDataChannel;
    response: ClientDataChannel;
    lvars: ClientDataChannel;
  } | null = null;
  private defaultLvarChannel: ClientDataChannel | null = null;
  private pendingResponses: PendingResponse[] = [];
  private subscribedNames = new Set<string>();
  private lvarEntries = new Map<string, LVarEntry>();
  private lvarWaiters = new Map<string, Array<() => void>>();
  private bootstrapState: BootstrapState = "idle";
  private lastError: string | null = null;
  private lastAttemptAtMs: number | null = null;
  private nextRetryAtMs: number | null = null;
  private startupException: Error | null = null;
  private bootstrapStep:
    | "idle"
    | "open"
    | "map-default-channels"
    | "register-custom-client"
    | "ping"
    | "ready" = "idle";

  get isConnected(): boolean {
    return this.connected;
  }

  canAttemptConnect(now = Date.now()): boolean {
    if (this.bootstrapState !== "failed") {
      return true;
    }

    if (this.nextRetryAtMs === null) {
      return true;
    }

    return now >= this.nextRetryAtMs;
  }

  getStatus(): MobiFlightWasmStatus {
    const now = Date.now();
    const retryAfterMs =
      this.bootstrapState === "failed" && this.nextRetryAtMs && this.nextRetryAtMs > now
        ? this.nextRetryAtMs - now
        : undefined;

    const status: MobiFlightWasmStatus = {
      ready: this.bootstrapState === "ready",
      connecting: this.bootstrapState === "connecting" || this.connecting,
      failed: this.bootstrapState === "failed",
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

  async connect(): Promise<void> {
    if (this.connected) {
      return;
    }

    const now = Date.now();
    if (!this.canAttemptConnect(now)) {
      const retryAfterMs = this.nextRetryAtMs ? Math.max(this.nextRetryAtMs - now, 0) : MOBIFLIGHT_WASM_CONNECT_COOLDOWN_MS;
      throw new Error(`MobiFlight handshake not ready: cooldown active for ${retryAfterMs}ms.`);
    }

    if (this.connectPromise) {
      await this.connectPromise;
      return;
    }

    this.bootstrapState = "connecting";
    this.connecting = true;
    this.lastAttemptAtMs = now;
    this.startupException = null;
    this.bootstrapStep = "open";
    this.debug("bootstrap start");
    this.connectPromise = (async () => {
      try {
        const { handle } = await open("Sim Companion MobiFlight", Protocol.KittyHawk, {
          host: SIMCONNECT_HOST,
          port: SIMCONNECT_PORT,
        });
        this.debug("connected to SimConnect");
        // Reduce noisy listener warnings when the sim-connector runs multiple polling subscriptions.
        (handle as unknown as EventEmitter).setMaxListeners(50);

        this.handle = handle;
        this.attachHandlers(handle);
        this.bootstrapStep = "map-default-channels";
        await this.setupDefaultChannels(handle);
        this.debug("default channels mapped/subscribed");
        await this.primeDefaultCommandChannel();
        this.bootstrapStep = "register-custom-client";
        const customClientReady = await this.tryRegisterCustomClient(handle);
        if (customClientReady) {
          this.debug("custom client registered");
        } else {
          this.debug("custom client registration unavailable, continuing with default channel mode");
          if (MOBIFLIGHT_LEGACY_DEFAULT_CHANNEL_MODE) {
            await this.setupDefaultLvarChannel(handle);
          } else {
            throw new Error(
              "MobiFlight WASM custom client registration failed. Is the MobiFlight WASM module installed and responding?",
            );
          }
        }
        this.bootstrapStep = "ping";
        if (customClientReady || !MOBIFLIGHT_LEGACY_DEFAULT_CHANNEL_MODE) {
          await this.pingWithRetry();
        } else {
          this.debug("legacy default-channel mode active, skipping strict MF.Ping gate");
        }
        this.connected = true;
        this.bootstrapState = "ready";
        this.bootstrapStep = "ready";
        this.lastError = null;
        this.nextRetryAtMs = null;
        this.debug("bootstrap ready");
        this.events.emit("connected");
      } catch (error) {
        this.connected = false;
        this.bootstrapState = "failed";
        const baseMessage = error instanceof Error ? error.message : "Unknown MobiFlight bootstrap failure.";
        this.lastError = `${baseMessage} [step=${this.bootstrapStep}]`;
        this.debug(`bootstrap failed at step=${this.bootstrapStep}: ${baseMessage}`);
        this.nextRetryAtMs = Date.now() + MOBIFLIGHT_WASM_CONNECT_COOLDOWN_MS;
        this.rejectPendingResponses(error);
        await this.disconnect();
        throw error;
      } finally {
        this.connecting = false;
        this.connectPromise = null;
      }
    })();

    await this.connectPromise;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.rejectPendingResponses(new Error("Disconnected from MobiFlight."));
    this.subscribedNames.clear();
    this.lvarEntries.clear();
    this.lvarWaiters.clear();

    try {
      this.handle?._clientSocket?.close();
    } finally {
      this.handle = null;
      this.commandChannel = null;
      this.responseChannel = null;
      this.defaultLvarChannel = null;
      this.customChannels = null;
      this.startupException = null;
    }
  }

  async ensureVariables(names: string[]): Promise<void> {
    await this.connect();

    const subscriptions = names
      .filter((name) => this.shouldUseCustomLVar(name))
      .map((name) => this.subscribeVariable(name));

    await Promise.allSettled(subscriptions);
  }

  readCachedVariables(names: string[]): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    for (const name of names) {
      const entry = this.lvarEntries.get(name);
      if (!entry) {
        continue;
      }

      if (entry.value !== null) {
        result[name] = entry.value;
      }
    }

    return result;
  }

  async setVariable(name: string, value: number | string | boolean): Promise<void> {
    await this.connect();

    if (!this.shouldUseCustomLVar(name)) {
      throw new Error(`Unsupported MobiFlight custom variable: ${name}`);
    }

    const formattedValue = typeof value === "boolean" ? (value ? 1 : 0) : value;
    await this.sendClientCommand(`MF.SimVars.Set.${formattedValue} (>L:${name})`);
  }

  async sendCommand(command: string): Promise<void> {
    await this.connect();
    await this.sendCommandInternal(command);
  }

  private async sendCommandInternal(command: string): Promise<void> {
    if (!this.commandChannel || !this.handle) {
      throw new Error("MobiFlight command channel is not ready.");
    }

    const buffer = new RawBuffer(this.commandChannel.size);
    buffer.writeString256(command);

    this.handle.setClientData(
      this.commandChannel.clientDataId,
      this.commandChannel.definitionId,
      0,
      1,
      this.commandChannel.size,
      buffer.getBuffer(),
    );
  }

  async sendClientCommand(command: string): Promise<void> {
    await this.connect();

    const channel = this.customChannels?.command;

    if (!channel || !this.handle) {
      await this.sendCommandInternal(command);
      return;
    }

    const buffer = new RawBuffer(channel.size);
    buffer.writeString256(command);

    this.handle.setClientData(
      channel.clientDataId,
      channel.definitionId,
      0,
      1,
      channel.size,
      buffer.getBuffer(),
    );
  }

  async waitForResponse(prefix: string, timeoutMs = 2000): Promise<string> {
    await this.connect();
    return await this.waitForResponseInternal(prefix, timeoutMs);
  }

  private async waitForResponseInternal(prefix: string, timeoutMs = 2000): Promise<string> {
    if (this.startupException) {
      throw this.startupException;
    }

    return await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for MobiFlight response: ${prefix}`));
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timeout);
      };

      this.pendingResponses.push({
        predicate: (value) => value.startsWith(prefix),
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });
    });
  }

  private async setupDefaultChannels(handle: ConnectionHandle): Promise<void> {
    this.commandChannel = {
      clientDataId: DEFAULT_COMMAND_CHANNEL_ID,
      definitionId: DEFAULT_COMMAND_DEFINITION_ID,
      requestId: DEFAULT_COMMAND_DEFINITION_ID,
      size: 256,
    };

    this.responseChannel = {
      clientDataId: DEFAULT_RESPONSE_CHANNEL_ID,
      definitionId: DEFAULT_RESPONSE_DEFINITION_ID,
      requestId: DEFAULT_RESPONSE_DEFINITION_ID,
      size: 256,
    };

    this.debug("mapping default channel MobiFlight.Command");
    handle.mapClientDataNameToID("MobiFlight.Command", this.commandChannel.clientDataId);
    this.debug("mapping default channel MobiFlight.Response");
    handle.mapClientDataNameToID("MobiFlight.Response", this.responseChannel.clientDataId);
    handle.addToClientDataDefinition(this.responseChannel.definitionId, 0, this.responseChannel.size);
    this.debug("subscribing default response channel");
    handle.requestClientData(
      this.responseChannel.clientDataId,
      this.responseChannel.requestId,
      this.responseChannel.definitionId,
      ClientDataPeriod.ON_SET,
      ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_CHANGED,
    );
  }

  private async setupDefaultLvarChannel(handle: ConnectionHandle): Promise<void> {
    this.defaultLvarChannel = {
      clientDataId: DEFAULT_RESPONSE_CHANNEL_ID + 1,
      definitionId: DEFAULT_CUSTOM_LVAR_DEFINITION_BASE_ID - 1,
      requestId: DEFAULT_CUSTOM_LVAR_DEFINITION_BASE_ID - 1,
      size: 4096,
    };

    this.debug("mapping default channel MobiFlight.LVars");
    handle.mapClientDataNameToID("MobiFlight.LVars", this.defaultLvarChannel.clientDataId);
  }

  private async registerCustomClient(handle: ConnectionHandle): Promise<void> {
    this.debug(`registering custom client ${MOBIFLIGHT_CLIENT_NAME}`);
    await this.sendCommandInternal(`MF.Clients.Add.${MOBIFLIGHT_CLIENT_NAME}`);
    await this.waitForResponseInternal(`MF.Clients.Add.${MOBIFLIGHT_CLIENT_NAME}.Finished`, MOBIFLIGHT_CUSTOM_CLIENT_TIMEOUT_MS);

    this.customChannels = {
      command: {
        clientDataId: DEFAULT_CUSTOM_CHANNEL_ID,
        definitionId: DEFAULT_CUSTOM_RESPONSE_DEFINITION_ID + 1,
        requestId: DEFAULT_CUSTOM_RESPONSE_DEFINITION_ID + 1,
        size: 256,
      },
      response: {
        clientDataId: DEFAULT_CUSTOM_CHANNEL_ID + 1,
        definitionId: DEFAULT_CUSTOM_RESPONSE_DEFINITION_ID,
        requestId: DEFAULT_CUSTOM_RESPONSE_DEFINITION_ID,
        size: 256,
      },
      lvars: {
        clientDataId: DEFAULT_CUSTOM_CHANNEL_ID + 2,
        definitionId: DEFAULT_CUSTOM_LVAR_DEFINITION_BASE_ID,
        requestId: DEFAULT_CUSTOM_LVAR_DEFINITION_BASE_ID,
        size: 4096,
      },
    };

    this.debug(`mapping custom channel ${MOBIFLIGHT_CLIENT_NAME}.Command`);
    handle.mapClientDataNameToID(`${MOBIFLIGHT_CLIENT_NAME}.Command`, this.customChannels.command.clientDataId);
    this.debug(`mapping custom channel ${MOBIFLIGHT_CLIENT_NAME}.Response`);
    handle.mapClientDataNameToID(`${MOBIFLIGHT_CLIENT_NAME}.Response`, this.customChannels.response.clientDataId);
    this.debug(`mapping custom channel ${MOBIFLIGHT_CLIENT_NAME}.LVars`);
    handle.mapClientDataNameToID(`${MOBIFLIGHT_CLIENT_NAME}.LVars`, this.customChannels.lvars.clientDataId);
    handle.createClientData(this.customChannels.command.clientDataId, this.customChannels.command.size, false);
    handle.createClientData(this.customChannels.response.clientDataId, this.customChannels.response.size, true);
    handle.createClientData(this.customChannels.lvars.clientDataId, this.customChannels.lvars.size, true);
    handle.addToClientDataDefinition(this.customChannels.response.definitionId, 0, this.customChannels.response.size);
    this.debug("subscribing custom response channel");
    handle.requestClientData(
      this.customChannels.response.clientDataId,
      this.customChannels.response.requestId,
      this.customChannels.response.definitionId,
      ClientDataPeriod.ON_SET,
      ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_CHANGED,
    );
  }

  private async tryRegisterCustomClient(handle: ConnectionHandle): Promise<boolean> {
    try {
      await this.registerCustomClient(handle);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.debug(`custom client registration failed: ${message}`);
      this.customChannels = null;
      return false;
    }
  }

  private async primeDefaultCommandChannel(): Promise<void> {
    // MobiFlight docs note the first command can be ignored after a fresh start.
    // Fire-and-forget one ping, wait briefly, then do strict ping/response checks.
    await this.sendCommandInternal("MF.Ping");
    await delay(MOBIFLIGHT_COMMAND_WARMUP_DELAY_MS);
  }

  private async pingWithRetry(): Promise<void> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= Math.max(MOBIFLIGHT_PING_RETRIES, 1); attempt += 1) {
      try {
        this.debug(`sending MF.Ping attempt ${attempt}/${Math.max(MOBIFLIGHT_PING_RETRIES, 1)}`);
        await this.sendCommandInternal("MF.Ping");
        await this.waitForResponseInternal("MF.Pong");
        this.debug("received MF.Pong");
        return;
      } catch (error) {
        lastError = error;
        this.debug(
          `MF.Ping attempt ${attempt} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (attempt < Math.max(MOBIFLIGHT_PING_RETRIES, 1)) {
          await delay(200);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async subscribeVariable(name: string): Promise<void> {
    if (!this.handle) {
      throw new Error("MobiFlight handle is not ready.");
    }

    if (this.subscribedNames.has(name)) {
      return;
    }

    this.subscribedNames.add(name);

    const requestId = DEFAULT_CUSTOM_LVAR_DEFINITION_BASE_ID + this.subscribedNames.size;
    const definitionId = requestId;
    this.lvarEntries.set(name, { requestId, value: null });

    this.handle.addToClientDataDefinition(definitionId, 0, 4);
    const lvarClientDataId = this.customChannels?.lvars.clientDataId ?? this.defaultLvarChannel?.clientDataId;
    if (!lvarClientDataId) {
      throw new Error("MobiFlight LVar channel is not ready.");
    }
    this.handle.requestClientData(
      lvarClientDataId,
      requestId,
      definitionId,
      ClientDataPeriod.ON_SET,
      ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_CHANGED,
    );

    await this.sendClientCommand(`MF.SimVars.Add.(L:${name})`);
    await this.waitForLVar(name, MOBIFLIGHT_LVAR_WAIT_TIMEOUT_MS);
  }

  private async waitForLVar(name: string, timeoutMs: number): Promise<void> {
    const cached = this.lvarEntries.get(name);
    if (cached?.value !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        cleanup();
        resolve();
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timeout);
        const queue = this.lvarWaiters.get(name);
        if (!queue) {
          return;
        }

        const index = queue.indexOf(done);
        if (index >= 0) {
          queue.splice(index, 1);
        }
      };

      const done = () => {
        cleanup();
        resolve();
      };

      const queue = this.lvarWaiters.get(name) ?? [];
      queue.push(done);
      this.lvarWaiters.set(name, queue);
    });
  }

  private attachHandlers(handle: ConnectionHandle): void {
    handle.on("clientData", (recv: RecvSimObjectData) => {
      const payload = this.readClientData(recv);
      if (!payload) {
        return;
      }

      if (payload.kind === "response") {
        this.handleResponse(payload.value);
        return;
      }

      this.handleLVar(payload.requestId, payload.value);
    });

    handle.on("exception", (exception: RecvException) => {
      if (exception.exceptionName === "ALREADY_CREATED") {
        return;
      }

      // Do not hard-fail bootstrap on raw UNRECOGNIZED_ID exceptions.
      // Other SimConnect traffic can emit these during startup; actual handshake
      // success/failure is determined by explicit MF response timeouts.

      console.warn(`MobiFlight WASM client exception: ${exception.exceptionName} [step=${this.bootstrapStep}]`);
    });

    handle.on("close", () => {
      this.connected = false;
      if (this.bootstrapState === "ready") {
        this.bootstrapState = "idle";
      }
    });
  }

  private readClientData(
    recv: RecvSimObjectData,
  ):
    | { kind: "response"; value: string }
    | { kind: "lvar"; requestId: number; value: number }
    | null {
    if (this.responseChannel && recv.requestID === this.responseChannel.requestId) {
      return {
        kind: "response",
        value: recv.data.readString256().replace(/\0.*$/, ""),
      };
    }

    if (this.customChannels && recv.requestID === this.customChannels.response.requestId) {
      return {
        kind: "response",
        value: recv.data.readString256().replace(/\0.*$/, ""),
      };
    }

    if (recv.requestID >= DEFAULT_CUSTOM_LVAR_DEFINITION_BASE_ID) {
      return {
        kind: "lvar",
        requestId: recv.requestID,
        value: recv.data.readFloat32(),
      };
    }

    return null;
  }

  private handleResponse(value: string): void {
    const pending = this.pendingResponses.find((entry) => entry.predicate(value));
    if (!pending) {
      return;
    }

    pending.resolve(value);
    this.pendingResponses = this.pendingResponses.filter((entry) => entry !== pending);
  }

  private handleLVar(requestId: number, value: number): void {
    for (const [name, entry] of this.lvarEntries.entries()) {
      if (entry.requestId !== requestId) {
        continue;
      }

      entry.value = value;
      this.lvarEntries.set(name, entry);

      const queue = this.lvarWaiters.get(name);
      if (queue) {
        this.lvarWaiters.delete(name);
        queue.forEach((done) => done());
      }

      break;
    }
  }

  private shouldUseCustomLVar(name: string): boolean {
    return name.startsWith("A32NX_");
  }

  private rejectPendingResponses(error: unknown): void {
    this.pendingResponses.splice(0).forEach((pending) => pending.reject(error));
  }

  private debug(message: string): void {
    if (!MOBIFLIGHT_WASM_DEBUG) {
      return;
    }

    console.log(`[MobiFlightDebug] ${message}`);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const sharedMobiFlightWasmClient = new MobiFlightWasmClient();

export function getMobiFlightWasmClient(): MobiFlightWasmClient {
  return sharedMobiFlightWasmClient;
}

export function isMobiFlightCustomLVar(name: string): boolean {
  return name.startsWith("A32NX_");
}
