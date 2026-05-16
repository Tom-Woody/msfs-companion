import { getMobiFlightPythonClient } from "./mobiflight-python-client";
import { getMobiFlightWasmClient } from "./mobiflight-wasm";
import { getFsuipcWebSocketClient } from "./fsuipc-websocket-client";

export type MobiFlightBridgeMode = "wasm" | "python" | "fsuipc";

export type MobiFlightBridgeStatus = {
  mode: MobiFlightBridgeMode;
  ready: boolean;
  connecting: boolean;
  failed: boolean;
  state: string;
  reason?: string;
  retryAfterMs?: number;
  lastAttemptAt?: string;
};

const MOBIFLIGHT_BRIDGE_MODE = parseBridgeMode(process.env.MOBIFLIGHT_BRIDGE_MODE ?? "fsuipc");

export function getMobiFlightBridgeMode(): MobiFlightBridgeMode {
  return MOBIFLIGHT_BRIDGE_MODE;
}

export function getMobiFlightBridgeStatus(): MobiFlightBridgeStatus {
  if (MOBIFLIGHT_BRIDGE_MODE === "fsuipc") {
    const status = getFsuipcWebSocketClient().getStatus();
    const bridgeStatus: MobiFlightBridgeStatus = {
      mode: "fsuipc",
      ready: status.ready,
      connecting: status.connecting,
      failed: status.failed,
      state: status.state,
    };

    if (status.reason) {
      bridgeStatus.reason = status.reason;
    }

    if (typeof status.retryAfterMs === "number") {
      bridgeStatus.retryAfterMs = status.retryAfterMs;
    }

    if (status.lastAttemptAt) {
      bridgeStatus.lastAttemptAt = status.lastAttemptAt;
    }

    return bridgeStatus;
  }

  if (MOBIFLIGHT_BRIDGE_MODE === "python") {
    const health = getMobiFlightPythonClient().getHealth();
    const status: MobiFlightBridgeStatus = {
      mode: "python",
      ready: health.state === "ready",
      connecting: health.state === "starting" || health.state === "restarting",
      failed: health.state === "degraded",
      state: health.state,
    };

    if (health.lastError) {
      status.reason = health.lastError;
    }

    return status;
  }

  const status = getMobiFlightWasmClient().getStatus();
  const bridgeStatus: MobiFlightBridgeStatus = {
    mode: "wasm",
    ready: status.ready,
    connecting: status.connecting,
    failed: status.failed,
    state: status.ready ? "ready" : status.failed ? "failed" : status.connecting ? "connecting" : "idle",
  };

  if (status.reason) {
    bridgeStatus.reason = status.reason;
  }

  if (typeof status.retryAfterMs === "number") {
    bridgeStatus.retryAfterMs = status.retryAfterMs;
  }

  if (status.lastAttemptAt) {
    bridgeStatus.lastAttemptAt = status.lastAttemptAt;
  }

  return bridgeStatus;
}

export async function ensureMobiFlightBridgeReady(): Promise<void> {
  if (MOBIFLIGHT_BRIDGE_MODE === "fsuipc") {
    await getFsuipcWebSocketClient().connect();
    return;
  }

  if (MOBIFLIGHT_BRIDGE_MODE === "python") {
    await getMobiFlightPythonClient().connect();
    return;
  }

  await getMobiFlightWasmClient().connect();
}

export async function readMobiFlightVariables(names: string[]): Promise<Record<string, unknown>> {
  if (MOBIFLIGHT_BRIDGE_MODE === "fsuipc") {
    const client = getFsuipcWebSocketClient();
    await client.connect();
    return await client.getMany(names);
  }

  if (MOBIFLIGHT_BRIDGE_MODE === "python") {
    return await getMobiFlightPythonClient().getMany(names);
  }

  const client = getMobiFlightWasmClient();
  await client.connect();
  await client.ensureVariables(names);
  return client.readCachedVariables(names);
}

export async function readMobiFlightVariable(name: string): Promise<unknown> {
  const values = await readMobiFlightVariables([name]);
  return values[name];
}

export async function writeMobiFlightVariable(
  name: string,
  value: number | string | boolean,
): Promise<void> {
  if (MOBIFLIGHT_BRIDGE_MODE === "fsuipc") {
    await getFsuipcWebSocketClient().writeVariable(name, value);
    return;
  }

  if (MOBIFLIGHT_BRIDGE_MODE === "python") {
    const numeric = typeof value === "boolean" ? (value ? 1 : 0) : value;
    await getMobiFlightPythonClient().setExpr(`${numeric} (>L:${name})`);
    return;
  }

  await getMobiFlightWasmClient().setVariable(name, value);
}

function parseBridgeMode(value: string | undefined): MobiFlightBridgeMode {
  switch (value?.toLowerCase()) {
    case "fsuipc":
      return "fsuipc";
    case "python":
      return "python";
    case "wasm":
    default:
      return "wasm";
  }
}
