import type { AircraftState } from "@sim/shared";
import { readMobiFlightVariables } from "../bridge/mobiflight-access";
import { getMobiFlightWasmClient, type MobiFlightWasmStatus } from "../bridge/mobiflight-wasm";
import {
  FBW_EXT_POWER_AVAIL_LVARS,
  FBW_EXT_POWER_BUTTON_LVAR,
  FBW_EXT_POWER_CONTACTOR_LVARS,
} from "../fbw-external-power";

export interface SimConnectApiLike {
  get: (...propNames: string[]) => Promise<Record<string, unknown>>;
}

export type FbwLvarPatch = Partial<{
  fcu: Partial<AircraftState["fcu"]>;
  autopilot: Partial<AircraftState["autopilot"]>;
  overhead: Partial<AircraftState["overhead"]>;
}>;

type FbwLvarGroup = ReadonlyArray<string>;

const CUSTOM_FIELD_GROUPS: ReadonlyArray<FbwLvarGroup> = [
  [
    "A32NX_AUTOTHRUST_STATUS",
    "A32NX_AUTOPILOT_1_ACTIVE",
    "A32NX_AUTOPILOT_2_ACTIVE",
    "A32NX_FCU_AFS_DISPLAY_MACH_MODE",
    "A32NX_FCU_AFS_DISPLAY_SPD_MACH_DASHES",
    "A32NX_FCU_AFS_DISPLAY_SPD_MACH_VALUE",
  ],
  [
    "A32NX_FCU_AFS_DISPLAY_HDG_TRK_DASHES",
    "A32NX_FCU_AFS_DISPLAY_HDG_TRK_MANAGED",
    "A32NX_FCU_AFS_DISPLAY_HDG_TRK_VALUE",
    "A32NX_FCU_AFS_DISPLAY_LVL_CH_MANAGED",
    "A32NX_FCU_AFS_DISPLAY_VS_FPA_DASHES",
    "A32NX_FCU_AFS_DISPLAY_VS_FPA_VALUE",
    "A32NX_FCU_AFS_DISPLAY_TRK_FPA_MODE",
  ],
    [
      "A32NX_OVHD_APU_MASTER_SW_PB_IS_ON",
      "A32NX_OVHD_APU_START_PB_IS_ON",
      "APU GENERATOR SWITCH:1",
      "A32NX_OVHD_ELEC_BAT_1_PB_IS_AUTO",
      "A32NX_OVHD_ELEC_BAT_2_PB_IS_AUTO",
      "A32NX_OVHD_ELEC_BUS_TIE_PB_IS_AUTO",
      FBW_EXT_POWER_BUTTON_LVAR,
      ...FBW_EXT_POWER_AVAIL_LVARS,
      "A32NX_OVHD_ELEC_IDG_1_PB_IS_RELEASED",
      "A32NX_OVHD_ELEC_IDG_2_PB_IS_RELEASED",
    "LIGHTING_STROBE_0",
    "LIGHT BEACON",
    "LIGHT WING",
    "LIGHTING_LANDING_2",
    "LIGHTING_LANDING_3",
    "LANDING_2_RETRACTED",
    "LANDING_3_RETRACTED",
    "FUELSYSTEM_PUMP_SWITCH:2",
    "FUELSYSTEM_PUMP_SWITCH:3",
    "FUELSYSTEM_PUMP_SWITCH:5",
    "FUELSYSTEM_PUMP_SWITCH:6",
    "FUELSYSTEM_VALVE_SWITCH:9",
    "FUELSYSTEM_VALVE_SWITCH:10",
  ],
];
const MOBIFLIGHT_WASM_LOG_THROTTLE_MS = Number(process.env.MOBIFLIGHT_WASM_LOG_THROTTLE_MS ?? 10000);
const MOBIFLIGHT_PYTHON_READ_CHUNK_SIZE = Number(process.env.MOBIFLIGHT_PYTHON_READ_CHUNK_SIZE ?? 8);
const SUPPRESS_EXTERNAL_POWER_ECHO = !["0", "false", "no", "off"].includes(
  (process.env.SIM_CONNECTOR_FBW_EXTERNAL_POWER_ECHO ?? "0").toLowerCase(),
);

export class FbwLvarBridge {
  private readonly unsupportedFields = new Set<string>();
  private lastMobiFlightWarningAtMs = 0;
  private pythonReadBackoffUntilMs = 0;

  async readSnapshot(api: SimConnectApiLike): Promise<FbwLvarPatch | null> {
    const merged: Record<string, unknown> = {};

    for (const fields of CUSTOM_FIELD_GROUPS) {
      const group = await this.readGroup(api, fields);
      Object.assign(merged, group);
    }

    if (Object.keys(merged).length === 0) {
      return null;
    }

    return this.buildSnapshot(merged);
  }

  private async readGroup(
    api: SimConnectApiLike,
    fields: FbwLvarGroup,
  ): Promise<Record<string, unknown>> {
    const supportedFields = fields.filter((field) => !this.unsupportedFields.has(field));

    if (supportedFields.length === 0) {
      return {};
    }

    const mobiFlightFields = supportedFields.filter(isMobiFlightCustomLVar);
    const directFields = supportedFields.filter((field) => !isMobiFlightCustomLVar(field));
    const result: Record<string, unknown> = {};

    if (mobiFlightFields.length > 0) {
      if (Date.now() < this.pythonReadBackoffUntilMs) {
        return result;
      }

      try {
        const chunks = chunkArray(mobiFlightFields, Math.max(1, MOBIFLIGHT_PYTHON_READ_CHUNK_SIZE));
        for (const chunk of chunks) {
          const bridgeValues = await readMobiFlightVariables(chunk);
          Object.assign(result, bridgeValues);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("PY_BRIDGE_READ_TIMEOUT")) {
          try {
            const chunks = chunkArray(mobiFlightFields, Math.max(1, MOBIFLIGHT_PYTHON_READ_CHUNK_SIZE));
            for (const chunk of chunks) {
              const retryValues = await readMobiFlightVariables(chunk);
              Object.assign(result, retryValues);
            }
            return result;
          } catch {
            // Fall through to backoff/log below.
          }
        }

        this.pythonReadBackoffUntilMs = Date.now() + 5000;
        this.logMobiFlightStatusThrottled(
          {
            ready: false,
            connecting: false,
            failed: true,
            reason: "MobiFlight bridge read failed (temporary backoff).",
          },
          error,
        );
      }
    }

    if (directFields.length === 0) {
      return result;
    }

    try {
      return {
        ...result,
        ...(await api.get(...directFields)),
      };
    } catch (error) {
      if (!isUnknownSimVarError(error)) {
        console.warn(`Failed to read FBW custom LVAR data for direct fields: ${directFields.join(", ")}`);
        console.warn(error);
        return result;
      }

      console.warn(`Unknown SimVar while reading FBW custom LVAR data for direct fields: ${directFields.join(", ")}`);
      console.warn(error);

      if (directFields.length === 1) {
        const field = directFields[0];
        if (!field) {
          return result;
        }

        this.unsupportedFields.add(field);
        return result;
      }

      const midpoint = Math.ceil(directFields.length / 2);
      const left = await this.readGroup(api, directFields.slice(0, midpoint));
      const right = await this.readGroup(api, directFields.slice(midpoint));
      return {
        ...result,
        ...left,
        ...right,
      };
    }
  }

  private buildSnapshot(snapshot: Record<string, unknown>): FbwLvarPatch {
    const patch: FbwLvarPatch = {};

    const autopilotOne = readBooleanValue(snapshot, "A32NX_AUTOPILOT_1_ACTIVE");
    const autopilotTwo = readBooleanValue(snapshot, "A32NX_AUTOPILOT_2_ACTIVE");
    const trkFpaModeActive = readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_TRK_FPA_MODE");

    const fcu: Partial<AircraftState["fcu"]> = {};
    const autopilot: Partial<AircraftState["autopilot"]> = {};
    const overhead: Partial<AircraftState["overhead"]> = {};

    const autoThrottleStatus = readNumberValue(snapshot, "A32NX_AUTOTHRUST_STATUS");
    if (autoThrottleStatus !== null) {
      fcu.autoThrottleOn = autoThrottleStatus > 0;
    }

    if (autopilotOne !== null) {
      fcu.ap1Engaged = autopilotOne;
      autopilot.apEngaged = autopilotOne;
    }

    if (autopilotTwo !== null) {
      fcu.ap2Engaged = autopilotTwo;
      autopilot.apEngaged = (autopilot.apEngaged ?? false) || autopilotTwo;
    }

    const speedDisplayMach = readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_MACH_MODE");
    if (speedDisplayMach !== null) {
      fcu.speedDisplayMode = speedDisplayMach ? "mach" : "knots";
    }

    const speedManaged =
      readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_SPD_MACH_MANAGED") ??
      readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_SPD_MACH_DASHES");
    if (speedManaged !== null) {
      fcu.speedMode = speedManaged ? "managed" : "selected";
    }

    const speedSelected = readSelectedNumber(snapshot, "A32NX_FCU_AFS_DISPLAY_SPD_MACH_VALUE");
    if (speedSelected !== null) {
      fcu.speedSelectedKnots = speedSelected;
      autopilot.speedKnots = speedSelected;
      autopilot.targetSpeedKnots = speedSelected;
    }

    const headingManaged =
      readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_HDG_TRK_MANAGED") ??
      readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_HDG_TRK_DASHES");
    if (headingManaged !== null) {
      fcu.headingMode = headingManaged ? "managed" : "selected";
    }

    if (trkFpaModeActive !== null) {
      fcu.headingDisplayMode = trkFpaModeActive ? "trk" : "hdg";
      fcu.verticalSpeedDisplayMode = trkFpaModeActive ? "fpa" : "vs";
    }

    const headingSelected = readSelectedNumber(snapshot, "A32NX_FCU_AFS_DISPLAY_HDG_TRK_VALUE");
    if (headingSelected !== null) {
      fcu.headingSelectedDegrees = headingSelected;
      autopilot.headingDegrees = headingSelected;
      autopilot.targetHeadingDegrees = headingSelected;
    }

    const altitudeManaged = readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_LVL_CH_MANAGED");
    if (altitudeManaged !== null) {
      fcu.altitudeMode = altitudeManaged ? "managed" : "selected";
    }

    const verticalSpeedManaged = readBooleanValue(snapshot, "A32NX_FCU_AFS_DISPLAY_VS_FPA_DASHES");
    if (verticalSpeedManaged !== null) {
      fcu.verticalSpeedMode = verticalSpeedManaged ? "managed" : "selected";
    }

    const verticalSpeedSelected = readSelectedNumber(snapshot, "A32NX_FCU_AFS_DISPLAY_VS_FPA_VALUE");
    if (verticalSpeedSelected !== null) {
      fcu.verticalSpeedSelectedFpm = verticalSpeedSelected;
      autopilot.verticalSpeedFpm = verticalSpeedSelected;
    }

    const apuMasterOn = readBooleanValue(snapshot, "A32NX_OVHD_APU_MASTER_SW_PB_IS_ON");
    if (apuMasterOn !== null) {
      overhead.apuMasterOn = apuMasterOn;
    }

    const apuAvailableOn = readBooleanValue(snapshot, "APU GENERATOR SWITCH:1");
    if (apuAvailableOn !== null) {
      overhead.apuAvailableOn = apuAvailableOn;
    }

    const battery1Auto = readBooleanValue(snapshot, "A32NX_OVHD_ELEC_BAT_1_PB_IS_AUTO");
    if (battery1Auto !== null) {
      overhead.battery1 = battery1Auto ? "auto" : "off";
    }

    const battery2Auto = readBooleanValue(snapshot, "A32NX_OVHD_ELEC_BAT_2_PB_IS_AUTO");
    if (battery2Auto !== null) {
      overhead.battery2 = battery2Auto ? "auto" : "off";
    }

    const busTieAuto = readBooleanValue(snapshot, "A32NX_OVHD_ELEC_BUS_TIE_PB_IS_AUTO");
    if (busTieAuto !== null) {
      overhead.busTie = busTieAuto ? "auto" : "off";
    }

    const acEssFeedNormal = readBooleanValue(snapshot, "A32NX_OVHD_ELEC_AC_ESS_FEED_PB_IS_NORMAL");
    if (acEssFeedNormal !== null) {
      overhead.acEssFeedNormal = acEssFeedNormal;
    }

    if (!SUPPRESS_EXTERNAL_POWER_ECHO) {
      const externalPowerContactorClosed = readFirstBooleanValue(snapshot, FBW_EXT_POWER_CONTACTOR_LVARS);
      if (externalPowerContactorClosed !== null) {
        overhead.externalPower = externalPowerContactorClosed ? "on" : "off";
      }
    }

    const externalPowerAvailable = readFirstBooleanValue(snapshot, FBW_EXT_POWER_AVAIL_LVARS);
    if (externalPowerAvailable !== null) {
      overhead.externalPowerAvailableOn = externalPowerAvailable;
    }

    const idg1Released = readBooleanValue(snapshot, "A32NX_OVHD_ELEC_IDG_1_PB_IS_RELEASED");
    if (idg1Released !== null) {
      overhead.idg1 = idg1Released ? "disc" : "off";
    }

    const idg2Released = readBooleanValue(snapshot, "A32NX_OVHD_ELEC_IDG_2_PB_IS_RELEASED");
    if (idg2Released !== null) {
      overhead.idg2 = idg2Released ? "disc" : "off";
    }

    const strobePosition = readNumberValue(snapshot, "LIGHTING_STROBE_0");
    if (strobePosition !== null) {
      overhead.strobe = strobePosition === 0 ? "on" : strobePosition === 1 ? "auto" : "off";
    }

    const beaconOn = readBooleanValue(snapshot, "LIGHT BEACON");
    if (beaconOn !== null) {
      overhead.beacon = beaconOn ? "on" : "off";
    }

    const wingOn = readBooleanValue(snapshot, "LIGHT WING");
    if (wingOn !== null) {
      overhead.wing = wingOn ? "on" : "off";
    }

    const landingLeftPosition = readNumberValue(snapshot, "LIGHTING_LANDING_2");
    const landingRightPosition = readNumberValue(snapshot, "LIGHTING_LANDING_3");
    const landingLeftRetracted = readBooleanValue(snapshot, "LANDING_2_RETRACTED");
    const landingRightRetracted = readBooleanValue(snapshot, "LANDING_3_RETRACTED");
    if (
      landingLeftPosition !== null ||
      landingRightPosition !== null ||
      landingLeftRetracted !== null ||
      landingRightRetracted !== null
    ) {
      overhead.landing = readLandingLightMode(
        landingLeftPosition,
        landingRightPosition,
        landingLeftRetracted,
        landingRightRetracted,
      );
    }

    const fuelLeftPump1 = readBooleanValue(snapshot, "FUELSYSTEM_PUMP_SWITCH:2");
    if (fuelLeftPump1 !== null) {
      overhead.fuelLeftPump1On = fuelLeftPump1;
    }

    const fuelLeftPump2 = readBooleanValue(snapshot, "FUELSYSTEM_PUMP_SWITCH:5");
    if (fuelLeftPump2 !== null) {
      overhead.fuelLeftPump2On = fuelLeftPump2;
    }

    const fuelCenterPump1 = readBooleanValue(snapshot, "FUELSYSTEM_VALVE_SWITCH:9");
    if (fuelCenterPump1 !== null) {
      overhead.fuelCenterPump1On = fuelCenterPump1;
    }

    const fuelCenterPump2 = readBooleanValue(snapshot, "FUELSYSTEM_VALVE_SWITCH:10");
    if (fuelCenterPump2 !== null) {
      overhead.fuelCenterPump2On = fuelCenterPump2;
    }

    const fuelRightPump1 = readBooleanValue(snapshot, "FUELSYSTEM_PUMP_SWITCH:3");
    if (fuelRightPump1 !== null) {
      overhead.fuelRightPump1On = fuelRightPump1;
    }

    const fuelRightPump2 = readBooleanValue(snapshot, "FUELSYSTEM_PUMP_SWITCH:6");
    if (fuelRightPump2 !== null) {
      overhead.fuelRightPump2On = fuelRightPump2;
    }

    if (Object.keys(fcu).length > 0) {
      patch.fcu = fcu;
    }

    if (Object.keys(autopilot).length > 0) {
      patch.autopilot = autopilot;
    }

    if (Object.keys(overhead).length > 0) {
      patch.overhead = overhead;
    }

    return patch;
  }

  private logMobiFlightStatusThrottled(status: MobiFlightWasmStatus, error?: unknown): void {
    const now = Date.now();
    if (now - this.lastMobiFlightWarningAtMs < MOBIFLIGHT_WASM_LOG_THROTTLE_MS) {
      return;
    }

    this.lastMobiFlightWarningAtMs = now;
    console.warn("Failed to read MobiFlight custom LVars.");
    if (status.reason) {
      console.warn(`MobiFlight handshake not ready: ${status.reason}`);
    }
    if (typeof status.retryAfterMs === "number") {
      console.warn(`Retrying MobiFlight handshake in ${status.retryAfterMs}ms.`);
    }
    if (error) {
      console.warn(error);
    }
  }
}

function readSelectedNumber(snapshot: Record<string, unknown>, name: string): number | null {
  const value = snapshot[name];

  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }

  return null;
}

function readNumberValue(snapshot: Record<string, unknown>, name: string): number | null {
  const value = snapshot[name];

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  return null;
}

function readBooleanValue(snapshot: Record<string, unknown>, name: string): boolean | null {
  const value = snapshot[name];

  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return value !== 0;
  }

  return null;
}

function readFirstBooleanValue(snapshot: Record<string, unknown>, names: ReadonlyArray<string>): boolean | null {
  for (const name of names) {
    const value = readBooleanValue(snapshot, name);
    if (value !== null) {
      return value;
    }
  }

  return null;
}

function readLandingLightMode(
  leftPosition: number | null,
  rightPosition: number | null,
  leftRetracted: boolean | null,
  rightRetracted: boolean | null,
): AircraftState["overhead"]["landing"] {
  if (leftPosition === 2 || rightPosition === 2 || leftRetracted || rightRetracted) {
    return "retract";
  }

  if (leftPosition === 0 || rightPosition === 0) {
    return "on";
  }

  return "off";
}

function isUnknownSimVarError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Cannot get SimVar:");
}

function isMobiFlightCustomLVar(field: string): boolean {
  return (
    field.startsWith("A32NX_") ||
    field.startsWith("LIGHTING_") ||
    field.startsWith("LANDING_")
  );
}

function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    out.push(items.slice(i, i + chunkSize) as T[]);
  }
  return out;
}
