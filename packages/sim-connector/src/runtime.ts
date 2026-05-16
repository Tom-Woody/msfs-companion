import { createPlaceholderSimConnectConnector } from "./placeholder-simconnect";
import { FBWA32NXAdapter } from "./adapters/fbw-a32nx";
import { SimConnectA320Adapter } from "./adapters/simconnect";
import type { SimConnectorAdapter } from "./adapter";
import type { AircraftSelection } from "@sim/shared";

export type SimConnectorRuntimeMode = "placeholder" | "simconnect" | "auto";

export interface SelectedAdapter {
  adapter: SimConnectorAdapter;
  mode: SimConnectorRuntimeMode;
}

export function createSimConnectorAdapterForSelection(
  mode: SimConnectorRuntimeMode,
  aircraft: AircraftSelection,
): SimConnectorAdapter {
  if (mode === "placeholder") {
    return createPlaceholderSimConnectConnector();
  }

  const aircraftProfile = parseAircraftProfile(process.env.SIM_CONNECTOR_AIRCRAFT);

  if (aircraft === "a320" && aircraftProfile === "fbw") {
    return new FBWA32NXAdapter();
  }

  if (mode === "simconnect") {
    return new SimConnectA320Adapter();
  }

  // In auto mode we default to SimConnect, with FBW A32NX-specific behavior for the A320 profile.
  return new SimConnectA320Adapter();
}

export function createSimConnectorAdapter(): SelectedAdapter {
  const mode = parseRuntimeMode(process.env.SIM_CONNECTOR_BACKEND ?? process.env.SIM_CONNECTOR_MODE);
  const aircraftProfile = parseAircraftProfile(process.env.SIM_CONNECTOR_AIRCRAFT);

  if (mode === "placeholder") {
    return {
      adapter: createPlaceholderSimConnectConnector(),
      mode,
    };
  }

  const aircraft = aircraftProfile === "fbw" ? "a320" : "b737";

  return {
    adapter: createSimConnectorAdapterForSelection(mode, aircraft),
    mode,
  };
}

export function shouldFallbackToPlaceholder(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return /msfs-simconnect-api-wrapper|Cannot find module|ERR_MODULE_NOT_FOUND/i.test(error.message);
}

function parseRuntimeMode(value: string | undefined): SimConnectorRuntimeMode {
  switch (value?.toLowerCase()) {
    case "simconnect":
      return "simconnect";
    case "auto":
      return "auto";
    case "placeholder":
      return "placeholder";
    default:
      return "auto";
  }
}

function parseAircraftProfile(value: string | undefined): "fbw" | "generic" {
  switch (value?.toLowerCase()) {
    case "fbw":
    case "a32nx":
      return "fbw";
    default:
      return "generic";
  }
}
