import type { AircraftSelection, AircraftState } from "@sim/shared";
import type { Command } from "@sim/shared";

export interface SimHelloMessage {
  type: "sim.hello";
  clientId: string;
  aircraft?: AircraftSelection;
}

export interface SimConfigureMessage {
  type: "sim.configure";
  aircraft: AircraftSelection;
}

export interface SimStateMessage {
  type: "sim.state";
  sentAt: string;
  state: AircraftState;
}

export interface SimCommandMessage {
  type: "sim.command";
  commandId: string;
  issuedAt: string;
  command: Command;
}

export interface SimCommandReceivedMessage {
  type: "sim.command.received";
  commandId: string;
  receivedAt: string;
}

export type SimToGatewayMessage = SimHelloMessage | SimStateMessage | SimCommandReceivedMessage;

export type GatewayToSimMessage = SimHelloMessage | SimConfigureMessage | SimCommandMessage;

export function toJson(message: SimToGatewayMessage): string {
  return JSON.stringify(message);
}

export function toGatewayJson(message: GatewayToSimMessage): string {
  return JSON.stringify(message);
}
