import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import {
  type AckMessage,
  type AircraftSelection,
  type AircraftState,
  type Command,
  createInitialAircraftState,
  type RejectMessage,
  type SnapshotMessage,
  type StatePatchMessage,
  type ReadyMessage,
  type ClientCommandMessage,
} from "@sim/shared";
import { parseClientMessage, toJson } from "./protocol";

interface SimStateMessage {
  type: "sim.state";
  sentAt: string;
  state: AircraftState;
}

interface SimCommandMessage {
  type: "sim.command";
  commandId: string;
  issuedAt: string;
  command: Command;
}

interface SimHelloMessage {
  type: "sim.hello";
  clientId: string;
  aircraft?: AircraftSelection;
}

interface GatewaySimConfigureMessage {
  type: "sim.configure";
  aircraft: AircraftSelection;
}

interface SimCommandReceivedMessage {
  type: "sim.command.received";
  commandId: string;
  receivedAt: string;
}

interface SimCommandRejectedMessage {
  type: "sim.command.rejected";
  commandId: string;
  rejectedAt: string;
  message: string;
}

type SimToGatewayMessage =
  | SimHelloMessage
  | SimStateMessage
  | SimCommandReceivedMessage
  | SimCommandRejectedMessage;

type PendingCommand = {
  socket: WebSocket;
  timeout: NodeJS.Timeout;
};

export interface GatewayOptions {
  port?: number;
}

export async function startGateway(options: GatewayOptions = {}): Promise<() => Promise<void>> {
  const port = options.port ?? Number(process.env.GATEWAY_PORT ?? 8080);
  const commandTimeoutMs = Number(process.env.GATEWAY_COMMAND_TIMEOUT_MS ?? 3000);
  let latestState: AircraftState | null = null;
  let revision = 0;
  let latestAircraftSelection: AircraftSelection | null = null;

  const httpServer = createServer((request, response) => {
    if (request.url === "/health") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, revision, hasState: latestState !== null }));
      return;
    }

    response.writeHead(200, { "content-type": "text/plain" });
    response.end("Sim gateway running");
  });

  const wsServer = new WebSocketServer({ server: httpServer });
  const browserClients = new Set<WebSocket>();
  let simSocket: WebSocket | null = null;
  const pendingCommands = new Map<string, PendingCommand>();

  wsServer.on("connection", (socket, request) => {
    const pathname = getPathname(request);

    if (pathname === "/sim") {
      handleSimConnection({
        socket,
        onState: (state) => {
          latestState = state;
          revision += 1;
          broadcastToBrowsers(browserClients, {
            type: "snapshot",
            serverTime: new Date().toISOString(),
            state,
          });
        },
        onCommandReceived: (commandId) => {
          const pending = pendingCommands.get(commandId);
          if (!pending) {
            return;
          }

          pendingCommands.delete(commandId);
          clearTimeout(pending.timeout);
          const browserSocket = pending.socket;

          browserSocket.send(
            toJson({
              type: "ack",
              serverTime: new Date().toISOString(),
              commandId,
              state: latestState ?? createFallbackState(),
              message: "Command received by sim connector.",
            }),
          );
        },
        onCommandRejected: (commandId, message) => {
          const pending = pendingCommands.get(commandId);
          if (!pending) {
            return;
          }

          pendingCommands.delete(commandId);
          clearTimeout(pending.timeout);
          pending.socket.send(
            toJson({
              type: "reject",
              serverTime: new Date().toISOString(),
              commandId,
              message,
            }),
          );
        },
        onDisconnect: () => {
          if (simSocket === socket) {
            simSocket = null;
          }

          for (const [commandId, pending] of pendingCommands.entries()) {
            clearTimeout(pending.timeout);
            pending.socket.send(
              toJson({
                type: "reject",
                serverTime: new Date().toISOString(),
                commandId,
                message: "Sim connector disconnected before acknowledging command.",
              }),
            );
            pendingCommands.delete(commandId);
          }
        },
        onConnect: () => {
          if (simSocket && simSocket !== socket) {
            simSocket.close(1000, "A new sim connector connected.");
          }

          simSocket = socket;

          if (latestAircraftSelection) {
            socket.send(
              JSON.stringify({
                type: "sim.configure",
                aircraft: latestAircraftSelection,
              } satisfies GatewaySimConfigureMessage),
            );
          }
        },
      });
      return;
    }

    browserClients.add(socket);
    console.log(`Browser connected. Active browser clients: ${browserClients.size}`);

    socket.send(
      toJson({
        type: "ready",
        serverTime: new Date().toISOString(),
        profileId: latestState?.profileId ?? "awaiting-sim-connector",
      }),
    );

    if (latestState) {
      socket.send(
        toJson({
          type: "snapshot",
          serverTime: new Date().toISOString(),
          state: latestState,
        }),
      );
    }

    socket.on("message", async (raw) => {
      const message = parseClientMessage(raw.toString());

      if (!message) {
        socket.send(
          toJson({
            type: "reject",
            serverTime: new Date().toISOString(),
            commandId: randomUUID(),
            message: "Invalid message received.",
          }),
        );
        return;
      }

      if (message.type === "hello") {
        latestAircraftSelection = message.aircraft ?? latestAircraftSelection;

        if (simSocket && simSocket.readyState === WebSocket.OPEN && message.aircraft) {
          simSocket.send(
            JSON.stringify({
              type: "sim.configure",
              aircraft: message.aircraft,
            } satisfies GatewaySimConfigureMessage),
          );
        }

        return;
      }

      if (message.type === "configure") {
        latestAircraftSelection = message.aircraft;

        if (simSocket && simSocket.readyState === WebSocket.OPEN) {
          simSocket.send(
            JSON.stringify({
              type: "sim.configure",
              aircraft: message.aircraft,
            } satisfies GatewaySimConfigureMessage),
          );
        }

        return;
      }

      if (!simSocket || simSocket.readyState !== WebSocket.OPEN) {
        socket.send(
          toJson({
            type: "reject",
            serverTime: new Date().toISOString(),
            commandId: message.commandId,
            message: "Sim connector is not connected.",
          }),
        );
        return;
      }

      console.log("Gateway received command from browser", message.commandId, message.command);
      const timeout = setTimeout(() => {
        const pending = pendingCommands.get(message.commandId);
        if (!pending) {
          return;
        }

        pendingCommands.delete(message.commandId);
        pending.socket.send(
          toJson({
            type: "reject",
            serverTime: new Date().toISOString(),
            commandId: message.commandId,
            message: "Sim connector did not acknowledge command in time.",
          }),
        );
      }, commandTimeoutMs);

      pendingCommands.set(message.commandId, { socket, timeout });

      try {
        simSocket.send(
          JSON.stringify({
            type: "sim.command",
            commandId: message.commandId,
            issuedAt: message.issuedAt,
            command: message.command,
          } satisfies SimCommandMessage),
        );
      } catch (error) {
        const pending = pendingCommands.get(message.commandId);
        if (pending) {
          clearTimeout(pending.timeout);
          pendingCommands.delete(message.commandId);
        }

        socket.send(
          toJson({
            type: "reject",
            serverTime: new Date().toISOString(),
            commandId: message.commandId,
            message: "Gateway failed to forward command to sim connector.",
          }),
        );
        console.warn("Gateway failed to forward command to sim connector.");
        console.warn(error);
      }
    });

    socket.on("close", () => {
      browserClients.delete(socket);
      console.log(`Browser disconnected. Active browser clients: ${browserClients.size}`);
    });
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(port, () => resolve());
  });

  console.log(`Gateway listening on http://localhost:${port}`);

  return async () => {
    for (const client of browserClients) {
      client.close();
    }

    simSocket?.close();

    await new Promise<void>((resolve) => {
      wsServer.close(() => {
        httpServer.close(() => resolve());
      });
    });
  };
}

function createFallbackState(): AircraftState {
  return {
    ...createInitialAircraftState("awaiting-sim-connector"),
    connectionStatus: "connected",
    updatedAt: new Date().toISOString(),
  };
}

function handleSimConnection(params: {
  socket: WebSocket;
  onState: (state: AircraftState) => void;
  onCommandReceived: (commandId: string) => void;
  onCommandRejected: (commandId: string, message: string) => void;
  onDisconnect: () => void;
  onConnect: () => void;
}): void {
  const { socket, onState, onCommandReceived, onCommandRejected, onDisconnect, onConnect } = params;

  onConnect();
  console.log("Sim connector connected.");

  socket.on("message", (raw) => {
    const message = parseSimMessage(raw.toString());
    if (!message) {
      return;
    }

    if (message.type === "sim.hello") {
      console.log(`Sim connector hello from ${message.clientId}.`);
      return;
    }

    if (message.type === "sim.command.received") {
      console.log(`Sim connector confirmed command ${message.commandId}.`);
      onCommandReceived(message.commandId);
      return;
    }

    if (message.type === "sim.command.rejected") {
      console.log(`Sim connector rejected command ${message.commandId}.`);
      onCommandRejected(message.commandId, message.message);
      return;
    }

    onState(message.state);
  });

  socket.on("close", () => {
    console.log("Sim connector disconnected.");
    onDisconnect();
  });
}

function parseSimMessage(raw: string): SimToGatewayMessage | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isObject(parsed) || typeof parsed.type !== "string") {
    return null;
  }

  if (parsed.type === "sim.hello" && typeof parsed.clientId === "string") {
    return {
      type: "sim.hello",
      clientId: parsed.clientId,
    };
  }

  if (
    parsed.type === "sim.state" &&
    typeof parsed.sentAt === "string" &&
    isAircraftState(parsed.state)
  ) {
    return {
      type: "sim.state",
      sentAt: parsed.sentAt,
      state: parsed.state,
    };
  }

  if (
    parsed.type === "sim.command.received" &&
    typeof parsed.commandId === "string" &&
    typeof parsed.receivedAt === "string"
  ) {
    return {
      type: "sim.command.received",
      commandId: parsed.commandId,
      receivedAt: parsed.receivedAt,
    };
  }

  if (
    parsed.type === "sim.command.rejected" &&
    typeof parsed.commandId === "string" &&
    typeof parsed.rejectedAt === "string" &&
    typeof parsed.message === "string"
  ) {
    return {
      type: "sim.command.rejected",
      commandId: parsed.commandId,
      rejectedAt: parsed.rejectedAt,
      message: parsed.message,
    };
  }

  return null;
}

function isAircraftState(value: unknown): value is AircraftState {
  return isObject(value) && typeof value.profileId === "string";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getPathname(request: IncomingMessage): string {
  const url = request.url ?? "/";
  return new URL(url, "http://localhost").pathname;
}

function broadcastToBrowsers(
  clients: Set<WebSocket>,
  message: StatePatchMessage | ReadyMessage | SnapshotMessage | AckMessage | RejectMessage,
): void {
  const payload = JSON.stringify(message);

  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}
