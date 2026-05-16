import type { AircraftState, Command } from "./types";

export function createInitialAircraftState(profileId = "aircraft-generic"): AircraftState {
  return {
    profileId,
    connectionStatus: "disconnected",
    updatedAt: new Date(0).toISOString(),
    autopilot: {
      headingDegrees: null,
      targetHeadingDegrees: null,
      altitudeFeet: null,
      targetAltitudeFeet: null,
      targetSpeedKnots: null,
      verticalSpeedFpm: null,
      speedKnots: null,
      apEngaged: false,
    },
    fcu: {
      speedMode: "managed",
      speedDisplayMode: "knots",
      speedSelectedKnots: null,
      headingMode: "selected",
      headingDisplayMode: "hdg",
      headingSelectedDegrees: null,
      altitudeMode: "selected",
      altitudeSelectedFeet: null,
      altitudeStepFeet: 100,
      verticalSpeedMode: "selected",
      verticalSpeedDisplayMode: "vs",
      verticalSpeedSelectedFpm: null,
      flightDirectorOn: true,
      autoThrottleOn: false,
      ap1Engaged: false,
      ap2Engaged: false,
    },
    radios: {
      com1ActiveMHz: "118.000",
      com1StandbyMHz: "121.500",
    },
    radioPanel: {
      vhf1: {
        activeFrequencyMHz: "122.800",
        standbyFrequencyMHz: "118.700",
        guardFrequencyMHz: "121.500",
      },
      vhf2: {
        activeFrequencyMHz: "118.000",
        standbyFrequencyMHz: "121.500",
        guardFrequencyMHz: "121.500",
      },
      nav: {
        activeFrequencyMHz: "110.30",
        standbyFrequencyMHz: "113.90",
        guardFrequencyMHz: "75.00",
      },
    },
    electrical: {
      batteryOn: false,
      apuOn: false,
    },
    pedestal: {
      speedBrakePosition: "ret",
      flapPosition: "0",
      leftThrottleDetent: "idle",
      rightThrottleDetent: "idle",
      engineMaster1On: true,
      engineMaster2On: true,
      engineMode: "norm",
      apuMasterOn: true,
      apuStartOn: false,
      gpwsTerrainOn: false,
      gpwsSystemArmed: true,
      fuelLeftPumpOn: true,
      fuelCenterPumpOn: true,
      fuelRightPumpOn: true,
      antiIceWingOn: false,
      antiIceEngineOn: false,
      thrustRatingPercent: 92.4,
    },
    overhead: {
      battery1: "auto",
      battery2: "auto",
      idg1: "disc",
      idg2: "disc",
      gen1: "on",
      externalPower: "on",
      externalPowerAvailableOn: true,
      gen2: "on",
      busTie: "auto",
      acEssFeedNormal: true,
      apuMasterOn: true,
      apuAvailableOn: true,
      apuEgtCelsius: 420,
      fuelLeftPump1On: true,
      fuelLeftPump2On: true,
      fuelCenterPump1On: false,
      fuelCenterPump2On: false,
      fuelRightPump1On: true,
      fuelRightPump2On: true,
      hydraulicGreenOn: true,
      hydraulicBlueOn: false,
      hydraulicYellowOn: true,
      strobe: "auto",
      beacon: "on",
      wing: "off",
      landing: "on",
    },
  };
}

export function cloneAircraftState(state: AircraftState): AircraftState {
  return structuredClone(state);
}

export function applyAircraftStatePatch(
  state: AircraftState,
  patch: Partial<AircraftState>,
): AircraftState {
  return {
    ...state,
    ...patch,
    autopilot: {
      ...state.autopilot,
      ...patch.autopilot,
    },
    fcu: {
      ...state.fcu,
      ...patch.fcu,
    },
    radios: {
      ...state.radios,
      ...patch.radios,
    },
    radioPanel: {
      ...state.radioPanel,
      ...patch.radioPanel,
      vhf1: {
        ...state.radioPanel.vhf1,
        ...(patch.radioPanel?.vhf1 ?? {}),
      },
      vhf2: {
        ...state.radioPanel.vhf2,
        ...(patch.radioPanel?.vhf2 ?? {}),
      },
      nav: {
        ...state.radioPanel.nav,
        ...(patch.radioPanel?.nav ?? {}),
      },
    },
    electrical: {
      ...state.electrical,
      ...patch.electrical,
    },
    pedestal: {
      ...state.pedestal,
      ...patch.pedestal,
    },
    overhead: {
      ...state.overhead,
      ...patch.overhead,
    },
  };
}

export function isCommandKind(kind: string): kind is Command["kind"] {
  return [
    "fcu.axis.setMode",
    "fcu.axis.setValue",
    "fcu.speed.setDisplayMode",
    "fcu.heading.setDisplayMode",
    "fcu.verticalSpeed.setDisplayMode",
    "fcu.altitude.setStep",
    "fcu.flightDirector.toggle",
    "fcu.autoThrottle.toggle",
    "fcu.autopilot.toggle",
    "autopilot.setHeading",
    "autopilot.setAltitude",
    "autopilot.setVerticalSpeed",
    "autopilot.setSpeed",
    "autopilot.toggle",
    "radio.com1.setActive",
    "radio.com1.setStandby",
    "radio.com1.swap",
    "radio.panel.setActive",
    "radio.panel.setStandby",
    "radio.panel.swap",
    "electrical.setBattery",
    "electrical.setApu",
    "pedestal.speedBrake.setPosition",
    "pedestal.flaps.setPosition",
    "pedestal.throttle.setDetent",
    "pedestal.engineMaster.toggle",
    "pedestal.engineMode.set",
    "pedestal.apu.toggleMaster",
    "pedestal.apu.toggleStart",
    "pedestal.gpws.toggleTerrain",
    "pedestal.gpws.toggleSystem",
    "pedestal.fuel.togglePump",
    "pedestal.antiIce.toggle",
    "overhead.setElectricalSwitch",
    "overhead.apu.toggleMaster",
    "overhead.apu.toggleAvailability",
    "overhead.fuel.togglePump",
    "overhead.hydraulic.toggle",
    "overhead.light.setMode",
  ].includes(kind);
}
