import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import {
  cloneAircraftState,
  type AircraftSelection,
  type AircraftState,
  type Command,
  isCommandKind,
} from "@sim/shared";
import { createPlaceholderSimConnectConnector } from "./placeholder-simconnect";
import {
  createSimConnectorAdapter,
  createSimConnectorAdapterForSelection,
  shouldFallbackToPlaceholder,
} from "./runtime";
import { ensureMobiFlightBridgeReady, getMobiFlightBridgeMode, getMobiFlightBridgeStatus } from "./bridge/mobiflight-access";
import { toGatewayJson, toJson } from "./protocol";
import type { CommandOutcome, SimConnectorAdapter } from "./adapter";

const DEFAULT_GATEWAY_URL = "ws://localhost:8080/sim";
const COMMAND_TIMEOUT_MS = Number(process.env.SIM_CONNECTOR_COMMAND_TIMEOUT_MS ?? 12000);

export class MockSimConnectorService {
  private socket: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private adapterSelection = createSimConnectorAdapter();
  private adapter: SimConnectorAdapter = this.adapterSelection.adapter;
  private unsubscribeAdapter: (() => void) | null = null;
  private currentAircraftSelection: AircraftSelection = "a320";
  private mobiFlightBootPromise: Promise<void> | null = null;

  start(): void {
    this.stopping = false;
    this.logStartupSelection();
    this.mobiFlightBootPromise = this.startMobiFlightBridgeIfEnabled();
    this.subscribeToAdapter();
    this.connect();
  }

  stop(): void {
    this.stopping = true;
    this.clearReconnectTimer();
    this.unsubscribeAdapter?.();
    this.unsubscribeAdapter = null;
    void this.adapter.disconnect();

    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.close();
    }
  }

  private subscribeToAdapter(): void {
    if (this.unsubscribeAdapter) {
      return;
    }

    this.unsubscribeAdapter = this.adapter.onStateChange((state) => {
      this.broadcastState(state);
    });
  }

  private async replaceAdapterWithPlaceholder(reason: unknown): Promise<void> {
    if (this.adapterSelection.mode !== "auto" || !shouldFallbackToPlaceholder(reason)) {
      return;
    }

    console.warn("SimConnect adapter unavailable. Falling back to the placeholder adapter.");
    console.warn(reason);

    this.unsubscribeAdapter?.();
    this.unsubscribeAdapter = null;

    await this.adapter.disconnect().catch((error: unknown) => {
      console.warn("Sim connector adapter failed to disconnect.");
      console.warn(error);
    });

    this.adapterSelection = {
      adapter: createPlaceholderSimConnectConnector(),
      mode: "placeholder",
    };
    this.adapter = this.adapterSelection.adapter;
    this.subscribeToAdapter();

    if (this.socket?.readyState === WebSocket.OPEN) {
      void this.adapter.connect().catch((error: unknown) => {
        console.error("Placeholder sim connector failed to connect.");
        console.error(error);
      });
    }
  }

  private connect(): void {
    this.clearReconnectTimer();

    const gatewayUrl = process.env.GATEWAY_SIM_WS_URL ?? DEFAULT_GATEWAY_URL;
    const gatewaySocket = new WebSocket(gatewayUrl);
    this.socket = gatewaySocket;

    gatewaySocket.on("open", () => {
      if (this.socket !== gatewaySocket) {
        return;
      }

      console.log(`Sim connector connected to ${gatewayUrl}`);

      gatewaySocket.send(
        toGatewayJson({
          type: "sim.hello",
          clientId: randomUUID(),
          aircraft: this.currentAircraftSelection,
        }),
      );

      void this.connectAdapterAfterMobiFlightBoot();
    });

    gatewaySocket.on("close", () => {
      if (this.socket !== gatewaySocket) {
        return;
      }

      this.socket = null;

      if (this.stopping) {
        return;
      }

      console.log("Sim connector disconnected from gateway.");

      void this.adapter.disconnect().catch((error: unknown) => {
        console.error("Sim connector adapter failed to disconnect.");
        console.error(error);
      });

      this.scheduleReconnect();
    });

    gatewaySocket.on("error", (error: unknown) => {
      if (this.socket !== gatewaySocket) {
        return;
      }

      console.error("Sim connector websocket error.");
      console.error(error);
    });

    gatewaySocket.on("message", (raw) => {
      if (this.socket !== gatewaySocket) {
        return;
      }

      const message = parseGatewayMessage(raw.toString());

      if (!message || message.type === "sim.hello") {
        return;
      }

      if (message.type === "sim.configure") {
        void this.configureAdapter(message.aircraft);
        return;
      }

      void this.handleCommand(gatewaySocket, message.commandId, message.command);
    });
  }

  private async configureAdapter(aircraft: AircraftSelection): Promise<void> {
    this.currentAircraftSelection = aircraft;

    if (this.adapterSelection.mode === "placeholder") {
      return;
    }

    const nextAdapter = createSimConnectorAdapterForSelection(this.adapterSelection.mode, aircraft);
    if (this.adapterSelection.adapter.constructor === nextAdapter.constructor) {
      return;
    }

    this.unsubscribeAdapter?.();
    this.unsubscribeAdapter = null;

    await this.adapter.disconnect().catch((error: unknown) => {
      console.warn("Sim connector adapter failed to disconnect during aircraft switch.");
      console.warn(error);
    });

    this.adapterSelection = {
      adapter: nextAdapter,
      mode: this.adapterSelection.mode,
    };
    this.adapter = nextAdapter;
    this.subscribeToAdapter();

    if (this.socket?.readyState === WebSocket.OPEN) {
      void this.adapter.connect().catch((error: unknown) => {
        console.error("Sim connector adapter failed to connect during aircraft switch.");
        console.error(error);
      });
    }
  }

  private async handleCommand(
    gatewaySocket: WebSocket,
    commandId: string,
    command: Command,
  ): Promise<void> {
    const outcome = await this.withCommandTimeout(this.adapter.send(command, commandId), commandId);

    if (this.socket !== gatewaySocket || gatewaySocket.readyState !== WebSocket.OPEN) {
      return;
    }

    if (!outcome.accepted) {
      console.log("Sim connector rejected command", commandId, outcome.message);
      gatewaySocket.send(
        toJson({
          type: "sim.command.rejected",
          commandId,
          rejectedAt: new Date().toISOString(),
          message: outcome.message,
        }),
      );
      return;
    } else {
      console.log("Sim connector received command", commandId, command);
    }

    gatewaySocket.send(
      toJson({
        type: "sim.command.received",
        commandId,
        receivedAt: new Date().toISOString(),
      }),
    );
  }

  private async withCommandTimeout(
    promise: Promise<CommandOutcome>,
    commandId: string,
  ): Promise<CommandOutcome> {
    let timeoutHandle: NodeJS.Timeout | null = null;

    try {
      return await Promise.race<CommandOutcome>([
        promise,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new Error(`Command ${commandId} timed out after ${COMMAND_TIMEOUT_MS}ms.`));
          }, COMMAND_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Command failed to complete.";
      return {
        accepted: false,
        message,
        state: cloneAircraftState(this.adapter.getSnapshot()),
      };
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private broadcastState(state: AircraftState): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    this.socket.send(
      toJson({
        type: "sim.state",
        sentAt: new Date().toISOString(),
        state: cloneAircraftState(state),
      }),
    );
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, 1000);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private logStartupSelection(): void {
    const configuredBackend = process.env.SIM_CONNECTOR_BACKEND ?? process.env.SIM_CONNECTOR_MODE ?? "auto";
    console.log(
      `Sim connector backend configured=${configuredBackend}, selectedMode=${this.adapterSelection.mode}, adapter=${this.adapter.constructor.name}.`,
    );
    console.log(`Sim connector command timeout=${COMMAND_TIMEOUT_MS}ms.`);
    const bridgeMode = getMobiFlightBridgeMode();
    const bridgeStatus = getMobiFlightBridgeStatus();
    console.log(
      `FBW local-var bridge mode=${bridgeMode}, state=${bridgeStatus.state}, maxInFlight=${process.env.MOBIFLIGHT_PYTHON_MAX_IN_FLIGHT ?? "100"}, requestTimeoutMs=${process.env.MOBIFLIGHT_PYTHON_REQUEST_TIMEOUT_MS ?? "2000"}.`,
    );
  }

  private async connectAdapterAfterMobiFlightBoot(): Promise<void> {
    try {
      await this.mobiFlightBootPromise;
    } catch {
      // Bridge boot outcome is already logged in startMobiFlightBridgeIfEnabled.
    }

    await this.adapter.connect().catch((error: unknown) => {
      console.error("Sim connector adapter failed to connect.");
      console.error(error);
      void this.replaceAdapterWithPlaceholder(error);
    });
  }

  private async startMobiFlightBridgeIfEnabled(): Promise<void> {
    try {
      await ensureMobiFlightBridgeReady();
      const status = getMobiFlightBridgeStatus();
      console.log(`FBW local-var bridge ready, mode=${status.mode}, state=${status.state}.`);
    } catch (error) {
      const status = getMobiFlightBridgeStatus();
      console.warn("FBW local-var bridge did not start during service boot.");
      console.warn(`FBW local-var bridge degraded-startup mode=${status.mode} state=${status.state}.`);
      console.warn(error);
    }
  }
}

function parseGatewayMessage(raw: string):
  | {
      type: "sim.command";
      commandId: string;
      issuedAt: string;
      command: Command;
    }
  | {
      type: "sim.hello";
      clientId: string;
    }
  | {
      type: "sim.configure";
      aircraft: AircraftSelection;
    }
  | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("type" in parsed) ||
    typeof (parsed as { type?: unknown }).type !== "string"
  ) {
    return null;
  }

  if ((parsed as { type: unknown }).type === "sim.hello") {
    const hello = parsed as { clientId?: unknown };
    if (typeof hello.clientId === "string") {
      return {
        type: "sim.hello",
        clientId: hello.clientId,
      };
    }

    return null;
  }

  if ((parsed as { type: unknown }).type === "sim.configure") {
    const configure = parsed as { aircraft?: unknown };
    if (configure.aircraft === "a320" || configure.aircraft === "b737") {
      return {
        type: "sim.configure",
        aircraft: configure.aircraft,
      };
    }

    return null;
  }

  if (
    (parsed as { type: unknown }).type === "sim.command" &&
    typeof (parsed as { commandId?: unknown }).commandId === "string" &&
    typeof (parsed as { issuedAt?: unknown }).issuedAt === "string"
  ) {
    const command = (parsed as { command?: { kind?: string } }).command;

    if (!command || typeof command.kind !== "string" || !isCommandKind(command.kind)) {
      return null;
    }

    return parsed as {
      type: "sim.command";
      commandId: string;
      issuedAt: string;
      command: Command;
    };
  }

  return null;
}

export function startSimConnector(): MockSimConnectorService {
  const service = new MockSimConnectorService();
  service.start();
  return service;
}

export const startMockSimConnector = startSimConnector;
