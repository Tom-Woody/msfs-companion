import { randomUUID } from "node:crypto";
import WebSocket, { WebSocketServer } from "ws";
import {
  applyAircraftStatePatch,
  cloneAircraftState,
  type AircraftSelection,
  type AircraftState,
  type Command,
} from "@sim/shared";
import { FBWA32NXAdapter } from "../adapters/fbw-a32nx";
import type { CommandOutcome } from "../adapter";
import { getMobiFlightWasmClient, isMobiFlightCustomLVar } from "./mobiflight-wasm";
import {
  createMobiFlightCapabilities,
  isMobiFlightBridgeClientMessage,
  type MobiFlightBackendStatus,
  type MobiFlightBridgeClientMessage,
  type MobiFlightBridgeCommandMessage,
  type MobiFlightBridgeCommandReceivedMessage,
  type MobiFlightBridgeCommandResultMessage,
  type MobiFlightBridgeErrorMessage,
  type MobiFlightBridgeHelloMessage,
  type MobiFlightBridgeReadyMessage,
  type MobiFlightBridgeSnapshotMessage,
  type MobiFlightBridgeStatePatchMessage,
} from "./mobiflight-transport";
import { MobiFlightBridge, type MobiFlightAction } from "./mobiflight";

const DEFAULT_MOBIFLIGHT_BRIDGE_PORT = Number(process.env.MOBIFLIGHT_BRIDGE_PORT ?? 8765);
const DEFAULT_MOBIFLIGHT_BRIDGE_HOST = process.env.MOBIFLIGHT_BRIDGE_HOST ?? "127.0.0.1";
const BRIDGE_COMMAND_TIMEOUT_MS = Number(process.env.MOBIFLIGHT_BRIDGE_COMMAND_TIMEOUT_MS ?? 3000);
const BRIDGE_BACKEND_CONNECT_TIMEOUT_MS = Number(process.env.MOBIFLIGHT_BRIDGE_CONNECT_TIMEOUT_MS ?? 2000);

type BridgeClientState = {
  id: string;
  socket: WebSocket;
  hello?: MobiFlightBridgeHelloMessage;
};

export interface MobiFlightBridgeServerOptions {
  host?: string;
  port?: number;
}

export class MobiFlightBridgeServer extends FBWA32NXAdapter {
  private readonly bridge = new MobiFlightBridge();
  private readonly mobiFlight = getMobiFlightWasmClient();
  private readonly clients = new Map<WebSocket, BridgeClientState>();
  private readonly heartbeatState = new WeakMap<WebSocket, boolean>();
  private server: WebSocketServer | null = null;
  private started = false;
  private backendConnecting = false;
  private unsubscribeStateChange: (() => void) | null = null;

  constructor(private readonly options: MobiFlightBridgeServerOptions = {}) {
    super();
    this.unsubscribeStateChange = this.onStateChange((state: AircraftState, patch: Partial<AircraftState>) => {
      this.broadcastStatePatch(state, patch);
    });
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }

    this.started = true;

    const host = this.options.host ?? DEFAULT_MOBIFLIGHT_BRIDGE_HOST;
    const port = this.options.port ?? DEFAULT_MOBIFLIGHT_BRIDGE_PORT;

    this.server = new WebSocketServer({ host, port });
    this.server.on("connection", (socket) => {
      const clientId = randomUUID();
      this.clients.set(socket, { id: clientId, socket });
      this.heartbeatState.set(socket, true);
      socket.on("pong", () => {
        this.heartbeatState.set(socket, true);
      });

      void this.ensureBackendConnected();

      socket.on("message", (raw) => {
        const message = parseBridgeClientMessage(raw.toString());
        if (!message) {
          this.sendError(socket, "Invalid bridge message received.");
          return;
        }

        if (message.type === "bridge.hello") {
          const clientState = this.clients.get(socket);
          if (clientState) {
            clientState.hello = message;
          }

          if (message.aircraft) {
            void this.configureAircraft(message.aircraft);
          }

          this.sendReady(socket, message);
          void this.ensureBackendConnected();
          return;
        }

        if (message.type === "bridge.configure") {
          void this.configureAircraft(message.aircraft);
          this.sendReady(socket);
          return;
        }

        void this.handleCommand(socket, message);
      });

      socket.on("close", () => {
        this.clients.delete(socket);
        this.heartbeatState.delete(socket);
      });

      socket.on("error", (error) => {
        console.warn("MobiFlight bridge client error.");
        console.warn(error);
      });
    });

    await new Promise<void>((resolve) => {
      this.server?.once("listening", () => resolve());
    });

    this.startHeartbeat();
    console.log(`MobiFlight bridge service listening on ws://${host}:${port}`);
  }

  async stop(): Promise<void> {
    this.started = false;
    this.stopHeartbeat();
    this.unsubscribeStateChange?.();
    this.unsubscribeStateChange = null;

    for (const client of this.clients.keys()) {
      client.close();
    }

    this.clients.clear();

    await this.disconnect().catch((error: unknown) => {
      console.warn("MobiFlight bridge failed to disconnect.");
      console.warn(error);
    });

    if (!this.server) {
      return;
    }

    const server = this.server;
    this.server = null;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  protected override async dispatchSimConnectCommand(command: Command): Promise<void> {
    const routedActions = this.bridge.routeCommand(command, this.state);

    if (routedActions) {
      await this.bridge.execute(routedActions, {
        set: (name, value) => this.dispatchCustomSet(name, value),
        trigger: (name, value) => this.strictTrigger(name, value),
        pulse: (name, value, holdMs) => this.dispatchCustomPulse(name, value, holdMs),
      });
      return;
    }

    await super.dispatchSimConnectCommand(command);
  }

  private async dispatchCustomSet(name: string, value: number | string | boolean): Promise<void> {
    if (isMobiFlightCustomLVar(name)) {
      await this.mobiFlight.setVariable(name, value);
      return;
    }

    await this.strictSet(name, value);
  }

  private async dispatchCustomPulse(
    name: string,
    value: number | string | boolean,
    holdMs: number,
  ): Promise<void> {
    await this.dispatchCustomSet(name, value);
    await new Promise((resolve) => setTimeout(resolve, holdMs));
    await this.dispatchCustomSet(name, false);
  }

  override async send(command: Command, commandId?: string): Promise<CommandOutcome> {
    const outcome = this.applyCommand(command);

    if (!outcome.accepted) {
      return {
        accepted: false,
        message: outcome.message,
        state: cloneAircraftState(this.state),
      };
    }

    const previousState = cloneAircraftState(this.state);
    const nextState = applyAircraftStatePatch(previousState, {
      ...outcome.patch,
      updatedAt: new Date().toISOString(),
    });

    try {
      await this.withCommandTimeout(this.dispatchSimConnectCommand(command), command);
    } catch (error) {
      console.warn("MobiFlight bridge dispatch failed.");
      console.warn(error);

      return {
        accepted: false,
        message: this.classifyDispatchError(error, command),
        state: cloneAircraftState(previousState),
      };
    }

    this.state = nextState;
    this.emitStateChange({
      ...outcome.patch,
      updatedAt: this.state.updatedAt,
    });

    return {
      accepted: true,
      message: outcome.message,
      state: cloneAircraftState(this.state),
      patch: outcome.patch,
    };
  }

  private async ensureBackendConnected(): Promise<void> {
    if (this.backendConnecting || this.connected || this.connecting) {
      return;
    }

    this.backendConnecting = true;

    try {
      await this.connect();
    } finally {
      this.backendConnecting = false;
    }
  }

  private async configureAircraft(_aircraft: AircraftSelection): Promise<void> {
    const nextProfileId = _aircraft === "a320" ? "mobiflight-a320" : "mobiflight-b737";
    if (this.state.profileId !== nextProfileId) {
      this.state = {
        ...this.state,
        profileId: nextProfileId,
        updatedAt: new Date().toISOString(),
      };

      this.emitStateChange({
        profileId: nextProfileId,
        updatedAt: this.state.updatedAt,
      });
    }

    if (!this.connected && !this.connecting) {
      await this.ensureBackendConnected();
    }
  }

  private async handleCommand(socket: WebSocket, message: MobiFlightBridgeCommandMessage): Promise<void> {
    try {
      await this.ensureBackendReady(message.command);
    } catch (error) {
      const outcomeMessage = this.classifyDispatchError(error, message.command);
      this.sendCommandResult(socket, message, false, outcomeMessage);
      return;
    }

    this.sendCommandReceived(socket, message);

    try {
      const outcome = await this.send(message.command, message.commandId);
      this.sendCommandResult(socket, message, outcome.accepted, outcome.message, outcome.patch);
    } catch (error) {
      this.sendError(socket, error instanceof Error ? error.message : "Unknown bridge execution error.");
    }
  }

  private sendReady(socket: WebSocket, hello?: MobiFlightBridgeHelloMessage): void {
    if (hello?.aircraft) {
      this.state.profileId = hello.aircraft === "a320" ? "mobiflight-a320" : "mobiflight-b737";
    }

    const ready: MobiFlightBridgeReadyMessage = {
      type: "bridge.ready",
      serverTime: new Date().toISOString(),
      profileId: this.state.profileId,
      state: cloneAircraftState(this.state),
      capabilities: createMobiFlightCapabilities(),
      backendStatus: this.getBackendStatus(),
    };

    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(ready));
      socket.send(
        JSON.stringify({
          type: "bridge.snapshot",
          serverTime: new Date().toISOString(),
          state: cloneAircraftState(this.state),
          backendStatus: this.getBackendStatus(),
        } satisfies MobiFlightBridgeSnapshotMessage),
      );
    }
  }

  private sendCommandReceived(socket: WebSocket, message: MobiFlightBridgeCommandMessage): void {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const received: MobiFlightBridgeCommandReceivedMessage = {
      type: "bridge.command.received",
      requestId: message.requestId,
      commandId: message.commandId,
      receivedAt: new Date().toISOString(),
    };

    socket.send(JSON.stringify(received));
  }

  private sendCommandResult(
    socket: WebSocket,
    message: MobiFlightBridgeCommandMessage,
    accepted: boolean,
    outcomeMessage: string,
    patch?: Partial<AircraftState>,
  ): void {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const result: MobiFlightBridgeCommandResultMessage = {
      type: "bridge.command.result",
      requestId: message.requestId,
      commandId: message.commandId,
      serverTime: new Date().toISOString(),
      accepted,
      message: outcomeMessage,
      state: cloneAircraftState(this.state),
      backendStatus: this.getBackendStatus(),
    };

    if (patch) {
      result.patch = patch;
    }

    socket.send(JSON.stringify(result));
  }

  private sendError(socket: WebSocket, message: string): void {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const error: MobiFlightBridgeErrorMessage = {
      type: "bridge.error",
      serverTime: new Date().toISOString(),
      message,
    };

    socket.send(JSON.stringify(error));
  }

  private broadcastStatePatch(state: AircraftState, patch: Partial<AircraftState>): void {
    const message: MobiFlightBridgeStatePatchMessage = {
      type: "bridge.state.patch",
      serverTime: new Date().toISOString(),
      patch,
      state: cloneAircraftState(state),
      backendStatus: this.getBackendStatus(),
    };

    const payload = JSON.stringify(message);

    for (const client of this.clients.values()) {
      if (client.socket.readyState === WebSocket.OPEN) {
        client.socket.send(payload);
      }
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        const socket = client.socket;
        if (socket.readyState !== WebSocket.OPEN) {
          continue;
        }

        if (!this.heartbeatState.get(socket)) {
          socket.terminate();
          continue;
        }

        this.heartbeatState.set(socket, false);
        socket.ping();
      }
    }, 5000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private heartbeatTimer: NodeJS.Timeout | null = null;

  private async strictSet(name: string, value: number | string | boolean): Promise<void> {
    if (!this.api) {
      throw new Error(`SimConnect API unavailable for set: ${name}`);
    }

    await this.api.set(name, value);
  }

  private async strictTrigger(name: string, value?: number): Promise<void> {
    if (!this.api) {
      throw new Error(`SimConnect API unavailable for trigger: ${name}`);
    }

    await this.api.trigger(name, value);
  }

  private async withCommandTimeout(dispatch: Promise<void>, command: Command): Promise<void> {
    let timeoutHandle: NodeJS.Timeout | null = null;

    try {
      await Promise.race([
        dispatch,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(
              new Error(
                `Bridge command timed out after ${BRIDGE_COMMAND_TIMEOUT_MS}ms for ${command.kind}.`,
              ),
            );
          }, BRIDGE_COMMAND_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private async ensureBackendReady(command: Command): Promise<void> {
    await this.withTimeout(
      this.ensureBackendConnected(),
      BRIDGE_BACKEND_CONNECT_TIMEOUT_MS,
      "Backend connect timeout.",
    );

    if (!this.connected || !this.api) {
      throw new Error("MobiFlight backend unavailable: SimConnect is not connected.");
    }

    if (!this.commandUsesCustomLVar(command)) {
      return;
    }

    const statusBefore = this.mobiFlight.getStatus();
    if (statusBefore.failed && (statusBefore.retryAfterMs ?? 0) > 0) {
      throw new Error(
        `MobiFlight handshake not ready: ${statusBefore.reason ?? "startup failed"}; retry in ${statusBefore.retryAfterMs}ms.`,
      );
    }

    await this.withTimeout(
      this.mobiFlight.connect(),
      BRIDGE_BACKEND_CONNECT_TIMEOUT_MS,
      "MobiFlight transport connect timeout.",
    );

    const statusAfter = this.mobiFlight.getStatus();
    if (!statusAfter.ready || !this.mobiFlight.isConnected) {
      throw new Error(
        `MobiFlight handshake not ready: ${statusAfter.reason ?? "custom transport is not connected."}`,
      );
    }
  }

  private commandUsesCustomLVar(command: Command): boolean {
    const actions = this.bridge.routeCommand(command, this.state);
    if (!actions) {
      return false;
    }

    return actions.some(
      (action: MobiFlightAction) => action.kind === "set" && isMobiFlightCustomLVar(action.name),
    );
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    let timeoutHandle: NodeJS.Timeout | null = null;

    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new Error(`${label} (${timeoutMs}ms)`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private classifyDispatchError(error: unknown, command: Command): string {
    if (!(error instanceof Error)) {
      return `Bridge dispatch failed for ${command.kind}.`;
    }

    if (/timed out after .* for/i.test(error.message)) {
      return `Bridge dispatch timeout for ${command.kind}: ${error.message}`;
    }

    if (/Timed out waiting for MobiFlight response|transport connect timeout/i.test(error.message)) {
      return `MobiFlight startup/connect timeout for ${command.kind}: ${error.message}`;
    }

    if (/handshake not ready|cooldown active/i.test(error.message)) {
      return `MobiFlight handshake not ready for ${command.kind}: ${error.message}`;
    }

    if (/backend unavailable|not connected|connect timeout/i.test(error.message)) {
      return `MobiFlight backend unavailable for ${command.kind}: ${error.message}`;
    }

    if (/Unsupported MobiFlight custom variable/i.test(error.message)) {
      return `Unsupported mapping for ${command.kind}: ${error.message}`;
    }

    return error.message;
  }

  private getBackendStatus(): MobiFlightBackendStatus {
    const status = this.mobiFlight.getStatus();

    const backendStatus: MobiFlightBackendStatus = {
      ready: status.ready,
      connecting: status.connecting,
      failed: status.failed,
    };

    if (status.reason) {
      backendStatus.lastError = status.reason;
    }

    if (status.lastAttemptAt) {
      backendStatus.lastAttemptAt = status.lastAttemptAt;
    }

    if (typeof status.retryAfterMs === "number") {
      backendStatus.retryAfterMs = status.retryAfterMs;
    }

    return backendStatus;
  }
}

function parseBridgeClientMessage(raw: string): MobiFlightBridgeClientMessage | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  return isMobiFlightBridgeClientMessage(parsed) ? parsed : null;
}

export async function startMobiFlightBridgeServer(
  options: MobiFlightBridgeServerOptions = {},
): Promise<MobiFlightBridgeServer> {
  const server = new MobiFlightBridgeServer(options);
  await server.start();
  return server;
}
