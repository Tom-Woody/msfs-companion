import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import WebSocket from "ws";
import {
  applyAircraftStatePatch,
  cloneAircraftState,
  createInitialAircraftState,
  type AircraftState,
  type Command,
} from "@sim/shared";
import type { CommandOutcome, SimConnectorAdapter } from "../adapter";
import {
  isMobiFlightBridgeClientMessage,
  type MobiFlightBridgeCommandMessage,
  type MobiFlightBridgeCommandResultMessage,
  type MobiFlightBridgeCommandReceivedMessage,
  type MobiFlightBridgeClientMessage,
  type MobiFlightBridgeErrorMessage,
  type MobiFlightBridgeReadyMessage,
  type MobiFlightBridgeRejectMessage,
  type MobiFlightBridgeSnapshotMessage,
  type MobiFlightBridgeStatePatchMessage,
} from "../bridge/mobiflight-transport";

const DEFAULT_MOBIFLIGHT_BRIDGE_URL = process.env.MOBIFLIGHT_BRIDGE_URL ?? "ws://127.0.0.1:8765";

type PendingRequest = {
  resolve: (outcome: CommandOutcome) => void;
  reject: (error: unknown) => void;
};

export class MobiFlightAdapter implements SimConnectorAdapter {
  private readonly events = new EventEmitter();
  private socket: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connectPromise: Promise<void> | null = null;
  private manualDisconnect = false;
  private connectionSequence = 0;
  private pending = new Map<string, PendingRequest>();
  private state = createInitialAircraftState("mobiflight-a320");

  getSnapshot(): AircraftState {
    return cloneAircraftState(this.state);
  }

  async connect(): Promise<void> {
    if (this.connectPromise) {
      return this.connectPromise;
    }

    if (this.socket?.readyState === WebSocket.OPEN) {
      return;
    }

    this.manualDisconnect = false;
    this.connectPromise = this.openConnection();

    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.connectionSequence += 1;
    this.clearReconnectTimer();
    this.rejectPending(new Error("MobiFlight bridge disconnected."));

    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.close();
    }

    this.socket = null;
    this.setConnectionStatus("disconnected");
    this.emitStateChange({
      updatedAt: new Date().toISOString(),
    });
  }

  async send(command: Command, commandId?: string): Promise<CommandOutcome> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return {
        accepted: false,
        message: "MobiFlight bridge is not connected.",
        state: cloneAircraftState(this.state),
      };
    }

    const requestId = commandId ?? randomUUID();

    return await new Promise<CommandOutcome>((resolve) => {
      this.pending.set(requestId, {
        resolve,
        reject: () => {
          resolve({
            accepted: false,
            message: "MobiFlight bridge connection closed before the command completed.",
            state: cloneAircraftState(this.state),
          });
        },
      });

      const message: MobiFlightBridgeCommandMessage = {
        type: "bridge.command",
        requestId,
        commandId: commandId ?? requestId,
        issuedAt: new Date().toISOString(),
        command,
      };

      this.socket?.send(JSON.stringify(message));
    });
  }

  onStateChange(listener: (state: AircraftState, patch: Partial<AircraftState>) => void): () => void {
    this.events.on("stateChange", listener);
    return () => {
      this.events.off("stateChange", listener);
    };
  }

  private async openConnection(): Promise<void> {
    return await new Promise<void>((resolve, reject) => {
      const connectionId = ++this.connectionSequence;
      const connection = new WebSocket(DEFAULT_MOBIFLIGHT_BRIDGE_URL);
      this.socket = connection;
      this.setConnectionStatus("connecting");
      let readyReceived = false;

      connection.on("open", () => {
        if (this.socket !== connection || this.connectionSequence !== connectionId) {
          return;
        }

        connection.send(
          JSON.stringify({
            type: "bridge.hello",
            clientId: randomUUID(),
            aircraft: "a320",
          } satisfies MobiFlightBridgeClientMessage),
        );
      });

      connection.on("message", (raw) => {
        if (this.socket !== connection || this.connectionSequence !== connectionId) {
          return;
        }

        const message = parseBridgeMessage(raw.toString());
        if (!message) {
          return;
        }

        if (message.type === "bridge.ready") {
          this.applySnapshot(message);
          this.setConnectionStatus("connected");
          readyReceived = true;
          resolve();
          return;
        }

        if (message.type === "bridge.snapshot") {
          this.applySnapshot(message);
          return;
        }

        if (message.type === "bridge.state.patch") {
          this.applyPatch(message);
          return;
        }

        if (message.type === "bridge.command.received") {
          return;
        }

        if (message.type === "bridge.command.result") {
          this.applyCommandResult(message);
          return;
        }

        if (message.type === "bridge.reject") {
          this.resolvePending(message.requestId, {
            accepted: false,
            message: message.message,
            state: cloneAircraftState(this.state),
          });
          return;
        }

        if (message.type === "bridge.error") {
          this.setConnectionStatus("error");
        }
      });

      connection.on("close", () => {
        if (this.socket === connection) {
          this.socket = null;
        }

        if (this.connectionSequence !== connectionId) {
          return;
        }

        this.setConnectionStatus("disconnected");
        this.rejectPending(new Error("MobiFlight bridge connection closed."));

        if (this.manualDisconnect) {
          if (!readyReceived) {
            reject(new Error("MobiFlight bridge connection closed before it became ready."));
            return;
          }

          resolve();
          return;
        }

        if (!readyReceived) {
          reject(new Error("MobiFlight bridge connection closed before it became ready."));
          return;
        }

        this.scheduleReconnect();
      });

      connection.on("error", (error) => {
        if (this.socket !== connection || this.connectionSequence !== connectionId) {
          return;
        }

        this.setConnectionStatus("error");
        reject(error);
      });
    });
  }

  private applySnapshot(message: MobiFlightBridgeReadyMessage | MobiFlightBridgeSnapshotMessage): void {
    this.updateState(message.state);
  }

  private applyPatch(message: MobiFlightBridgeStatePatchMessage): void {
    this.updateState(applyAircraftStatePatch(this.state, message.patch));
  }

  private applyCommandResult(message: MobiFlightBridgeCommandResultMessage): void {
    const outcome: CommandOutcome = {
      accepted: message.accepted,
      message: message.message,
      state: message.state,
    };

    if (message.patch) {
      outcome.patch = message.patch;
    }

    this.resolvePending(message.requestId, outcome);

    this.updateState(message.state, message.patch);
  }

  private resolvePending(requestId: string, outcome: CommandOutcome): void {
    const pending = this.pending.get(requestId);
    if (!pending) {
      return;
    }

    this.pending.delete(requestId);
    pending.resolve(outcome);
  }

  private rejectPending(error: unknown): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }

    this.pending.clear();
  }

  private updateState(nextState: AircraftState, patch?: Partial<AircraftState>): void {
    if (nextState.updatedAt === this.state.updatedAt && nextState.profileId === this.state.profileId) {
      return;
    }

    this.state = cloneAircraftState(nextState);
    this.emitStateChange({
      ...(patch ?? {}),
      updatedAt: this.state.updatedAt,
    });
  }

  private emitStateChange(patch: Partial<AircraftState>): void {
    this.events.emit("stateChange", cloneAircraftState(this.state), patch);
  }

  private setConnectionStatus(connectionStatus: AircraftState["connectionStatus"]): void {
    if (this.state.connectionStatus === connectionStatus) {
      return;
    }

    this.state = {
      ...this.state,
      connectionStatus,
      updatedAt: new Date().toISOString(),
    };

    this.emitStateChange({
      connectionStatus,
      updatedAt: this.state.updatedAt,
    });
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch((error: unknown) => {
        console.warn("MobiFlight bridge reconnect failed.");
        console.warn(error);
      });
    }, 1000);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

function parseBridgeMessage(
  raw: string,
):
  | MobiFlightBridgeReadyMessage
  | MobiFlightBridgeSnapshotMessage
  | MobiFlightBridgeStatePatchMessage
  | MobiFlightBridgeCommandReceivedMessage
  | MobiFlightBridgeCommandResultMessage
  | MobiFlightBridgeRejectMessage
  | MobiFlightBridgeErrorMessage
  | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isMobiFlightBridgeClientMessage(parsed) && typeof parsed === "object" && parsed !== null && "type" in parsed) {
    const messageType = (parsed as { type?: unknown }).type;

    if (
      messageType === "bridge.ready" &&
      typeof (parsed as { serverTime?: unknown }).serverTime === "string" &&
      typeof (parsed as { profileId?: unknown }).profileId === "string" &&
      typeof (parsed as { state?: unknown }).state === "object" &&
      typeof (parsed as { capabilities?: unknown }).capabilities === "object"
    ) {
      return parsed as MobiFlightBridgeReadyMessage;
    }

    if (
      messageType === "bridge.snapshot" &&
      typeof (parsed as { serverTime?: unknown }).serverTime === "string" &&
      typeof (parsed as { state?: unknown }).state === "object"
    ) {
      return parsed as MobiFlightBridgeSnapshotMessage;
    }

    if (
      messageType === "bridge.state.patch" &&
      typeof (parsed as { serverTime?: unknown }).serverTime === "string" &&
      typeof (parsed as { patch?: unknown }).patch === "object" &&
      typeof (parsed as { state?: unknown }).state === "object"
    ) {
      return parsed as MobiFlightBridgeStatePatchMessage;
    }

    if (
      messageType === "bridge.command.received" &&
      typeof (parsed as { requestId?: unknown }).requestId === "string" &&
      typeof (parsed as { commandId?: unknown }).commandId === "string" &&
      typeof (parsed as { receivedAt?: unknown }).receivedAt === "string"
    ) {
      return parsed as MobiFlightBridgeCommandReceivedMessage;
    }

    if (
      messageType === "bridge.command.result" &&
      typeof (parsed as { requestId?: unknown }).requestId === "string" &&
      typeof (parsed as { commandId?: unknown }).commandId === "string" &&
      typeof (parsed as { serverTime?: unknown }).serverTime === "string" &&
      typeof (parsed as { accepted?: unknown }).accepted === "boolean" &&
      typeof (parsed as { message?: unknown }).message === "string" &&
      typeof (parsed as { state?: unknown }).state === "object"
    ) {
      return parsed as MobiFlightBridgeCommandResultMessage;
    }

    if (
      messageType === "bridge.reject" &&
      typeof (parsed as { requestId?: unknown }).requestId === "string" &&
      typeof (parsed as { serverTime?: unknown }).serverTime === "string" &&
      typeof (parsed as { message?: unknown }).message === "string"
    ) {
      return parsed as MobiFlightBridgeRejectMessage;
    }

    if (
      messageType === "bridge.error" &&
      typeof (parsed as { serverTime?: unknown }).serverTime === "string" &&
      typeof (parsed as { message?: unknown }).message === "string"
    ) {
      return parsed as MobiFlightBridgeErrorMessage;
    }
  }

  return null;
}
