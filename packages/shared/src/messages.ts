import type { AircraftState, Command } from "./types";

export type AircraftSelection = "a320" | "b737";

export interface ClientCommandMessage {
  type: "command";
  commandId: string;
  issuedAt: string;
  command: Command;
}

export interface ClientHelloMessage {
  type: "hello";
  clientId: string;
  aircraft?: AircraftSelection;
}

export interface ClientConfigureMessage {
  type: "configure";
  aircraft: AircraftSelection;
}

export type ClientToServerMessage = ClientCommandMessage | ClientHelloMessage | ClientConfigureMessage;

export interface SnapshotMessage {
  type: "snapshot";
  serverTime: string;
  state: AircraftState;
}

export interface StatePatchMessage {
  type: "state.patch";
  serverTime: string;
  patch: Partial<AircraftState>;
}

export interface AckMessage {
  type: "ack";
  serverTime: string;
  commandId: string;
  state: AircraftState;
  message: string;
}

export interface RejectMessage {
  type: "reject";
  serverTime: string;
  commandId: string;
  message: string;
}

export interface ReadyMessage {
  type: "ready";
  serverTime: string;
  profileId: string;
}

export interface SimConfigureMessage {
  type: "sim.configure";
  aircraft: AircraftSelection;
}

export type ServerToClientMessage =
  | ReadyMessage
  | SnapshotMessage
  | StatePatchMessage
  | AckMessage
  | RejectMessage;

export type GatewayToSimMessage = ClientHelloMessage | SimConfigureMessage | ClientCommandMessage;
