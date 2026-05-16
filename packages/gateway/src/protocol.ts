import type { ClientToServerMessage, Command, ServerToClientMessage } from "@sim/shared";
import { isCommandKind } from "@sim/shared";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseClientMessage(raw: string): ClientToServerMessage | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isObject(parsed) || typeof parsed.type !== "string") {
    return null;
  }

  if (parsed.type === "hello" && typeof parsed.clientId === "string") {
    return {
      type: "hello",
      clientId: parsed.clientId,
      ...(parsed.aircraft === "a320" || parsed.aircraft === "b737"
        ? { aircraft: parsed.aircraft }
        : {}),
    };
  }

  if (parsed.type === "configure" && (parsed.aircraft === "a320" || parsed.aircraft === "b737")) {
    return {
      type: "configure",
      aircraft: parsed.aircraft,
    };
  }

  if (
    parsed.type === "command" &&
    typeof parsed.commandId === "string" &&
    typeof parsed.issuedAt === "string" &&
    isObject(parsed.command) &&
    typeof parsed.command.kind === "string" &&
    isCommandKind(parsed.command.kind)
  ) {
    return {
      type: "command",
      commandId: parsed.commandId,
      issuedAt: parsed.issuedAt,
      command: parsed.command as Command,
    };
  }

  return null;
}

export function toJson(message: ServerToClientMessage): string {
  return JSON.stringify(message);
}
