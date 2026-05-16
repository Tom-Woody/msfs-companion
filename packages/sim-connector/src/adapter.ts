import type { Command } from "@sim/shared";
import type { AircraftState } from "@sim/shared";

export interface CommandOutcome {
  accepted: boolean;
  message: string;
  state: AircraftState;
  patch?: Partial<AircraftState>;
}

export interface SimConnectorAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getSnapshot(): AircraftState;
  send(command: Command, commandId?: string): Promise<CommandOutcome>;
  onStateChange(listener: (state: AircraftState, patch: Partial<AircraftState>) => void): () => void;
}

