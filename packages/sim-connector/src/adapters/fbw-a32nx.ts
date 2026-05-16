import type { AircraftState, Command } from "@sim/shared";
import {
  ensureMobiFlightBridgeReady,
  readMobiFlightVariable,
  readMobiFlightVariables,
  writeMobiFlightVariable,
} from "../bridge/mobiflight-access";
import { FbwLvarBridge, type FbwLvarPatch } from "./fbw-lvar-bridge";
import { SimConnectA320Adapter } from "./simconnect";
import {
  FBW_EXT_POWER_BUS_LVARS,
  FBW_EXT_POWER_AVAIL_LVARS,
  FBW_EXT_POWER_BUTTON_LVAR,
  FBW_EXT_POWER_CONTACTOR_LVARS,
  pulseFbwExternalPower,
} from "../fbw-external-power";

const PYTHON_LVAR_POLL_INTERVAL_MS = Number(process.env.MOBIFLIGHT_PYTHON_LVAR_POLL_INTERVAL_MS ?? 400);
const PYTHON_LVAR_WRITE_VERIFY_DELAY_MS = Number(process.env.MOBIFLIGHT_PYTHON_WRITE_VERIFY_DELAY_MS ?? 250);
const FBW_EXT_POWER_DEBUG = ["1", "true", "yes", "on"].includes(
  (process.env.SIM_CONNECTOR_FBW_DEBUG ?? "0").toLowerCase(),
);
export class FBWA32NXAdapter extends SimConnectA320Adapter {
  private readonly lvarBridge = new FbwLvarBridge();
  private readonly lvarBridgeEnabled = parseBooleanEnv(process.env.SIM_CONNECTOR_FBW_LVAR_BRIDGE);
  private mobiFlightReadInFlight = false;
  private lastMobiFlightLvarPollAtMs = 0;

  protected override async readStatePatch(): Promise<Partial<AircraftState> | null> {
    if (this.mobiFlightReadInFlight) {
      return null;
    }

    const api = this.api;
    if (!api || !this.connected) {
      return null;
    }

    this.mobiFlightReadInFlight = true;
    try {
      const now = Date.now();
      if (now - this.lastMobiFlightLvarPollAtMs < PYTHON_LVAR_POLL_INTERVAL_MS) {
        return null;
      }
      this.lastMobiFlightLvarPollAtMs = now;

      const genericPatch = await super.readStatePatch();
      if (!this.lvarBridgeEnabled) {
        return genericPatch;
      }

      if (!this.connected || this.api !== api) {
        return genericPatch;
      }

      const lvarPatch = await this.lvarBridge.readSnapshot(api);

      return mergeAircraftStatePatches(genericPatch, lvarPatch);
    } finally {
      this.mobiFlightReadInFlight = false;
    }
  }

  protected override async dispatchSimConnectCommand(command: Command): Promise<void> {
    try {
      await this.dispatchFbwCommand(command);
    } catch (error) {
      if (!isUnrecognizedSimConnectError(error)) {
        throw error;
      }

      if (isFbwExternalPowerCommand(command)) {
        throw error;
      }

      // MSFS 2024 can reject some FBW-specific events/LVars; fall back to generic SimConnect commands.
      await super.dispatchSimConnectCommand(command);
    }
  }

  private async dispatchFbwCommand(command: Command): Promise<void> {
    switch (command.kind) {
      case "fcu.axis.setMode":
        await this.dispatchA32nxAxisMode(command.axis, command.mode);
        return;
      case "fcu.axis.setValue":
        await this.dispatchA32nxAxisValue(command.axis, command.value);
        return;
      case "fcu.speed.setDisplayMode":
        await this.safeTrigger("A32NX.FCU_SPD_MACH_TOGGLE_PUSH");
        return;
      case "fcu.heading.setDisplayMode":
      case "fcu.verticalSpeed.setDisplayMode":
        await this.safeTrigger("A32NX.FCU_TRK_FPA_TOGGLE_PUSH");
        return;
      case "fcu.altitude.setStep":
        await this.safeTrigger("A32NX.FCU_ALT_INCREMENT_SET", command.stepFeet);
        return;
      case "fcu.flightDirector.toggle":
        await this.safeTrigger("TOGGLE_FLIGHT_DIRECTOR");
        return;
      case "fcu.autoThrottle.toggle":
        await this.safeTrigger(command.enabled === false ? "A32NX.FCU_ATHR_DISCONNECT_PUSH" : "A32NX.FCU_ATHR_PUSH");
        return;
      case "fcu.autopilot.toggle":
      case "autopilot.toggle":
        await this.safeTrigger(command.enabled === false ? "A32NX.FCU_AP_DISCONNECT_PUSH" : "A32NX.FCU_AP_1_PUSH");
        return;
      case "autopilot.setHeading":
        await this.safeTrigger("A32NX.FCU_HDG_SET", command.headingDegrees);
        return;
      case "autopilot.setAltitude":
        await this.safeTrigger("A32NX.FCU_ALT_SET", command.altitudeFeet);
        return;
      case "autopilot.setVerticalSpeed":
        await this.safeTrigger("A32NX.FCU_VS_SET", command.verticalSpeedFpm);
        return;
      case "autopilot.setSpeed":
        await this.safeTrigger("A32NX.FCU_SPD_SET", command.speedKnots);
        return;
      case "pedestal.speedBrake.setPosition":
        await this.dispatchPedestalSpeedBrake(command.position);
        return;
      case "pedestal.flaps.setPosition":
        await this.dispatchPedestalFlaps(command.position);
        return;
      case "pedestal.throttle.setDetent":
        await this.dispatchPedestalThrottleDetent(command.engine, command.detent);
        return;
      case "pedestal.engineMaster.toggle":
        await this.dispatchPedestalEngineMaster(command.engine, command.enabled);
        return;
      case "pedestal.engineMode.set":
        return;
      case "pedestal.apu.toggleMaster":
        await this.mobiFlightLvarSet(
          "A32NX_OVHD_APU_MASTER_SW_PB_IS_ON",
          command.enabled ?? !this.state.pedestal.apuMasterOn,
          { skipBeforeRead: true, verifyReadback: false },
        );
        return;
      case "pedestal.apu.toggleStart":
        await this.mobiFlightLvarSet(
          "A32NX_OVHD_APU_START_PB_IS_ON",
          command.enabled ?? !this.state.pedestal.apuStartOn,
          { skipBeforeRead: true, verifyReadback: false },
        );
        return;
      case "overhead.setElectricalSwitch":
        await this.dispatchFbwOverheadElectricalSwitch(command.item, command.position);
        return;
      case "overhead.apu.toggleMaster":
        await this.mobiFlightLvarSet(
          "A32NX_OVHD_APU_MASTER_SW_PB_IS_ON",
          command.enabled ?? !this.state.overhead.apuMasterOn,
          { skipBeforeRead: true, verifyReadback: false },
        );
        return;
      case "overhead.apu.toggleAvailability":
        await this.safeTrigger(
          "APU_GENERATOR_SWITCH_SET",
          (command.enabled ?? !this.state.overhead.apuAvailableOn) ? 1 : 0,
        );
        return;
      case "overhead.fuel.togglePump":
        await this.dispatchFbwOverheadFuelPump(command.tank, command.pump, command.enabled);
        return;
      case "overhead.hydraulic.toggle":
        return;
      case "overhead.light.setMode":
        await this.dispatchFbwOverheadLight(command.light, command.mode);
        return;
      default:
        await super.dispatchSimConnectCommand(command);
    }
  }

  private async dispatchA32nxAxisMode(
    axis: "speed" | "heading" | "altitude" | "verticalSpeed",
    mode: "managed" | "selected",
  ): Promise<void> {
    if (axis === "speed") {
      await this.safeTrigger(mode === "managed" ? "A32NX.FCU_SPD_PUSH" : "A32NX.FCU_SPD_PULL");
      return;
    }

    if (axis === "heading") {
      await this.safeTrigger(mode === "managed" ? "A32NX.FCU_HDG_PUSH" : "A32NX.FCU_HDG_PULL");
      return;
    }

    if (axis === "altitude") {
      await this.safeTrigger(mode === "managed" ? "A32NX.FCU_ALT_PUSH" : "A32NX.FCU_ALT_PULL");
      return;
    }

    await this.safeTrigger(mode === "managed" ? "A32NX.FCU_VS_PUSH" : "A32NX.FCU_VS_PULL");
  }

  private async dispatchA32nxAxisValue(
    axis: "speed" | "heading" | "altitude" | "verticalSpeed",
    value: number,
  ): Promise<void> {
    if (axis === "speed") {
      await this.safeTrigger("A32NX.FCU_SPD_SET", value);
      return;
    }

    if (axis === "heading") {
      await this.safeTrigger("A32NX.FCU_HDG_SET", value);
      return;
    }

    if (axis === "altitude") {
      await this.safeTrigger("A32NX.FCU_ALT_SET", value);
      return;
    }

    await this.safeTrigger("A32NX.FCU_VS_SET", value);
  }

  private async dispatchPedestalSpeedBrake(position: "ret" | "half" | "full"): Promise<void> {
    const spoilerValue = position === "ret" ? 0 : position === "half" ? 8192 : 16384;
    await this.safeTrigger("SPOILER SET", spoilerValue);
  }

  private async dispatchPedestalFlaps(position: "0" | "1" | "2" | "3" | "full"): Promise<void> {
    const flapValue = position === "0" ? 0 : position === "1" ? 4096 : position === "2" ? 8192 : position === "3" ? 12288 : 16384;
    await this.safeTrigger("FLAPS_SET", flapValue);
  }

  private async dispatchPedestalThrottleDetent(
    engine: 1 | 2,
    detent: "toga" | "flex" | "cl" | "idle" | "rev",
  ): Promise<void> {
    const value =
      detent === "rev"
        ? -16383
        : detent === "idle"
          ? 0
          : detent === "cl"
            ? 8192
            : detent === "flex"
              ? 12288
              : 16384;

    await this.safeTrigger(engine === 1 ? "THROTTLE1_AXIS_SET_EX1" : "THROTTLE2_AXIS_SET_EX1", value);
  }

  private async dispatchPedestalEngineMaster(
    engine: 1 | 2,
    enabled?: boolean,
  ): Promise<void> {
    const value = enabled ?? !this.state.pedestal[engine === 1 ? "engineMaster1On" : "engineMaster2On"];
    await this.safeTrigger(value ? "FUELSYSTEM_VALVE_OPEN" : "FUELSYSTEM_VALVE_CLOSE", engine);
  }

  private async dispatchFbwOverheadElectricalSwitch(
    item: "battery1" | "battery2" | "idg1" | "idg2" | "gen1" | "externalPower" | "gen2" | "busTie" | "acEssFeed",
    position?: AircraftState["overhead"]["battery1"],
  ): Promise<void> {
    const nextPosition = position ?? resolveNextElectricalPosition(item, this.state.overhead);

    switch (item) {
      case "battery1":
        await this.mobiFlightLvarSet(
          "A32NX_OVHD_ELEC_BAT_1_PB_IS_AUTO",
          nextPosition !== "off",
          { skipBeforeRead: true, verifyReadback: false },
        );
        return;
      case "battery2":
        await this.mobiFlightLvarSet(
          "A32NX_OVHD_ELEC_BAT_2_PB_IS_AUTO",
          nextPosition !== "off",
          { skipBeforeRead: true, verifyReadback: false },
        );
        return;
      case "idg1":
        if (nextPosition === "disc") {
          await this.mobiFlightLvarSet("A32NX_OVHD_ELEC_IDG_1_PB_IS_RELEASED", true);
        }
        return;
      case "idg2":
        if (nextPosition === "disc") {
          await this.mobiFlightLvarSet("A32NX_OVHD_ELEC_IDG_2_PB_IS_RELEASED", true);
        }
        return;
      case "gen1":
        await this.safeTrigger("TOGGLE_ALTERNATOR:1");
        return;
      case "externalPower":
        await ensureMobiFlightBridgeReady();
        if (FBW_EXT_POWER_DEBUG) {
          try {
            const before = await readMobiFlightVariables([
              FBW_EXT_POWER_BUTTON_LVAR,
              ...FBW_EXT_POWER_AVAIL_LVARS,
              ...FBW_EXT_POWER_CONTACTOR_LVARS,
              ...FBW_EXT_POWER_BUS_LVARS,
            ]);
            console.log(
              `[FBW ext power] before button=${formatValue(before[FBW_EXT_POWER_BUTTON_LVAR])} avail=${formatValue(firstDefined(before, FBW_EXT_POWER_AVAIL_LVARS))} contactor=${formatValue(firstDefined(before, FBW_EXT_POWER_CONTACTOR_LVARS))} ac1=${formatValue(before["A32NX_ELEC_AC_1_BUS_IS_POWERED"])} ac2=${formatValue(before["A32NX_ELEC_AC_2_BUS_IS_POWERED"])} acess=${formatValue(before["A32NX_ELEC_AC_ESS_BUS_IS_POWERED"])} dc1=${formatValue(before["A32NX_ELEC_DC_1_BUS_IS_POWERED"])} dc2=${formatValue(before["A32NX_ELEC_DC_2_BUS_IS_POWERED"])} dcess=${formatValue(before["A32NX_ELEC_DC_ESS_BUS_IS_POWERED"])}`,
            );
          } catch (error) {
            console.warn(
              `[FBW ext power] before read failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }

        await pulseFbwExternalPower(
          (name, value) => writeMobiFlightVariable(name, value),
          500,
        );

        if (FBW_EXT_POWER_DEBUG) {
          void (async () => {
            await delay(150);
            try {
              const after = await readMobiFlightVariables([
                FBW_EXT_POWER_BUTTON_LVAR,
                ...FBW_EXT_POWER_AVAIL_LVARS,
                ...FBW_EXT_POWER_CONTACTOR_LVARS,
                ...FBW_EXT_POWER_BUS_LVARS,
              ]);
              console.log(
                `[FBW ext power] after button=${formatValue(after[FBW_EXT_POWER_BUTTON_LVAR])} avail=${formatValue(firstDefined(after, FBW_EXT_POWER_AVAIL_LVARS))} contactor=${formatValue(firstDefined(after, FBW_EXT_POWER_CONTACTOR_LVARS))} ac1=${formatValue(after["A32NX_ELEC_AC_1_BUS_IS_POWERED"])} ac2=${formatValue(after["A32NX_ELEC_AC_2_BUS_IS_POWERED"])} acess=${formatValue(after["A32NX_ELEC_AC_ESS_BUS_IS_POWERED"])} dc1=${formatValue(after["A32NX_ELEC_DC_1_BUS_IS_POWERED"])} dc2=${formatValue(after["A32NX_ELEC_DC_2_BUS_IS_POWERED"])} dcess=${formatValue(after["A32NX_ELEC_DC_ESS_BUS_IS_POWERED"])}`,
              );
            } catch (error) {
              console.warn(
                `[FBW ext power] after read failed: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          })();
        }
        return;
      case "gen2":
        await this.safeTrigger("TOGGLE_ALTERNATOR:2");
        return;
      case "busTie":
        await this.mobiFlightLvarSet(
          "A32NX_OVHD_ELEC_BUS_TIE_PB_IS_AUTO",
          nextPosition !== "off",
          { skipBeforeRead: true, verifyReadback: false },
        );
        return;
      case "acEssFeed":
        await this.mobiFlightLvarSet(
          "A32NX_OVHD_ELEC_AC_ESS_FEED_PB_IS_NORMAL",
          nextPosition !== "off",
          { skipBeforeRead: true, verifyReadback: false },
        );
        return;
    }
  }

  private async dispatchFbwOverheadFuelPump(
    tank: "left" | "center" | "right",
    pump: 1 | 2,
    enabled?: boolean,
  ): Promise<void> {
    if (tank === "center") {
      await this.safeTrigger("FUELSYSTEM_VALVE_TOGGLE", pump === 1 ? 9 : 10);
      return;
    }

    const pumpIndex = tank === "left" ? (pump === 1 ? 2 : 5) : pump === 1 ? 3 : 6;
    await this.safeTrigger("FUELSYSTEM_PUMP_TOGGLE", pumpIndex);
  }

  private async dispatchFbwOverheadLight(
    light: "strobe" | "beacon" | "wing" | "landing",
    mode: "off" | "auto" | "on" | "retract",
  ): Promise<void> {
    if (light === "strobe") {
      await this.mobiFlightLvarSet("LIGHTING_STROBE_0", mode === "on" ? 0 : mode === "auto" ? 1 : 2);
      return;
    }

    if (light === "beacon") {
      await this.safeSet("LIGHT BEACON", mode === "on");
      return;
    }

    if (light === "wing") {
      await this.safeSet("LIGHT WING", mode === "on");
      return;
    }

    if (mode === "retract") {
      await this.safeTrigger("LANDING_LIGHT_HOME", 1);
      return;
    }

    await this.safeTrigger("LANDING_LIGHTS_TOGGLE", mode === "on" ? 1 : 0);
  }

  private async mobiFlightLvarSet(
    name: string,
    value: number | boolean,
    options?: { skipBeforeRead?: boolean; verifyReadback?: boolean },
  ): Promise<boolean> {
    await ensureMobiFlightBridgeReady();
    const numeric = typeof value === "boolean" ? (value ? 1 : 0) : value;
    let before: unknown = undefined;
    if (!options?.skipBeforeRead) {
      before = await readMobiFlightVariable(name).catch((error: unknown) => {
        throw normalizeReadbackError(error, name, "before");
      });
    }
    await writeMobiFlightVariable(name, numeric);

    if (options?.verifyReadback === false) {
      return true;
    }

    await delay(PYTHON_LVAR_WRITE_VERIFY_DELAY_MS);
    const after = await readMobiFlightVariable(name).catch((error: unknown) => {
      throw normalizeReadbackError(error, name, "after");
    });

    if (!valuesEqual(after, numeric)) {
      throw new Error(
        `MOBIFLIGHT_WRITE_NO_EFFECT: ${name} expected=${numeric} before=${formatValue(before)} after=${formatValue(after)}.`,
      );
    }

    return true;
  }

}

function resolveNextElectricalPosition(
  item: "battery1" | "battery2" | "idg1" | "idg2" | "gen1" | "externalPower" | "gen2" | "busTie" | "acEssFeed",
  overhead: AircraftState["overhead"],
): AircraftState["overhead"]["battery1"] {
  switch (item) {
    case "battery1":
      return overhead.battery1 === "auto" ? "off" : "auto";
    case "battery2":
      return overhead.battery2 === "auto" ? "off" : "auto";
    case "idg1":
      return "disc";
    case "idg2":
      return "disc";
    case "gen1":
      return overhead.gen1 === "on" ? "off" : "on";
    case "externalPower":
      return overhead.externalPower === "on" ? "off" : "on";
    case "gen2":
      return overhead.gen2 === "on" ? "off" : "on";
    case "busTie":
      return overhead.busTie === "auto" ? "off" : "auto";
    case "acEssFeed":
      return overhead.acEssFeedNormal ? "off" : "on";
  }
}

function firstDefined(
  values: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      return values[key];
    }
  }

  return undefined;
}

function isFbwExternalPowerCommand(command: Command): boolean {
  return command.kind === "overhead.setElectricalSwitch" && command.item === "externalPower";
}

function mergeAircraftStatePatches(
  genericPatch: Partial<AircraftState> | null,
  customPatch: FbwLvarPatch | null,
): Partial<AircraftState> | null {
  if (!genericPatch && !customPatch) {
    return null;
  }

  const merged: NestedAircraftPatch = {};

  mergeNestedPatch(merged, genericPatch as NestedAircraftPatch | null);
  mergeNestedPatch(merged, customPatch as NestedAircraftPatch | null);

  return merged as Partial<AircraftState>;
}

function parseBooleanEnv(value: string | undefined): boolean {
  if (!value) {
    return false;
  }

  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function isUnrecognizedSimConnectError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return /UNRECOGNIZED|NAME_UNRECOGNIZED/i.test(error.message);
}

function normalizeReadbackError(error: unknown, name: string, phase: "before" | "after"): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("PY_BRIDGE_READ_TIMEOUT")) {
    return new Error(`PY_BRIDGE_WRITE_READBACK_TIMEOUT: ${name} ${phase}-write readback timed out.`);
  }

  return new Error(`PY_BRIDGE_WRITE_READBACK_FAILED: ${name} ${phase}-write readback failed: ${message}`);
}

function valuesEqual(actual: unknown, expected: number): boolean {
  if (typeof actual === "boolean") {
    return (actual ? 1 : 0) === expected;
  }

  if (typeof actual !== "number" || !Number.isFinite(actual)) {
    return false;
  }

  return Math.abs(actual - expected) < 0.0001;
}

function formatValue(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
    return String(value);
  }

  if (value === null || value === undefined) {
    return String(value);
  }

  return JSON.stringify(value);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type NestedAircraftPatch = {
  fcu?: Partial<AircraftState["fcu"]>;
  autopilot?: Partial<AircraftState["autopilot"]>;
  overhead?: Partial<AircraftState["overhead"]>;
  radios?: Partial<AircraftState["radios"]>;
  radioPanel?: Partial<AircraftState["radioPanel"]>;
  electrical?: Partial<AircraftState["electrical"]>;
  pedestal?: Partial<AircraftState["pedestal"]>;
};

function mergeNestedPatch(target: NestedAircraftPatch, patch: NestedAircraftPatch | null): void {
  if (!patch) {
    return;
  }

  if (patch.fcu) {
    target.fcu = {
      ...(target.fcu ?? {}),
      ...patch.fcu,
    };
  }

  if (patch.autopilot) {
    target.autopilot = {
      ...(target.autopilot ?? {}),
      ...patch.autopilot,
    };
  }

  if (patch.overhead) {
    target.overhead = {
      ...(target.overhead ?? {}),
      ...patch.overhead,
    };
  }

  if (patch.radios) {
    target.radios = {
      ...(target.radios ?? {}),
      ...patch.radios,
    };
  }

  if (patch.radioPanel) {
    target.radioPanel = {
      ...(target.radioPanel ?? {}),
      ...patch.radioPanel,
    };
  }

  if (patch.electrical) {
    target.electrical = {
      ...(target.electrical ?? {}),
      ...patch.electrical,
    };
  }

  if (patch.pedestal) {
    target.pedestal = {
      ...(target.pedestal ?? {}),
      ...patch.pedestal,
    };
  }
}
