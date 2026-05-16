import { EventEmitter } from "node:events";
import {
  applyAircraftStatePatch,
  cloneAircraftState,
  createInitialAircraftState,
} from "@sim/shared";
import type { AircraftState, Command } from "@sim/shared";
import type { CommandOutcome, SimConnectorAdapter } from "../adapter";

const TICK_INTERVAL_MS = 100;

function isFrequencyMHz(value: string): boolean {
  return /^\d{3}\.\d{3}$/.test(value);
}

function isHeading(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 359;
}

function isAltitude(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 50000;
}

function isVerticalSpeed(value: number): boolean {
  return Number.isInteger(value) && value >= -6000 && value <= 6000;
}

function isSpeed(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 600;
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function nowIso(): string {
  return new Date().toISOString();
}

function stepToward(current: number | null, target: number | null, step: number): number | null {
  if (target === null) {
    return current;
  }

  if (current === null) {
    return target;
  }

  if (current === target) {
    return current;
  }

  const delta = target - current;
  if (Math.abs(delta) <= step) {
    return target;
  }

  return current + Math.sign(delta) * step;
}

export class A320PlaceholderAdapter implements SimConnectorAdapter {
  private readonly events = new EventEmitter();
  private state: AircraftState = createInitialAircraftState("a320-placeholder");
  private tickTimer: NodeJS.Timeout | null = null;
  private connected = false;

  getSnapshot(): AircraftState {
    return cloneAircraftState(this.state);
  }

  async connect(): Promise<void> {
    if (this.connected) {
      return;
    }

    this.connected = true;
    this.state = applyAircraftStatePatch(this.state, {
      connectionStatus: "connected",
      updatedAt: nowIso(),
    });
    this.startTicker();
    this.emitStateChange({
      connectionStatus: "connected",
      updatedAt: this.state.updatedAt,
    });
  }

  async disconnect(): Promise<void> {
    if (!this.connected) {
      this.stopTicker();
      return;
    }

    this.connected = false;
    this.stopTicker();
    this.state = applyAircraftStatePatch(this.state, {
      connectionStatus: "disconnected",
      updatedAt: nowIso(),
    });
    this.emitStateChange({
      connectionStatus: "disconnected",
      updatedAt: this.state.updatedAt,
    });
  }

  async send(command: Command, _commandId?: string): Promise<CommandOutcome> {
    const nextState = this.applyCommand(command);

    if (!nextState.accepted) {
      return {
        accepted: false,
        message: nextState.message,
        state: cloneAircraftState(this.state),
      };
    }

    this.state = applyAircraftStatePatch(nextState.state, {
      updatedAt: nowIso(),
    });
    this.emitStateChange({
      ...nextState.patch,
      updatedAt: this.state.updatedAt,
    });

    return {
      accepted: true,
      message: nextState.message,
      state: cloneAircraftState(this.state),
      patch: nextState.patch,
    };
  }

  onStateChange(listener: (state: AircraftState, patch: Partial<AircraftState>) => void): () => void {
    this.events.on("stateChange", listener);
    return () => {
      this.events.off("stateChange", listener);
    };
  }

  private applyPedestalPatch(patch: Partial<AircraftState["pedestal"]>): {
    accepted: true;
    state: AircraftState;
    patch: Partial<AircraftState>;
    message: string;
  } {
    const nextPedestal = {
      ...this.state.pedestal,
      ...patch,
    };

    return {
      accepted: true,
      state: applyAircraftStatePatch(this.state, {
        pedestal: nextPedestal,
      }),
      patch: {
        pedestal: nextPedestal,
      },
      message: "Pedestal state updated.",
    };
  }

  private applyRadioPanelPatch(
    radio: "vhf1" | "vhf2" | "nav",
    patch: Partial<AircraftState["radioPanel"]["vhf1"]>,
  ): {
    accepted: true;
    state: AircraftState;
    patch: Partial<AircraftState>;
    message: string;
  } {
    const nextRadioPanel = {
      ...this.state.radioPanel,
      [radio]: {
        ...this.state.radioPanel[radio],
        ...patch,
      },
    };

    return {
      accepted: true,
      state: applyAircraftStatePatch(this.state, {
        radioPanel: nextRadioPanel,
      }),
      patch: {
        radioPanel: nextRadioPanel,
      },
      message: "Radio panel state updated.",
    };
  }

  private applyOverheadPatch(patch: Partial<AircraftState["overhead"]>): {
    accepted: true;
    state: AircraftState;
    patch: Partial<AircraftState>;
    message: string;
  } {
    const nextOverhead = {
      ...this.state.overhead,
      ...patch,
    };

    return {
      accepted: true,
      state: applyAircraftStatePatch(this.state, {
        overhead: nextOverhead,
      }),
      patch: {
        overhead: nextOverhead,
      },
      message: "Overhead state updated.",
    };
  }

  private startTicker(): void {
    this.stopTicker();
    this.tickTimer = setInterval(() => {
      if (!this.connected) {
        return;
      }

      const headingDegrees = stepToward(
        this.state.autopilot.headingDegrees,
        this.state.autopilot.targetHeadingDegrees,
        5,
      );
      const altitudeFeet = stepToward(
        this.state.autopilot.altitudeFeet,
        this.state.autopilot.targetAltitudeFeet,
        100,
      );

      if (
        headingDegrees === this.state.autopilot.headingDegrees &&
        altitudeFeet === this.state.autopilot.altitudeFeet
      ) {
        return;
      }

      this.state = applyAircraftStatePatch(this.state, {
        autopilot: {
          ...this.state.autopilot,
          headingDegrees,
          altitudeFeet,
        },
        updatedAt: nowIso(),
      });

      this.emitStateChange({
        autopilot: {
          ...this.state.autopilot,
        },
        updatedAt: this.state.updatedAt,
      });
    }, TICK_INTERVAL_MS);
  }

  private stopTicker(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private emitStateChange(patch: Partial<AircraftState>): void {
    this.events.emit("stateChange", cloneAircraftState(this.state), patch);
  }

  private applyCommand(
    command: Command,
  ):
    | {
        accepted: true;
        state: AircraftState;
        patch: Partial<AircraftState>;
        message: string;
      }
    | {
        accepted: false;
        message: string;
      } {
    switch (command.kind) {
      case "fcu.axis.setMode":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            fcu: {
              ...this.state.fcu,
              [axisModeKey(command.axis)]: command.mode,
            },
          }),
          patch: {
            fcu: {
              ...this.state.fcu,
              [axisModeKey(command.axis)]: command.mode,
            },
          },
          message: "FCU mode updated.",
        };
      case "fcu.axis.setValue":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, buildAxisValuePatch(this.state, command.axis, command.value)),
          patch: buildAxisValuePatch(this.state, command.axis, command.value),
          message: "FCU value updated.",
        };
      case "fcu.speed.setDisplayMode":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            fcu: {
              ...this.state.fcu,
              speedDisplayMode: command.displayMode,
            },
          }),
          patch: {
            fcu: {
              ...this.state.fcu,
              speedDisplayMode: command.displayMode,
            },
          },
          message: "Speed display mode updated.",
        };
      case "fcu.heading.setDisplayMode":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            fcu: {
              ...this.state.fcu,
              headingDisplayMode: command.displayMode,
            },
          }),
          patch: {
            fcu: {
              ...this.state.fcu,
              headingDisplayMode: command.displayMode,
            },
          },
          message: "Heading display mode updated.",
        };
      case "fcu.verticalSpeed.setDisplayMode":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            fcu: {
              ...this.state.fcu,
              verticalSpeedDisplayMode: command.displayMode,
            },
          }),
          patch: {
            fcu: {
              ...this.state.fcu,
              verticalSpeedDisplayMode: command.displayMode,
            },
          },
          message: "Vertical speed display mode updated.",
        };
      case "fcu.altitude.setStep":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            fcu: {
              ...this.state.fcu,
              altitudeStepFeet: command.stepFeet,
            },
          }),
          patch: {
            fcu: {
              ...this.state.fcu,
              altitudeStepFeet: command.stepFeet,
            },
          },
          message: "Altitude step updated.",
        };
      case "fcu.flightDirector.toggle":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            fcu: {
              ...this.state.fcu,
              flightDirectorOn: toggleBoolean(this.state.fcu.flightDirectorOn, command.enabled),
            },
          }),
          patch: {
            fcu: {
              ...this.state.fcu,
              flightDirectorOn: toggleBoolean(this.state.fcu.flightDirectorOn, command.enabled),
            },
          },
          message: command.enabled === undefined ? "Flight director toggled." : "Flight director updated.",
        };
      case "fcu.autoThrottle.toggle":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            fcu: {
              ...this.state.fcu,
              autoThrottleOn: toggleBoolean(this.state.fcu.autoThrottleOn, command.enabled),
            },
          }),
          patch: {
            fcu: {
              ...this.state.fcu,
              autoThrottleOn: toggleBoolean(this.state.fcu.autoThrottleOn, command.enabled),
            },
          },
          message: command.enabled === undefined ? "Auto throttle toggled." : "Auto throttle updated.",
        };
      case "fcu.autopilot.toggle":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            autopilot: {
              ...this.state.autopilot,
              apEngaged: toggleBoolean(this.state.autopilot.apEngaged, command.enabled),
            },
            fcu: {
              ...this.state.fcu,
              ap1Engaged: toggleBoolean(this.state.fcu.ap1Engaged, command.enabled),
            },
          }),
          patch: {
            autopilot: {
              ...this.state.autopilot,
              apEngaged: toggleBoolean(this.state.autopilot.apEngaged, command.enabled),
            },
            fcu: {
              ...this.state.fcu,
              ap1Engaged: toggleBoolean(this.state.fcu.ap1Engaged, command.enabled),
            },
          },
          message: command.enabled === undefined ? "Autopilot toggled." : "Autopilot updated.",
        };
      case "autopilot.setHeading": {
        const targetHeadingDegrees = asNumber(command.headingDegrees);
        if (targetHeadingDegrees === null) {
          return {
            accepted: false,
            message: "Heading must be an integer between 0 and 359 degrees.",
          };
        }

        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            autopilot: {
              ...this.state.autopilot,
              targetHeadingDegrees,
              headingDegrees: this.state.autopilot.headingDegrees ?? targetHeadingDegrees,
            },
            fcu: {
              ...this.state.fcu,
              headingSelectedDegrees: targetHeadingDegrees,
              headingMode: "selected",
            },
          }),
          patch: {
            autopilot: {
              ...this.state.autopilot,
              targetHeadingDegrees,
              headingDegrees: this.state.autopilot.headingDegrees ?? targetHeadingDegrees,
            },
            fcu: {
              ...this.state.fcu,
              headingSelectedDegrees: targetHeadingDegrees,
              headingMode: "selected",
            },
          },
          message: "Heading selected.",
        };
      }
      case "autopilot.setAltitude": {
        const targetAltitudeFeet = asNumber(command.altitudeFeet);
        if (targetAltitudeFeet === null) {
          return {
            accepted: false,
            message: "Altitude must be an integer between 0 and 50000 feet.",
          };
        }

        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            autopilot: {
              ...this.state.autopilot,
              targetAltitudeFeet,
              altitudeFeet: this.state.autopilot.altitudeFeet ?? targetAltitudeFeet,
            },
            fcu: {
              ...this.state.fcu,
              altitudeSelectedFeet: targetAltitudeFeet,
              altitudeMode: "selected",
            },
          }),
          patch: {
            autopilot: {
              ...this.state.autopilot,
              targetAltitudeFeet,
              altitudeFeet: this.state.autopilot.altitudeFeet ?? targetAltitudeFeet,
            },
            fcu: {
              ...this.state.fcu,
              altitudeSelectedFeet: targetAltitudeFeet,
              altitudeMode: "selected",
            },
          },
          message: "Altitude selected.",
        };
      }
      case "autopilot.setVerticalSpeed": {
        const verticalSpeedFpm = asNumber(command.verticalSpeedFpm);
        if (verticalSpeedFpm === null) {
          return {
            accepted: false,
            message: "Vertical speed must be between -6000 and 6000 fpm.",
          };
        }

        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            autopilot: {
              ...this.state.autopilot,
              verticalSpeedFpm,
            },
            fcu: {
              ...this.state.fcu,
              verticalSpeedSelectedFpm: verticalSpeedFpm,
              verticalSpeedMode: "selected",
            },
          }),
          patch: {
            autopilot: {
              ...this.state.autopilot,
              verticalSpeedFpm,
            },
            fcu: {
              ...this.state.fcu,
              verticalSpeedSelectedFpm: verticalSpeedFpm,
              verticalSpeedMode: "selected",
            },
          },
          message: "Vertical speed selected.",
        };
      }
      case "autopilot.setSpeed": {
        const speedKnots = asNumber(command.speedKnots);
        if (speedKnots === null) {
          return {
            accepted: false,
            message: "Speed must be an integer between 0 and 600 knots.",
          };
        }

        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            autopilot: {
              ...this.state.autopilot,
              speedKnots,
              targetSpeedKnots: speedKnots,
            },
            fcu: {
              ...this.state.fcu,
              speedSelectedKnots: speedKnots,
              speedMode: "selected",
            },
          }),
          patch: {
            autopilot: {
              ...this.state.autopilot,
              speedKnots,
              targetSpeedKnots: speedKnots,
            },
            fcu: {
              ...this.state.fcu,
              speedSelectedKnots: speedKnots,
              speedMode: "selected",
            },
          },
          message: "Speed selected.",
        };
      }
      case "autopilot.toggle":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            autopilot: {
              ...this.state.autopilot,
              apEngaged: toggleBoolean(this.state.autopilot.apEngaged, command.enabled),
            },
            fcu: {
              ...this.state.fcu,
              ap1Engaged: toggleBoolean(this.state.fcu.ap1Engaged, command.enabled),
            },
          }),
          patch: {
            autopilot: {
              ...this.state.autopilot,
              apEngaged: toggleBoolean(this.state.autopilot.apEngaged, command.enabled),
            },
            fcu: {
              ...this.state.fcu,
              ap1Engaged: toggleBoolean(this.state.fcu.ap1Engaged, command.enabled),
            },
          },
          message: command.enabled === undefined ? "Autopilot toggled." : "Autopilot updated.",
        };
      case "radio.com1.setActive":
        if (!isFrequencyMHz(command.frequencyMHz)) {
          return {
            accepted: false,
            message: "Active COM1 frequency must use the format 118.000.",
          };
        }

        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            radios: {
              ...this.state.radios,
              com1ActiveMHz: command.frequencyMHz,
            },
          }),
          patch: {
            radios: {
              ...this.state.radios,
              com1ActiveMHz: command.frequencyMHz,
            },
          },
          message: "COM1 active frequency set.",
        };
      case "radio.com1.setStandby":
        if (!isFrequencyMHz(command.frequencyMHz)) {
          return {
            accepted: false,
            message: "Standby COM1 frequency must use the format 118.000.",
          };
        }

        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            radios: {
              ...this.state.radios,
              com1StandbyMHz: command.frequencyMHz,
            },
          }),
          patch: {
            radios: {
              ...this.state.radios,
              com1StandbyMHz: command.frequencyMHz,
            },
          },
          message: "COM1 standby frequency set.",
        };
      case "radio.com1.swap":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            radios: {
              ...this.state.radios,
              com1ActiveMHz: this.state.radios.com1StandbyMHz,
              com1StandbyMHz: this.state.radios.com1ActiveMHz,
            },
          }),
          patch: {
            radios: {
              ...this.state.radios,
              com1ActiveMHz: this.state.radios.com1StandbyMHz,
              com1StandbyMHz: this.state.radios.com1ActiveMHz,
            },
          },
          message: "COM1 frequencies swapped.",
        };
      case "electrical.setBattery":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            electrical: {
              ...this.state.electrical,
              batteryOn: command.on,
            },
          }),
          patch: {
            electrical: {
              ...this.state.electrical,
              batteryOn: command.on,
            },
          },
          message: command.on ? "Battery turned on." : "Battery turned off.",
        };
      case "electrical.setApu":
        return {
          accepted: true,
          state: applyAircraftStatePatch(this.state, {
            electrical: {
              ...this.state.electrical,
              apuOn: command.on,
            },
          }),
          patch: {
            electrical: {
              ...this.state.electrical,
              apuOn: command.on,
            },
          },
          message: command.on ? "APU started." : "APU stopped.",
        };
      case "radio.panel.setActive":
        if (!isFrequencyMHz(command.frequencyMHz)) {
          return {
            accepted: false,
            message: "Radio frequency must use the format 118.000.",
          };
        }

        return this.applyRadioPanelPatch(command.radio, {
          activeFrequencyMHz: command.frequencyMHz,
        });
      case "radio.panel.setStandby":
        if (!isFrequencyMHz(command.frequencyMHz)) {
          return {
            accepted: false,
            message: "Radio frequency must use the format 118.000.",
          };
        }

        return this.applyRadioPanelPatch(command.radio, {
          standbyFrequencyMHz: command.frequencyMHz,
        });
      case "radio.panel.swap": {
        const radio = this.state.radioPanel[command.radio];

        return this.applyRadioPanelPatch(command.radio, {
          activeFrequencyMHz: radio.standbyFrequencyMHz,
          standbyFrequencyMHz: radio.activeFrequencyMHz,
        });
      }
      case "overhead.setElectricalSwitch": {
        const nextElectricalPosition = command.position ?? resolveNextElectricalPosition(command.item, this.state.overhead);
        return this.applyOverheadPatch({
          [command.item]: nextElectricalPosition,
        } as Partial<AircraftState["overhead"]>);
      }
      case "overhead.apu.toggleMaster":
        return this.applyOverheadPatch({
          apuMasterOn: toggleBoolean(this.state.overhead.apuMasterOn, command.enabled),
        });
      case "overhead.apu.toggleAvailability":
        return this.applyOverheadPatch({
          apuAvailableOn: toggleBoolean(this.state.overhead.apuAvailableOn, command.enabled),
        });
      case "overhead.fuel.togglePump":
        return this.applyOverheadPatch({
          [overheadFuelPumpKey(command.tank, command.pump)]: toggleBoolean(
            this.state.overhead[overheadFuelPumpKey(command.tank, command.pump)],
            command.enabled,
          ),
        } as Partial<AircraftState["overhead"]>);
      case "overhead.hydraulic.toggle":
        return this.applyOverheadPatch(
          command.circuit === "green"
            ? {
                hydraulicGreenOn: toggleBoolean(this.state.overhead.hydraulicGreenOn, command.enabled),
              }
            : command.circuit === "blue"
              ? {
                  hydraulicBlueOn: toggleBoolean(this.state.overhead.hydraulicBlueOn, command.enabled),
                }
              : {
                  hydraulicYellowOn: toggleBoolean(this.state.overhead.hydraulicYellowOn, command.enabled),
                },
        );
      case "overhead.light.setMode":
        return this.applyOverheadPatch({
          [command.light]:
            command.mode === "retract"
              ? "retract"
              : command.mode,
        } as Partial<AircraftState["overhead"]>);
      case "pedestal.speedBrake.setPosition":
        return this.applyPedestalPatch({
          speedBrakePosition: command.position,
        });
      case "pedestal.flaps.setPosition":
        return this.applyPedestalPatch({
          flapPosition: command.position,
        });
      case "pedestal.throttle.setDetent":
        return this.applyPedestalPatch(
          command.engine === 1
            ? { leftThrottleDetent: command.detent }
            : { rightThrottleDetent: command.detent },
        );
      case "pedestal.engineMaster.toggle":
        return this.applyPedestalPatch(
          command.engine === 1
            ? {
                engineMaster1On: toggleBoolean(this.state.pedestal.engineMaster1On, command.enabled),
              }
            : {
                engineMaster2On: toggleBoolean(this.state.pedestal.engineMaster2On, command.enabled),
              },
        );
      case "pedestal.engineMode.set":
        return this.applyPedestalPatch({
          engineMode: command.mode,
        });
      case "pedestal.apu.toggleMaster":
        return this.applyPedestalPatch({
          apuMasterOn: toggleBoolean(this.state.pedestal.apuMasterOn, command.enabled),
        });
      case "pedestal.apu.toggleStart":
        return this.applyPedestalPatch({
          apuStartOn: toggleBoolean(this.state.pedestal.apuStartOn, command.enabled),
        });
      case "pedestal.gpws.toggleTerrain":
        return this.applyPedestalPatch({
          gpwsTerrainOn: toggleBoolean(this.state.pedestal.gpwsTerrainOn, command.enabled),
        });
      case "pedestal.gpws.toggleSystem":
        return this.applyPedestalPatch({
          gpwsSystemArmed: toggleBoolean(this.state.pedestal.gpwsSystemArmed, command.enabled),
        });
      case "pedestal.fuel.togglePump":
        return this.applyPedestalPatch({
          [fuelPumpKey(command.tank)]: toggleBoolean(
            this.state.pedestal[fuelPumpKey(command.tank)],
            command.enabled,
          ),
        });
      case "pedestal.antiIce.toggle":
        return this.applyPedestalPatch(
          command.system === "wing"
            ? {
                antiIceWingOn: toggleBoolean(this.state.pedestal.antiIceWingOn, command.enabled),
              }
            : {
                antiIceEngineOn: toggleBoolean(this.state.pedestal.antiIceEngineOn, command.enabled),
              },
        );
      default:
        return {
          accepted: false,
          message: "Unsupported command for the A320 placeholder adapter.",
        };
    }
  }
}

function axisModeKey(axis: "speed" | "heading" | "altitude" | "verticalSpeed"): keyof AircraftState["fcu"] {
  switch (axis) {
    case "speed":
      return "speedMode";
    case "heading":
      return "headingMode";
    case "altitude":
      return "altitudeMode";
    case "verticalSpeed":
      return "verticalSpeedMode";
  }
}

function buildAxisValuePatch(
  state: AircraftState,
  axis: "speed" | "heading" | "altitude" | "verticalSpeed",
  value: number,
): Partial<AircraftState> {
  switch (axis) {
    case "speed":
      return {
        autopilot: {
          ...state.autopilot,
          targetSpeedKnots: value,
          speedKnots: value,
        },
        fcu: {
          ...state.fcu,
          speedSelectedKnots: value,
          speedMode: "selected",
        },
      };
    case "heading":
      return {
        autopilot: {
          ...state.autopilot,
          targetHeadingDegrees: value,
          headingDegrees: state.autopilot.headingDegrees ?? value,
        },
        fcu: {
          ...state.fcu,
          headingSelectedDegrees: value,
          headingMode: "selected",
        },
      };
    case "altitude":
      return {
        autopilot: {
          ...state.autopilot,
          targetAltitudeFeet: value,
          altitudeFeet: state.autopilot.altitudeFeet ?? value,
        },
        fcu: {
          ...state.fcu,
          altitudeSelectedFeet: value,
          altitudeMode: "selected",
        },
      };
    case "verticalSpeed":
      return {
        autopilot: {
          ...state.autopilot,
          verticalSpeedFpm: value,
        },
        fcu: {
          ...state.fcu,
          verticalSpeedSelectedFpm: value,
          verticalSpeedMode: "selected",
        },
      };
  }
}

function asNumber(value: unknown): number | null {
  return isNumber(value) ? value : null;
}

function toggleBoolean(current: boolean, enabled?: boolean): boolean {
  return typeof enabled === "boolean" ? enabled : !current;
}

function fuelPumpKey(tank: "left" | "center" | "right"): "fuelLeftPumpOn" | "fuelCenterPumpOn" | "fuelRightPumpOn" {
  if (tank === "left") {
    return "fuelLeftPumpOn";
  }

  if (tank === "center") {
    return "fuelCenterPumpOn";
  }

  return "fuelRightPumpOn";
}

function overheadFuelPumpKey(
  tank: "left" | "center" | "right",
  pump: 1 | 2,
): "fuelLeftPump1On" | "fuelLeftPump2On" | "fuelCenterPump1On" | "fuelCenterPump2On" | "fuelRightPump1On" | "fuelRightPump2On" {
  if (tank === "left") {
    return pump === 1 ? "fuelLeftPump1On" : "fuelLeftPump2On";
  }

  if (tank === "center") {
    return pump === 1 ? "fuelCenterPump1On" : "fuelCenterPump2On";
  }

  return pump === 1 ? "fuelRightPump1On" : "fuelRightPump2On";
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
