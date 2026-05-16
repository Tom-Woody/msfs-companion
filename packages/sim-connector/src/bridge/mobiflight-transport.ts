import type { AircraftSelection, AircraftState, Command } from "@sim/shared";

export interface MobiFlightBridgeCapabilities {
  bridgeName: string;
  transport: "websocket";
  supportedControls: string[];
  fallbackControls: string[];
  unsupportedControls: string[];
}

export interface MobiFlightBackendStatus {
  ready: boolean;
  connecting: boolean;
  failed: boolean;
  lastError?: string;
  lastAttemptAt?: string;
  retryAfterMs?: number;
}

export interface MobiFlightBridgeHelloMessage {
  type: "bridge.hello";
  clientId: string;
  aircraft?: AircraftSelection;
}

export interface MobiFlightBridgeConfigureMessage {
  type: "bridge.configure";
  aircraft: AircraftSelection;
}

export interface MobiFlightBridgeReadyMessage {
  type: "bridge.ready";
  serverTime: string;
  profileId: string;
  state: AircraftState;
  capabilities: MobiFlightBridgeCapabilities;
  backendStatus?: MobiFlightBackendStatus;
}

export interface MobiFlightBridgeSnapshotMessage {
  type: "bridge.snapshot";
  serverTime: string;
  state: AircraftState;
  backendStatus?: MobiFlightBackendStatus;
}

export interface MobiFlightBridgeStatePatchMessage {
  type: "bridge.state.patch";
  serverTime: string;
  patch: Partial<AircraftState>;
  state: AircraftState;
  backendStatus?: MobiFlightBackendStatus;
}

export interface MobiFlightBridgeCommandMessage {
  type: "bridge.command";
  requestId: string;
  commandId: string;
  issuedAt: string;
  command: Command;
}

export interface MobiFlightBridgeCommandReceivedMessage {
  type: "bridge.command.received";
  requestId: string;
  commandId: string;
  receivedAt: string;
}

export interface MobiFlightBridgeCommandResultMessage {
  type: "bridge.command.result";
  requestId: string;
  commandId: string;
  serverTime: string;
  accepted: boolean;
  message: string;
  state: AircraftState;
  patch?: Partial<AircraftState>;
  backendStatus?: MobiFlightBackendStatus;
}

export interface MobiFlightBridgeRejectMessage {
  type: "bridge.reject";
  requestId: string;
  serverTime: string;
  message: string;
}

export interface MobiFlightBridgeErrorMessage {
  type: "bridge.error";
  serverTime: string;
  message: string;
}

export type MobiFlightBridgeServerMessage =
  | MobiFlightBridgeReadyMessage
  | MobiFlightBridgeSnapshotMessage
  | MobiFlightBridgeStatePatchMessage
  | MobiFlightBridgeCommandReceivedMessage
  | MobiFlightBridgeCommandResultMessage
  | MobiFlightBridgeRejectMessage
  | MobiFlightBridgeErrorMessage;

export type MobiFlightBridgeClientMessage =
  | MobiFlightBridgeHelloMessage
  | MobiFlightBridgeConfigureMessage
  | MobiFlightBridgeCommandMessage;

export function createMobiFlightCapabilities(): MobiFlightBridgeCapabilities {
  return {
    bridgeName: "mobi-flight-bridge",
    transport: "websocket",
    supportedControls: [
      "overhead.setElectricalSwitch",
      "overhead.apu.toggleMaster",
      "overhead.apu.toggleAvailability",
      "overhead.fuel.togglePump",
      "overhead.light.setMode",
    ],
    fallbackControls: [
      "fcu.axis.setMode",
      "fcu.axis.setValue",
      "fcu.speed.setDisplayMode",
      "fcu.heading.setDisplayMode",
      "fcu.verticalSpeed.setDisplayMode",
      "fcu.altitude.setStep",
      "fcu.flightDirector.toggle",
      "fcu.autoThrottle.toggle",
      "fcu.autopilot.toggle",
      "autopilot.setHeading",
      "autopilot.setAltitude",
      "autopilot.setVerticalSpeed",
      "autopilot.setSpeed",
      "autopilot.toggle",
      "pedestal.speedBrake.setPosition",
      "pedestal.flaps.setPosition",
      "pedestal.throttle.setDetent",
      "pedestal.engineMaster.toggle",
      "pedestal.engineMode.set",
      "pedestal.apu.toggleMaster",
      "pedestal.apu.toggleStart",
      "pedestal.gpws.toggleTerrain",
      "pedestal.gpws.toggleSystem",
      "pedestal.fuel.togglePump",
      "pedestal.antiIce.toggle",
      "electrical.setBattery",
      "electrical.setApu",
      "radio.com1.setActive",
      "radio.com1.setStandby",
      "radio.com1.swap",
      "radio.panel.setActive",
      "radio.panel.setStandby",
      "radio.panel.swap",
    ],
    unsupportedControls: ["overhead.hydraulic.toggle"],
  };
}

export function isMobiFlightBridgeClientMessage(value: unknown): value is MobiFlightBridgeClientMessage {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }

  const messageType = (value as { type?: unknown }).type;

  if (messageType === "bridge.hello") {
    return typeof (value as { clientId?: unknown }).clientId === "string";
  }

  if (messageType === "bridge.configure") {
    return isAircraftSelection((value as { aircraft?: unknown }).aircraft);
  }

  if (messageType === "bridge.command") {
    const command = (value as { command?: { kind?: unknown } }).command;
    return (
      typeof (value as { requestId?: unknown }).requestId === "string" &&
      typeof (value as { commandId?: unknown }).commandId === "string" &&
      typeof (value as { issuedAt?: unknown }).issuedAt === "string" &&
      !!command &&
      typeof command.kind === "string"
    );
  }

  return false;
}

function isAircraftSelection(value: unknown): value is AircraftSelection {
  return value === "a320" || value === "b737";
}
