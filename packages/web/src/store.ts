import { create } from "zustand";
import {
  type AircraftState,
  type AircraftSelection,
  type ClientConfigureMessage,
  type ClientCommandMessage,
  createInitialAircraftState,
} from "@sim/shared";
import { applyAircraftStatePatch, type Command, type ServerToClientMessage } from "@sim/shared";

type ConnectionStatus = AircraftState["connectionStatus"];

interface AircraftStore {
  connectionStatus: ConnectionStatus;
  state: AircraftState;
  lastMessage: string;
  connect: (url?: string) => void;
  disconnect: () => void;
  sendCommand: (command: Command) => void;
  setAircraftSelection: (aircraft: AircraftSelection) => void;
}

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let manualDisconnectRequested = false;
let connectionSequence = 0;
let selectedAircraft: AircraftSelection = "a320";
let pendingCommands: ClientCommandMessage[] = [];
let lastCommandFingerprint = "";
let lastCommandAtMs = 0;
const COMMAND_DEDUP_WINDOW_MS = 250;

function createClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function gatewayUrl(): string {
  if (import.meta.env.VITE_GATEWAY_WS_URL) {
    return import.meta.env.VITE_GATEWAY_WS_URL;
  }

  if (typeof window !== "undefined" && window.location.hostname) {
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const port = import.meta.env.VITE_GATEWAY_WS_PORT ?? "8080";
    return `${protocol}://${window.location.hostname}:${port}`;
  }

  return "ws://localhost:8080";
}

function isServerMessage(value: unknown): value is ServerToClientMessage {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }

  const messageType = (value as { type?: unknown }).type;
  return (
    messageType === "ready" ||
    messageType === "snapshot" ||
    messageType === "state.patch" ||
    messageType === "ack" ||
    messageType === "reject"
  );
}

export const useAircraftStore = create<AircraftStore>((set, get) => ({
  connectionStatus: "disconnected",
  state: createInitialAircraftState(),
  lastMessage: "Waiting to connect.",
  connect: (url = gatewayUrl()) => {
    manualDisconnectRequested = false;

    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) {
      return;
    }

    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    set({
      connectionStatus: "connecting",
      lastMessage: `Connecting to ${url}`,
      state: {
        ...get().state,
        connectionStatus: "connecting",
      },
    });

    const connectionId = ++connectionSequence;
    const connection = new WebSocket(url);
    socket = connection;

    connection.addEventListener("open", () => {
      if (socket !== connection || connectionSequence !== connectionId) {
        return;
      }

      set({
        connectionStatus: "connected",
        lastMessage: "Connected to the gateway.",
        state: {
          ...get().state,
          connectionStatus: "connected",
        },
      });

      if (connection.readyState !== WebSocket.OPEN) {
        return;
      }

      connection.send(
        JSON.stringify({
          type: "hello",
          clientId: createClientId(),
          aircraft: selectedAircraft,
        }),
      );

      connection.send(
        JSON.stringify({
          type: "configure",
          aircraft: selectedAircraft,
        } satisfies ClientConfigureMessage),
      );

      flushPendingCommands(connection);
    });

    connection.addEventListener("message", (event) => {
      if (socket !== connection || connectionSequence !== connectionId) {
        return;
      }

      let parsed: unknown;

      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        set({ lastMessage: "Received an invalid JSON message." });
        return;
      }

      if (!isServerMessage(parsed)) {
        return;
      }

      switch (parsed.type) {
        case "ready":
          set({ lastMessage: `Gateway ready for ${parsed.profileId}.` });
          return;
        case "snapshot":
          set({
            state: parsed.state,
            connectionStatus: "connected",
            lastMessage: "Snapshot received.",
          });
          return;
        case "state.patch":
          set({
            state: applyAircraftStatePatch(get().state, parsed.patch),
            lastMessage: "State patch received.",
          });
          return;
        case "ack":
          set({
            state: parsed.state,
            lastMessage: parsed.message,
          });
          return;
        case "reject":
          set({ lastMessage: parsed.message });
          return;
        default:
          return;
      }
    });

    connection.addEventListener("close", () => {
      if (socket === connection) {
        socket = null;
      }

      if (connectionSequence !== connectionId) {
        return;
      }

      const nextMessage = manualDisconnectRequested
        ? "Disconnected from the gateway."
        : "Disconnected from the gateway. Reconnecting...";

      set({
        connectionStatus: "disconnected",
        lastMessage: nextMessage,
        state: {
          ...get().state,
          connectionStatus: "disconnected",
        },
      });

      if (!manualDisconnectRequested) {
        scheduleReconnect(url);
      }
    });

    connection.addEventListener("error", () => {
      if (socket !== connection || connectionSequence !== connectionId) {
        return;
      }

      set({
        connectionStatus: "error",
        lastMessage: "WebSocket connection error.",
        state: {
          ...get().state,
          connectionStatus: "error",
        },
      });
    });
  },
  disconnect: () => {
    manualDisconnectRequested = true;
    connectionSequence += 1;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    socket?.close();
    socket = null;
  },
  sendCommand: (command) => {
    const now = Date.now();
    const fingerprint = JSON.stringify(command);
    if (
      fingerprint === lastCommandFingerprint &&
      now - lastCommandAtMs <= COMMAND_DEDUP_WINDOW_MS
    ) {
      return;
    }
    lastCommandFingerprint = fingerprint;
    lastCommandAtMs = now;

    const message: ClientCommandMessage = {
      type: "command",
      commandId: createClientId(),
      issuedAt: new Date().toISOString(),
      command,
    };

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      pendingCommands.push(message);
      set({ lastMessage: "Gateway is not connected. Command queued." });
      return;
    }

    try {
      socket.send(JSON.stringify(message));
      set({ lastMessage: "Command sent to the gateway." });
    } catch (error) {
      pendingCommands.push(message);
      set({ lastMessage: "Gateway send failed. Command queued." });
      console.warn("Failed to send command.", error);
    }
  },
  setAircraftSelection: (aircraft) => {
    selectedAircraft = aircraft;

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const message: ClientConfigureMessage = {
      type: "configure",
      aircraft,
    };

    socket.send(JSON.stringify(message));
    set({ lastMessage: `Selected aircraft set to ${aircraft.toUpperCase()}.` });
  },
}));

function flushPendingCommands(connection: WebSocket) {
  if (connection.readyState !== WebSocket.OPEN || pendingCommands.length === 0) {
    return;
  }

  const queued = pendingCommands;
  pendingCommands = [];

  for (const message of queued) {
    connection.send(JSON.stringify(message));
  }
}

function scheduleReconnect(url: string) {
  if (reconnectTimer) {
    return;
  }

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!manualDisconnectRequested) {
      useAircraftStore.getState().connect(url);
    }
  }, 1000);
}
