export type AircraftProfileId = string;

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error";

export type FcuAxis = "speed" | "heading" | "altitude" | "verticalSpeed";

export type FcuAxisMode = "managed" | "selected";

export type FcuDisplayMode = "knots" | "mach";

export type FcuReferenceMode = "hdg" | "trk" | "vs" | "fpa";

export interface Autopilot {
  headingDegrees: number | null;
  targetHeadingDegrees: number | null;
  altitudeFeet: number | null;
  targetAltitudeFeet: number | null;
  targetSpeedKnots: number | null;
  verticalSpeedFpm: number | null;
  speedKnots: number | null;
  apEngaged: boolean;
}

export interface FlightControlUnit {
  speedMode: FcuAxisMode;
  speedDisplayMode: FcuDisplayMode;
  speedSelectedKnots: number | null;
  headingMode: FcuAxisMode;
  headingDisplayMode: FcuReferenceMode;
  headingSelectedDegrees: number | null;
  altitudeMode: FcuAxisMode;
  altitudeSelectedFeet: number | null;
  altitudeStepFeet: 100 | 1000;
  verticalSpeedMode: FcuAxisMode;
  verticalSpeedDisplayMode: FcuReferenceMode;
  verticalSpeedSelectedFpm: number | null;
  flightDirectorOn: boolean;
  autoThrottleOn: boolean;
  ap1Engaged: boolean;
  ap2Engaged: boolean;
}

export interface Radios {
  com1ActiveMHz: string;
  com1StandbyMHz: string;
}

export interface Electrical {
  batteryOn: boolean;
  apuOn: boolean;
}

export type RadioPanelMode = "vhf1" | "vhf2" | "nav";

export interface RadioPanelBand {
  activeFrequencyMHz: string;
  standbyFrequencyMHz: string;
  guardFrequencyMHz: string;
}

export interface RadioPanel {
  vhf1: RadioPanelBand;
  vhf2: RadioPanelBand;
  nav: RadioPanelBand;
}

export type PedestalThrottleDetent = "toga" | "flex" | "cl" | "idle" | "rev";
export type PedestalSpeedBrakePosition = "ret" | "half" | "full";
export type PedestalFlapPosition = "0" | "1" | "2" | "3" | "full";
export type PedestalEngineMode = "crank" | "norm" | "ign-start";
export type OverheadSwitchPosition = "off" | "on" | "auto" | "disc";
export type OverheadLightMode = "off" | "on" | "auto" | "retract";

export interface Pedestal {
  speedBrakePosition: PedestalSpeedBrakePosition;
  flapPosition: PedestalFlapPosition;
  leftThrottleDetent: PedestalThrottleDetent;
  rightThrottleDetent: PedestalThrottleDetent;
  engineMaster1On: boolean;
  engineMaster2On: boolean;
  engineMode: PedestalEngineMode;
  apuMasterOn: boolean;
  apuStartOn: boolean;
  gpwsTerrainOn: boolean;
  gpwsSystemArmed: boolean;
  fuelLeftPumpOn: boolean;
  fuelCenterPumpOn: boolean;
  fuelRightPumpOn: boolean;
  antiIceWingOn: boolean;
  antiIceEngineOn: boolean;
  thrustRatingPercent: number;
}

export interface Overhead {
  battery1: OverheadSwitchPosition;
  battery2: OverheadSwitchPosition;
  idg1: OverheadSwitchPosition;
  idg2: OverheadSwitchPosition;
  gen1: OverheadSwitchPosition;
  externalPower: OverheadSwitchPosition;
  externalPowerAvailableOn: boolean;
  gen2: OverheadSwitchPosition;
  busTie: OverheadSwitchPosition;
  acEssFeedNormal: boolean;
  apuMasterOn: boolean;
  apuAvailableOn: boolean;
  apuEgtCelsius: number;
  fuelLeftPump1On: boolean;
  fuelLeftPump2On: boolean;
  fuelCenterPump1On: boolean;
  fuelCenterPump2On: boolean;
  fuelRightPump1On: boolean;
  fuelRightPump2On: boolean;
  hydraulicGreenOn: boolean;
  hydraulicBlueOn: boolean;
  hydraulicYellowOn: boolean;
  strobe: "off" | "auto" | "on";
  beacon: "off" | "on";
  wing: "off" | "on";
  landing: OverheadLightMode;
}

export interface AircraftState {
  profileId: AircraftProfileId;
  connectionStatus: ConnectionStatus;
  updatedAt: string;
  autopilot: Autopilot;
  fcu: FlightControlUnit;
  radios: Radios;
  radioPanel: RadioPanel;
  electrical: Electrical;
  pedestal: Pedestal;
  overhead: Overhead;
}

export type Command =
  | {
      kind: "fcu.axis.setMode";
      axis: FcuAxis;
      mode: FcuAxisMode;
    }
  | {
      kind: "fcu.axis.setValue";
      axis: FcuAxis;
      value: number;
    }
  | {
      kind: "fcu.speed.setDisplayMode";
      displayMode: FcuDisplayMode;
    }
  | {
      kind: "fcu.heading.setDisplayMode";
      displayMode: FcuReferenceMode;
    }
  | {
      kind: "fcu.verticalSpeed.setDisplayMode";
      displayMode: FcuReferenceMode;
    }
  | {
      kind: "fcu.altitude.setStep";
      stepFeet: 100 | 1000;
    }
  | {
      kind: "fcu.flightDirector.toggle";
      enabled?: boolean;
    }
  | {
      kind: "fcu.autoThrottle.toggle";
      enabled?: boolean;
    }
  | {
      kind: "fcu.autopilot.toggle";
      enabled?: boolean;
    }
  | {
      kind: "autopilot.setHeading";
      headingDegrees: number;
    }
  | {
      kind: "autopilot.setAltitude";
      altitudeFeet: number;
    }
  | {
      kind: "autopilot.setVerticalSpeed";
      verticalSpeedFpm: number;
    }
  | {
      kind: "autopilot.setSpeed";
      speedKnots: number;
    }
  | {
      kind: "autopilot.toggle";
      enabled?: boolean;
    }
  | {
      kind: "pedestal.speedBrake.setPosition";
      position: PedestalSpeedBrakePosition;
    }
  | {
      kind: "pedestal.flaps.setPosition";
      position: PedestalFlapPosition;
    }
  | {
      kind: "pedestal.throttle.setDetent";
      engine: 1 | 2;
      detent: PedestalThrottleDetent;
    }
  | {
      kind: "pedestal.engineMaster.toggle";
      engine: 1 | 2;
      enabled?: boolean;
    }
  | {
      kind: "pedestal.engineMode.set";
      mode: PedestalEngineMode;
    }
  | {
      kind: "pedestal.apu.toggleMaster";
      enabled?: boolean;
    }
  | {
      kind: "pedestal.apu.toggleStart";
      enabled?: boolean;
    }
  | {
      kind: "pedestal.gpws.toggleTerrain";
      enabled?: boolean;
    }
  | {
      kind: "pedestal.gpws.toggleSystem";
      enabled?: boolean;
    }
  | {
      kind: "pedestal.fuel.togglePump";
      tank: "left" | "center" | "right";
      pump: 1 | 2;
      enabled?: boolean;
    }
  | {
      kind: "pedestal.antiIce.toggle";
      system: "wing" | "engine";
      enabled?: boolean;
    }
  | {
      kind: "radio.com1.setActive";
      frequencyMHz: string;
    }
  | {
      kind: "radio.com1.setStandby";
      frequencyMHz: string;
    }
  | {
      kind: "radio.com1.swap";
    }
  | {
      kind: "radio.panel.setActive";
      radio: RadioPanelMode;
      frequencyMHz: string;
    }
  | {
      kind: "radio.panel.setStandby";
      radio: RadioPanelMode;
      frequencyMHz: string;
    }
  | {
      kind: "radio.panel.swap";
      radio: RadioPanelMode;
    }
  | {
      kind: "electrical.setBattery";
      on: boolean;
    }
  | {
      kind: "electrical.setApu";
      on: boolean;
    }
  | {
      kind: "overhead.setElectricalSwitch";
      item:
        | "battery1"
        | "battery2"
        | "idg1"
        | "idg2"
        | "gen1"
        | "externalPower"
        | "gen2"
        | "busTie"
        | "acEssFeed";
      position?: OverheadSwitchPosition;
    }
  | {
      kind: "overhead.apu.toggleMaster";
      enabled?: boolean;
    }
  | {
      kind: "overhead.apu.toggleAvailability";
      enabled?: boolean;
    }
  | {
      kind: "overhead.fuel.togglePump";
      tank: "left" | "center" | "right";
      pump: 1 | 2;
      enabled?: boolean;
    }
  | {
      kind: "overhead.hydraulic.toggle";
      circuit: "green" | "blue" | "yellow";
      enabled?: boolean;
    }
  | {
      kind: "overhead.light.setMode";
      light: "strobe" | "beacon" | "wing" | "landing";
      mode: "off" | "auto" | "on" | "retract";
    };

export type AutopilotState = Autopilot;
export type FlightControlUnitState = FlightControlUnit;
export type RadioState = Radios;
export type ElectricalState = Electrical;
export type PedestalState = Pedestal;
export type RadioPanelState = RadioPanel;
export type OverheadState = Overhead;
