import type { AircraftState, Command } from "@sim/shared";
import type { CommandOutcome, SimConnectorAdapter } from "./adapter";
import { A320PlaceholderAdapter } from "./adapters/a320";

export class PlaceholderSimConnectConnector implements SimConnectorAdapter {
  private readonly adapter = new A320PlaceholderAdapter();

  connect(): Promise<void> {
    return this.adapter.connect();
  }

  disconnect(): Promise<void> {
    return this.adapter.disconnect();
  }

  getSnapshot(): AircraftState {
    return this.adapter.getSnapshot();
  }

  send(command: Command, commandId?: string): Promise<CommandOutcome> {
    return this.adapter.send(command, commandId);
  }

  onStateChange(listener: (state: AircraftState, patch: Partial<AircraftState>) => void): () => void {
    return this.adapter.onStateChange(listener);
  }
}

export function createPlaceholderSimConnectConnector(): PlaceholderSimConnectConnector {
  return new PlaceholderSimConnectConnector();
}
