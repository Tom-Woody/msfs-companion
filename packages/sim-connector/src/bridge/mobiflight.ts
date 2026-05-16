import type { AircraftState, Command, OverheadSwitchPosition } from "@sim/shared";
import { FBW_EXT_POWER_BUTTON_LVAR } from "../fbw-external-power";

export interface MobiFlightTransport {
  set(name: string, value: number | string | boolean): Promise<void>;
  trigger(name: string, value?: number): Promise<void>;
  pulse(name: string, value: number | string | boolean, holdMs: number): Promise<void>;
}

export type MobiFlightAction =
  | {
      kind: "set";
      name: string;
      value: number | string | boolean;
    }
  | {
      kind: "trigger";
      name: string;
      value?: number;
    }
  | {
      kind: "pulse";
      name: string;
      value: number | string | boolean;
      holdMs: number;
    };

export const mobiFlightManifest = {
  electrical: {
    battery1: "A32NX_OVHD_ELEC_BAT_1_PB_IS_AUTO",
    battery2: "A32NX_OVHD_ELEC_BAT_2_PB_IS_AUTO",
    busTie: "A32NX_OVHD_ELEC_BUS_TIE_PB_IS_AUTO",
    acEssFeed: "A32NX_OVHD_ELEC_AC_ESS_FEED_PB_IS_NORMAL",
    externalPower: FBW_EXT_POWER_BUTTON_LVAR,
    idg1: "A32NX_OVHD_ELEC_IDG_1_PB_IS_RELEASED",
    idg2: "A32NX_OVHD_ELEC_IDG_2_PB_IS_RELEASED",
    gen1Toggle: "TOGGLE_ALTERNATOR:1",
    gen2Toggle: "TOGGLE_ALTERNATOR:2",
  },
  apu: {
    master: "A32NX_OVHD_APU_MASTER_SW_PB_IS_ON",
    start: "A32NX_OVHD_APU_START_PB_IS_ON",
    generatorSet: "APU_GENERATOR_SWITCH_SET",
  },
  fuel: {
    pumpToggle: "FUELSYSTEM_PUMP_TOGGLE",
    valveToggle: "FUELSYSTEM_VALVE_TOGGLE",
  },
  lights: {
    strobe: "LIGHTING_STROBE_0",
    beacon: "LIGHT BEACON",
    wing: "LIGHT WING",
    landingHome: "LANDING_LIGHT_HOME",
    landingToggle: "LANDING_LIGHTS_TOGGLE",
  },
} as const;

export class MobiFlightBridge {
  routeCommand(command: Command, state: AircraftState): MobiFlightAction[] | null {
    switch (command.kind) {
      case "electrical.setBattery":
        return [
          {
            kind: "set",
            name: "ELECTRICAL MASTER BATTERY",
            value: command.on ? 1 : 0,
          },
        ];
      case "electrical.setApu":
        return [
          {
            kind: "set",
            name: "APU SWITCH",
            value: command.on ? 1 : 0,
          },
        ];
      case "pedestal.apu.toggleMaster":
        return [
          {
            kind: "set",
            name: mobiFlightManifest.apu.master,
            value: command.enabled ?? !state.pedestal.apuMasterOn,
          },
        ];
      case "pedestal.apu.toggleStart":
        return [
          {
            kind: "set",
            name: mobiFlightManifest.apu.start,
            value: command.enabled ?? !state.pedestal.apuStartOn,
          },
        ];
      case "overhead.setElectricalSwitch":
        return this.routeOverheadElectrical(command.item, command.position ?? resolveNextElectricalPosition(command.item, state.overhead));
      case "overhead.apu.toggleMaster":
        return [
          {
            kind: "set",
            name: mobiFlightManifest.apu.master,
            value: command.enabled ?? !state.overhead.apuMasterOn,
          },
        ];
      case "overhead.apu.toggleAvailability":
        return [
          {
            kind: "trigger",
            name: mobiFlightManifest.apu.generatorSet,
            value: (command.enabled ?? !state.overhead.apuAvailableOn) ? 1 : 0,
          },
        ];
      case "overhead.fuel.togglePump":
        return this.routeFuel(command.tank, command.pump);
      case "overhead.light.setMode":
        return this.routeLight(command.light, command.mode);
      default:
        return null;
    }
  }

  async execute(actions: MobiFlightAction[], transport: MobiFlightTransport): Promise<void> {
    for (const action of actions) {
      if (action.kind === "set") {
        await transport.set(action.name, action.value);
        continue;
      }

      if (action.kind === "trigger") {
        await transport.trigger(action.name, action.value);
        continue;
      }

      await transport.pulse(action.name, action.value, action.holdMs);
    }
  }

  private routeOverheadElectrical(
    item: "battery1" | "battery2" | "idg1" | "idg2" | "gen1" | "externalPower" | "gen2" | "busTie" | "acEssFeed",
    nextPosition: OverheadSwitchPosition,
  ): MobiFlightAction[] {
    switch (item) {
      case "battery1":
        return [{ kind: "set", name: mobiFlightManifest.electrical.battery1, value: nextPosition !== "off" }];
      case "battery2":
        return [{ kind: "set", name: mobiFlightManifest.electrical.battery2, value: nextPosition !== "off" }];
      case "idg1":
        return nextPosition === "disc"
          ? [{ kind: "set", name: mobiFlightManifest.electrical.idg1, value: true }]
          : [];
      case "idg2":
        return nextPosition === "disc"
          ? [{ kind: "set", name: mobiFlightManifest.electrical.idg2, value: true }]
          : [];
      case "gen1":
        return [{ kind: "trigger", name: mobiFlightManifest.electrical.gen1Toggle }];
      case "externalPower":
        return [
          {
            kind: "pulse",
            name: mobiFlightManifest.electrical.externalPower,
            value: true,
            holdMs: 500,
          },
        ];
      case "gen2":
        return [{ kind: "trigger", name: mobiFlightManifest.electrical.gen2Toggle }];
      case "busTie":
        return [{ kind: "set", name: mobiFlightManifest.electrical.busTie, value: nextPosition !== "off" }];
      case "acEssFeed":
        return [{ kind: "set", name: mobiFlightManifest.electrical.acEssFeed, value: nextPosition !== "off" }];
    }
  }

  private routeFuel(tank: "left" | "center" | "right", pump: 1 | 2): MobiFlightAction[] {
    if (tank === "center") {
      return [{ kind: "trigger", name: mobiFlightManifest.fuel.valveToggle, value: pump === 1 ? 9 : 10 }];
    }

    return [
      {
        kind: "trigger",
        name: mobiFlightManifest.fuel.pumpToggle,
        value: tank === "left" ? (pump === 1 ? 2 : 5) : pump === 1 ? 3 : 6,
      },
    ];
  }

  private routeLight(light: "strobe" | "beacon" | "wing" | "landing", mode: "off" | "auto" | "on" | "retract"): MobiFlightAction[] {
    if (light === "strobe") {
      return [
        {
          kind: "set",
          name: mobiFlightManifest.lights.strobe,
          value: mode === "on" ? 0 : mode === "auto" ? 1 : 2,
        },
      ];
    }

    if (light === "beacon") {
      return [{ kind: "set", name: mobiFlightManifest.lights.beacon, value: mode === "on" }];
    }

    if (light === "wing") {
      return [{ kind: "set", name: mobiFlightManifest.lights.wing, value: mode === "on" }];
    }

    if (mode === "retract") {
      return [{ kind: "trigger", name: mobiFlightManifest.lights.landingHome, value: 1 }];
    }

    return [{ kind: "trigger", name: mobiFlightManifest.lights.landingToggle, value: mode === "on" ? 1 : 0 }];
  }

}

function resolveNextElectricalPosition(
  item: "battery1" | "battery2" | "idg1" | "idg2" | "gen1" | "externalPower" | "gen2" | "busTie" | "acEssFeed",
  overhead: AircraftState["overhead"],
): OverheadSwitchPosition {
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
