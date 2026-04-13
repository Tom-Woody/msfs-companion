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

export function createSimConnectorAdapterForAircraft(aircraft: AircraftSelection): SimConnectorAdapter {
  if (aircraft === "a320") {
    return new FBWA32NXAdapter();
  }

  return new SimConnectA320Adapter();
}

export function createSimConnectorAdapter(): SelectedAdapter {
  const mode = parseRuntimeMode(process.env.SIM_CONNECTOR_MODE);
  const aircraftProfile = parseAircraftProfile(process.env.SIM_CONNECTOR_AIRCRAFT);

  if (mode === "placeholder") {
    return {
      adapter: createPlaceholderSimConnectConnector(),
      mode,
    };
  }

  if (aircraftProfile === "fbw") {
    return {
      adapter: new FBWA32NXAdapter(),
      mode,
    };
  }

  if (mode === "simconnect") {
    return {
      adapter: new SimConnectA320Adapter(),
      mode,
    };
  }

  return {
    adapter: new SimConnectA320Adapter(),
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
    default:
      return "placeholder";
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
