import type { AircraftState, Command } from "@sim/shared";
import { SimConnectA320Adapter } from "./simconnect";

type SimSnapshot = Record<string, unknown>;

export class FBWA32NXAdapter extends SimConnectA320Adapter {
  protected override async readStatePatch(): Promise<Partial<AircraftState> | null> {
    if (!this.api || !this.connected) {
      return null;
    }

    try {
      const [fcu, apuPanel] = await Promise.all([
        this.api.get(
          "L:A32NX_FCU_AP_1_LIGHT_ON",
          "L:A32NX_FCU_AP_2_LIGHT_ON",
          "L:A32NX_AUTOTHRUST_STATUS",
          "L:A32NX_FCU_AFS_DISPLAY_SPD_MACH_VALUE",
          "L:A32NX_FCU_AFS_DISPLAY_HDG_TRK_VALUE",
          "L:A32NX_FCU_AFS_DISPLAY_ALT_VALUE",
          "L:A32NX_FCU_AFS_DISPLAY_VS_FPA_VALUE",
          "L:A32NX_FCU_AFS_DISPLAY_SPD_MACH_DASHES",
          "L:A32NX_FCU_AFS_DISPLAY_HDG_TRK_DASHES",
          "L:A32NX_FCU_AFS_DISPLAY_LVL_CH_MANAGED",
          "L:A32NX_FCU_AFS_DISPLAY_VS_FPA_DASHES",
          "L:A32NX_FCU_AFS_DISPLAY_TRK_FPA_MODE",
        ),
        this.api.get(
          "L:A32NX_OVHD_APU_MASTER_SW_PB_IS_ON",
          "L:A32NX_OVHD_APU_START_PB_IS_ON",
          "L:A32NX_OVHD_APU_START_PB_IS_AVAILABLE",
        ),
      ]);

      const patch: Partial<AircraftState> = {};

      const nextFcu = {
        ...this.state.fcu,
        ap1Engaged: readBooleanValue(fcu, "L:A32NX_FCU_AP_1_LIGHT_ON") ?? this.state.fcu.ap1Engaged,
        ap2Engaged: readBooleanValue(fcu, "L:A32NX_FCU_AP_2_LIGHT_ON") ?? this.state.fcu.ap2Engaged,
        autoThrottleOn: readBooleanValue(fcu, "L:A32NX_AUTOTHRUST_STATUS") ?? this.state.fcu.autoThrottleOn,
        speedSelectedKnots:
          readNumberValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_SPD_MACH_VALUE") ?? this.state.fcu.speedSelectedKnots,
        headingSelectedDegrees:
          readNumberValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_HDG_TRK_VALUE") ?? this.state.fcu.headingSelectedDegrees,
        altitudeSelectedFeet:
          readNumberValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_ALT_VALUE") ?? this.state.fcu.altitudeSelectedFeet,
        verticalSpeedSelectedFpm:
          readNumberValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_VS_FPA_VALUE") ?? this.state.fcu.verticalSpeedSelectedFpm,
        speedMode: readBooleanValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_SPD_MACH_DASHES")
          ? "managed"
          : this.state.fcu.speedMode,
        headingMode: readBooleanValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_HDG_TRK_DASHES")
          ? "managed"
          : this.state.fcu.headingMode,
        altitudeMode: readBooleanValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_LVL_CH_MANAGED")
          ? "managed"
          : this.state.fcu.altitudeMode,
        verticalSpeedMode: readBooleanValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_VS_FPA_DASHES")
          ? "managed"
          : this.state.fcu.verticalSpeedMode,
        headingDisplayMode: readBooleanValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_TRK_FPA_MODE")
          ? "trk"
          : this.state.fcu.headingDisplayMode,
        verticalSpeedDisplayMode: readBooleanValue(fcu, "L:A32NX_FCU_AFS_DISPLAY_TRK_FPA_MODE")
          ? "fpa"
          : this.state.fcu.verticalSpeedDisplayMode,
      };

      const nextAutopilot = {
        ...this.state.autopilot,
        apEngaged: nextFcu.ap1Engaged,
        speedKnots: nextFcu.speedSelectedKnots ?? this.state.autopilot.speedKnots,
        targetSpeedKnots: nextFcu.speedSelectedKnots ?? this.state.autopilot.targetSpeedKnots,
        headingDegrees: nextFcu.headingSelectedDegrees ?? this.state.autopilot.headingDegrees,
        targetHeadingDegrees: nextFcu.headingSelectedDegrees ?? this.state.autopilot.targetHeadingDegrees,
        altitudeFeet: nextFcu.altitudeSelectedFeet ?? this.state.autopilot.altitudeFeet,
        targetAltitudeFeet: nextFcu.altitudeSelectedFeet ?? this.state.autopilot.targetAltitudeFeet,
        verticalSpeedFpm: nextFcu.verticalSpeedSelectedFpm ?? this.state.autopilot.verticalSpeedFpm,
      };

      const nextOverhead = {
        ...this.state.overhead,
        apuMasterOn: readBooleanValue(apuPanel, "L:A32NX_OVHD_APU_MASTER_SW_PB_IS_ON") ?? this.state.overhead.apuMasterOn,
        apuAvailableOn:
          readBooleanValue(apuPanel, "L:A32NX_OVHD_APU_START_PB_IS_AVAILABLE") ?? this.state.overhead.apuAvailableOn,
      };

      if (!deepEqual(this.state.fcu, nextFcu)) {
        patch.fcu = nextFcu;
      }

      if (!deepEqual(this.state.autopilot, nextAutopilot)) {
        patch.autopilot = nextAutopilot;
      }

      if (!deepEqual(this.state.overhead, nextOverhead)) {
        patch.overhead = nextOverhead;
      }

      if (Object.keys(patch).length === 0) {
        return null;
      }

      return patch;
    } catch (error) {
      console.warn("Failed to read A32NX state.");
      console.warn(error);
      return null;
    }
  }

  protected override async dispatchSimConnectCommand(command: Command): Promise<void> {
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
}

function readNumberValue(snapshot: SimSnapshot, name: string): number | null {
  const value = snapshot[name];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }

  return null;
}

function readBooleanValue(snapshot: SimSnapshot, name: string): boolean | null {
  const value = snapshot[name];
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return value !== 0;
  }

  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value) !== 0;
  }

  return null;
}

function deepEqual<T>(left: T, right: T): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
