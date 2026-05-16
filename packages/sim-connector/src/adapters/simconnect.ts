import { EventEmitter } from "node:events";
import {
  applyAircraftStatePatch,
  cloneAircraftState,
  createInitialAircraftState,
} from "@sim/shared";
import type { AircraftState, Command } from "@sim/shared";
import type { CommandOutcome, SimConnectorAdapter } from "../adapter";
import type { SimConnectApiLike } from "./fbw-lvar-bridge";

const POLL_INTERVAL_MS = 100;
const SIMCONNECT_HOST = process.env.SIMCONNECT_HOST ?? "127.0.0.1";
const SIMCONNECT_PORT = Number(process.env.SIMCONNECT_PORT ?? 500);
const SIMCONNECT_RETRY_INTERVAL_SECONDS = Number(process.env.SIMCONNECT_RETRY_INTERVAL_SECONDS ?? 2);

type SimConnectApi = {
  connect: (options: {
    host: string;
    port: number;
    autoReconnect?: boolean;
    retries?: number;
    retryInterval?: number;
    onConnect?: () => void;
    onRetry?: (retriesLeft: number, retryInterval: number) => void;
    onException?: (exceptionName: string) => void;
  }) => void;
  disconnect?: () => void;
  get: SimConnectApiLike["get"];
  set: (propName: string, value: number | string | boolean) => Promise<void> | void;
  trigger: (triggerName: string, value?: number) => Promise<void> | void;
};

type SimSnapshot = Record<string, unknown>;

export class SimConnectA320Adapter implements SimConnectorAdapter {
  protected readonly events = new EventEmitter();
  protected state = createInitialAircraftState("simconnect-a320");
  protected api: SimConnectApi | null = null;
  protected pollTimer: NodeJS.Timeout | null = null;
  protected connected = false;
  protected connecting = false;
  protected bootstrapAttempt = 0;
  protected pollInFlight = false;

  getSnapshot(): AircraftState {
    return cloneAircraftState(this.state);
  }

  async connect(): Promise<void> {
    if (this.connected || this.connecting) {
      return;
    }

    this.connecting = true;
    const attempt = ++this.bootstrapAttempt;
    this.setConnectionStatus("connecting");

    try {
      const { MSFS_API } = await import("msfs-simconnect-api-wrapper");
      if (this.bootstrapAttempt !== attempt) {
        return;
      }

      await this.registerCustomSimVars();
      const api = new MSFS_API() as SimConnectApi;
      this.api = api;

      api.connect({
        host: SIMCONNECT_HOST,
        port: SIMCONNECT_PORT,
        autoReconnect: true,
        retries: Infinity,
        retryInterval: SIMCONNECT_RETRY_INTERVAL_SECONDS,
        onConnect: () => {
          if (this.bootstrapAttempt !== attempt) {
            return;
          }

          this.connected = true;
          this.connecting = false;
          this.setConnectionStatus("connected");
          this.startPolling();
          void this.pullSimState();
        },
        onRetry: () => {
          if (this.bootstrapAttempt !== attempt) {
            return;
          }

          this.setConnectionStatus("connecting");
        },
        onException: (exceptionName) => {
          if (this.bootstrapAttempt !== attempt) {
            return;
          }

          this.setConnectionStatus("error");
          this.emitStateChange({
            updatedAt: new Date().toISOString(),
          });
          console.warn(`SimConnect exception: ${exceptionName}`);
        },
      });
    } catch (error) {
      this.connecting = false;
      this.setConnectionStatus("error");
      this.emitStateChange({
        updatedAt: new Date().toISOString(),
      });
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.bootstrapAttempt += 1;
    this.connected = false;
    this.connecting = false;
    this.stopPolling();
    this.setConnectionStatus("disconnected");

    try {
      this.api?.disconnect?.();
    } finally {
      this.api = null;
      this.emitStateChange({
        updatedAt: new Date().toISOString(),
      });
    }
  }

  async send(command: Command, _commandId?: string): Promise<CommandOutcome> {
    const previousState = cloneAircraftState(this.state);
    const outcome = this.applyCommand(command);

    if (!outcome.accepted) {
      return {
        accepted: false,
        message: outcome.message,
        state: cloneAircraftState(this.state),
      };
    }

    try {
      await this.dispatchSimConnectCommand(command);
    } catch (error) {
      this.state = previousState;
      return {
        accepted: false,
        message: error instanceof Error ? error.message : "SimConnect dispatch failed.",
        state: cloneAircraftState(this.state),
      };
    }

    if (hasMeaningfulPatch(outcome.patch)) {
      this.state = applyAircraftStatePatch(this.state, {
        ...outcome.patch,
        updatedAt: new Date().toISOString(),
      });

      this.emitStateChange({
        ...outcome.patch,
        updatedAt: this.state.updatedAt,
      });
    }

    return {
      accepted: true,
      message: outcome.message,
      state: cloneAircraftState(this.state),
      patch: outcome.patch,
    };
  }

  onStateChange(listener: (state: AircraftState, patch: Partial<AircraftState>) => void): () => void {
    this.events.on("stateChange", listener);
    return () => {
      this.events.off("stateChange", listener);
    };
  }

  protected applyPedestalPatch(patch: Partial<AircraftState["pedestal"]>): {
    accepted: true;
    patch: Partial<AircraftState>;
    message: string;
  } {
    return {
      accepted: true,
      patch: {
        pedestal: {
          ...this.state.pedestal,
          ...patch,
        },
      },
      message: "Pedestal state updated.",
    };
  }

  protected applyRadioPanelPatch(
    radio: "vhf1" | "vhf2" | "nav",
    patch: Partial<AircraftState["radioPanel"]["vhf1"]>,
  ): {
    accepted: true;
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
      patch: {
        radioPanel: nextRadioPanel,
      },
      message: "Radio panel state updated.",
    };
  }

  protected applyOverheadPatch(patch: Partial<AircraftState["overhead"]>): {
    accepted: true;
    patch: Partial<AircraftState>;
    message: string;
  } {
    const nextOverhead = {
      ...this.state.overhead,
      ...patch,
    };

    return {
      accepted: true,
      patch: {
        overhead: nextOverhead,
      },
      message: "Overhead state updated.",
    };
  }

  protected startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      void this.pullSimState();
    }, POLL_INTERVAL_MS);
  }

  protected stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  protected async pullSimState(): Promise<void> {
    const patch = await this.readStatePatch();

    if (!patch) {
      return;
    }

    this.state = applyAircraftStatePatch(this.state, {
      ...patch,
      updatedAt: new Date().toISOString(),
    });

    this.emitStateChange({
      ...patch,
      updatedAt: this.state.updatedAt,
    });
  }

  protected async readStatePatch(): Promise<Partial<AircraftState> | null> {
    if (!this.api || !this.connected || this.pollInFlight) {
      return null;
    }

    this.pollInFlight = true;

    try {
      const [flight, radios, electrical] = await Promise.all([
        this.api.get(
          "PLANE HEADING DEGREES MAGNETIC",
          "PLANE ALTITUDE",
          "AIRSPEED INDICATED",
          "VERTICAL SPEED",
          "AUTOPILOT HEADING LOCK DIR",
          "AUTOPILOT ALTITUDE LOCK VAR",
          "AUTOPILOT AIRSPEED HOLD VAR",
          "AUTOPILOT VERTICAL HOLD VAR",
        ),
        this.api.get(
          "COM ACTIVE FREQUENCY:1",
          "COM STANDBY FREQUENCY:1",
          "AUTOPILOT MASTER",
          "AUTOPILOT FLIGHT DIRECTOR ACTIVE",
          "AUTOTHROTTLE ACTIVE",
        ),
        this.api.get("ELECTRICAL MASTER BATTERY", "APU SWITCH"),
      ]);

      if (!this.api || !this.connected) {
        return null;
      }

      return buildStatePatchFromSimConnect(this.state, flight, radios, electrical);
    } catch (error) {
      console.warn("Failed to read SimConnect state.");
      console.warn(error);
      return null;
    } finally {
      this.pollInFlight = false;
    }
  }

  protected async dispatchSimConnectCommand(command: Command): Promise<void> {
    if (!this.api || !this.connected) {
      throw new Error(`SimConnect is not connected. Cannot dispatch ${command.kind}.`);
    }

    switch (command.kind) {
      case "fcu.axis.setMode":
      case "fcu.speed.setDisplayMode":
      case "fcu.heading.setDisplayMode":
      case "fcu.verticalSpeed.setDisplayMode":
      case "fcu.altitude.setStep":
        return;
      case "fcu.axis.setValue":
        await this.dispatchAxisValue(command.axis, command.value);
        return;
      case "fcu.flightDirector.toggle":
        await this.safeTrigger("TOGGLE_FLIGHT_DIRECTOR");
        return;
      case "fcu.autoThrottle.toggle":
        await this.safeTrigger("TOGGLE_AUTOTHROTTLE_ARM");
        return;
      case "fcu.autopilot.toggle":
        await this.safeTrigger("AP_MASTER");
        return;
      case "autopilot.setHeading":
        await this.safeTrigger("HEADING_BUG_SET", command.headingDegrees);
        return;
      case "autopilot.setAltitude":
        await this.safeTrigger("AP_ALT_VAR_SET_ENGLISH", command.altitudeFeet);
        return;
      case "autopilot.setVerticalSpeed":
        await this.safeTrigger("AP_VS_VAR_SET_ENGLISH", command.verticalSpeedFpm);
        return;
      case "autopilot.setSpeed":
        await this.safeTrigger("AP_SPD_VAR_SET", command.speedKnots);
        return;
      case "autopilot.toggle":
        await this.safeTrigger("AP_MASTER");
        return;
      case "radio.com1.setActive":
        await this.safeSet("COM ACTIVE FREQUENCY:1", frequencyToSimValue(command.frequencyMHz));
        return;
      case "radio.com1.setStandby":
        await this.safeSet("COM STANDBY FREQUENCY:1", frequencyToSimValue(command.frequencyMHz));
        return;
      case "radio.com1.swap":
        await this.safeTrigger("COM_RADIO_SWAP");
        return;
      case "radio.panel.setActive":
        await this.dispatchRadioPanelFrequency(command.radio, "active", command.frequencyMHz);
        return;
      case "radio.panel.setStandby":
        await this.dispatchRadioPanelFrequency(command.radio, "standby", command.frequencyMHz);
        return;
      case "radio.panel.swap":
        await this.dispatchRadioPanelSwap(command.radio);
        return;
      case "electrical.setBattery":
        await this.safeTriggerWithFallback(
          command.on ? ["MASTER_BATTERY_ON", "TOGGLE_MASTER_BATTERY"] : ["MASTER_BATTERY_OFF", "TOGGLE_MASTER_BATTERY"],
        );
        return;
      case "electrical.setApu":
        await this.safeTriggerWithFallback(command.on ? ["APU_STARTER"] : ["APU_OFF_SWITCH"]);
        return;
      case "overhead.setElectricalSwitch":
        await this.dispatchOverheadElectricalSwitch(command.item, command.position);
        return;
      case "overhead.apu.toggleMaster":
        await this.safeTrigger(command.enabled ? "APU_STARTER" : "APU_OFF_SWITCH");
        return;
      case "overhead.apu.toggleAvailability":
        await this.safeTrigger(
          "APU_GENERATOR_SWITCH_SET",
          (command.enabled ?? !this.state.overhead.apuAvailableOn) ? 1 : 0,
        );
        return;
      case "overhead.fuel.togglePump":
        await this.dispatchFuelSystemPump(
          overheadFuelPumpIndex(command.tank, command.pump),
          command.enabled,
        );
        return;
      case "overhead.hydraulic.toggle":
        return;
      case "overhead.light.setMode":
        await this.dispatchOverheadLight(command.light, command.mode);
        return;
    }
  }

  protected async dispatchRadioPanelFrequency(
    radio: "vhf1" | "vhf2" | "nav",
    kind: "active" | "standby",
    frequencyMHz: string,
  ): Promise<void> {
    const frequencyHz = frequencyToHz(frequencyMHz);

    if (radio === "vhf1") {
      await this.safeTrigger(kind === "active" ? "COM_RADIO_SET_HZ" : "COM_STBY_RADIO_SET_HZ", frequencyHz);
      return;
    }

    if (radio === "vhf2") {
      await this.safeTrigger(kind === "active" ? "COM2_RADIO_SET_HZ" : "COM2_STBY_RADIO_SET_HZ", frequencyHz);
      return;
    }

    await this.safeTrigger(kind === "active" ? "NAV1_RADIO_SET_HZ" : "NAV1_STBY_SET_HZ", frequencyHz);
  }

  protected async dispatchRadioPanelSwap(radio: "vhf1" | "vhf2" | "nav"): Promise<void> {
    if (radio === "vhf1") {
      await this.safeTrigger("COM_RADIO_SWAP");
      return;
    }

    if (radio === "vhf2") {
      await this.safeTrigger("COM2_RADIO_SWAP");
      return;
    }

    await this.safeTrigger("NAV1_RADIO_SWAP");
  }

  protected async dispatchOverheadElectricalSwitch(
    item: "battery1" | "battery2" | "idg1" | "idg2" | "gen1" | "externalPower" | "gen2" | "busTie" | "acEssFeed",
    position?: AircraftState["overhead"]["battery1"],
  ): Promise<void> {
    const nextPosition = position ?? resolveNextElectricalPosition(item, this.state.overhead);

    switch (item) {
      case "battery1":
        await this.safeTriggerWithFallback(
          nextPosition === "on"
            ? ["MASTER_BATTERY_ON", "ELECTRICAL_MASTER_BATTERY_SET"]
            : ["MASTER_BATTERY_OFF", "ELECTRICAL_MASTER_BATTERY_SET"],
          nextPosition === "on" ? 1 : 0,
        );
        return;
      case "battery2":
        await this.safeTriggerWithFallback(
          ["ELECTRICAL_MASTER_BATTERY_SET"],
          nextPosition === "on" ? 1 : 0,
        );
        return;
      case "idg1":
      case "gen1":
        await this.safeTriggerWithFallback(["TOGGLE_ALTERNATOR1", "TOGGLE_ALTERNATOR:1"]);
        return;
      case "idg2":
      case "gen2":
        await this.safeTriggerWithFallback(["TOGGLE_ALTERNATOR2", "TOGGLE_ALTERNATOR:2"]);
        return;
      case "externalPower":
        await this.safeTriggerWithFallback(
          ["TOGGLE_EXTERNAL_POWER", "ELECTRICAL_EXTERNAL_POWER_BREAKER_TOGGLE", "EXTERNAL_POWER_TOGGLE"],
          0,
        );
        return;
      case "busTie":
        return;
      case "acEssFeed":
        return;
    }
  }

  protected async dispatchFuelSystemPump(pumpIndex: number, enabled?: boolean): Promise<void> {
    if (pumpIndex === 9 || pumpIndex === 10) {
      await this.safeTrigger("FUELSYSTEM_VALVE_TOGGLE", pumpIndex);
      return;
    }

    await this.safeTrigger("FUELSYSTEM_PUMP_TOGGLE", pumpIndex);
  }

  protected async dispatchOverheadLight(
    light: "strobe" | "beacon" | "wing" | "landing",
    mode: "off" | "auto" | "on" | "retract",
  ): Promise<void> {
    if (light === "strobe") {
      await this.safeTrigger(mode === "on" ? "STROBES_ON" : mode === "auto" ? "STROBES_TOGGLE" : "STROBES_OFF");
      return;
    }

    if (light === "beacon") {
      await this.safeTrigger(mode === "on" ? "BEACON_ON" : "BEACON_OFF");
      return;
    }

    if (light === "wing") {
      await this.safeTrigger(mode === "on" ? "WING_SET" : "WING_SET", mode === "on" ? 1 : 0);
      return;
    }

    if (mode === "retract") {
      await this.safeTrigger("LANDING_LIGHT_HOME", 1);
      return;
    }

    await this.safeTrigger("LANDING_LIGHTS_TOGGLE", mode === "on" ? 1 : 0);
  }

  protected async dispatchAxisValue(axis: "speed" | "heading" | "altitude" | "verticalSpeed", value: number): Promise<void> {
    switch (axis) {
      case "speed":
        await this.safeTrigger("AP_SPD_VAR_SET", value);
        return;
      case "heading":
        await this.safeTrigger("HEADING_BUG_SET", value);
        return;
      case "altitude":
        await this.safeTrigger("AP_ALT_VAR_SET_ENGLISH", value);
        return;
      case "verticalSpeed":
        await this.safeTrigger("AP_VS_VAR_SET_ENGLISH", value);
        return;
    }
  }

  protected async safeTrigger(triggerName: string, value?: number): Promise<void> {
    if (!this.api) {
      throw new Error(`SimConnect API unavailable for trigger: ${triggerName}`);
    }

    try {
      await this.api.trigger(triggerName, value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to trigger SimConnect event ${triggerName}: ${message}`);
    }
  }

  protected async safeTriggerWithFallback(triggerNames: string[], value?: number): Promise<void> {
    let lastError: unknown;

    for (const triggerName of triggerNames) {
      try {
        await this.safeTrigger(triggerName, value);
        return;
      } catch (error) {
        lastError = error;
      }
    }

    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`Failed to trigger any compatible SimConnect event (${triggerNames.join(", ")}): ${message}`);
  }

  protected async safeSet(propName: string, value: number | string | boolean): Promise<void> {
    if (!this.api) {
      throw new Error(`SimConnect API unavailable for set: ${propName}`);
    }

    try {
      await this.api.set(propName, value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to set SimConnect value ${propName}: ${message}`);
    }
  }

  private async registerCustomSimVars(): Promise<void> {
    const { SimVars } = await import("msfs-simconnect-api-wrapper/simvars/index.js");
    const { Bool, SInt32, define } = await import("msfs-simconnect-api-wrapper/simvars/simvar-utils.js");

    const externalPowerButton = "A32NX OVHD ELEC EXT PWR PB IS ON";
    if (!SimVars[externalPowerButton]) {
      SimVars[externalPowerButton] = define("FBW external power button", Bool, SInt32);
    }
  }

  protected setConnectionStatus(connectionStatus: AircraftState["connectionStatus"]): void {
    this.state = applyAircraftStatePatch(this.state, {
      connectionStatus,
      updatedAt: new Date().toISOString(),
    });

    this.emitStateChange({
      connectionStatus,
      updatedAt: this.state.updatedAt,
    });
  }

  protected emitStateChange(patch: Partial<AircraftState>): void {
    this.events.emit("stateChange", cloneAircraftState(this.state), patch);
  }

  protected applyCommand(
    command: Command,
  ):
    | {
        accepted: true;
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
          patch: buildAxisValuePatch(this.state, command.axis, command.value),
          message: "FCU value updated.",
        };
      case "fcu.speed.setDisplayMode":
        return {
          accepted: true,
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
          patch: {
            fcu: {
              ...this.state.fcu,
              flightDirectorOn: command.enabled ?? !this.state.fcu.flightDirectorOn,
            },
          },
          message: "Flight director updated.",
        };
      case "fcu.autoThrottle.toggle":
        return {
          accepted: true,
          patch: {
            fcu: {
              ...this.state.fcu,
              autoThrottleOn: command.enabled ?? !this.state.fcu.autoThrottleOn,
            },
          },
          message: "Auto-throttle updated.",
        };
      case "fcu.autopilot.toggle":
      case "autopilot.toggle":
        return {
          accepted: true,
          patch: {
            autopilot: {
              ...this.state.autopilot,
              apEngaged: command.enabled ?? !this.state.autopilot.apEngaged,
            },
            fcu: {
              ...this.state.fcu,
              ap1Engaged: command.enabled ?? !this.state.autopilot.apEngaged,
            },
          },
          message: "Autopilot updated.",
        };
      case "autopilot.setHeading":
        return {
          accepted: true,
          patch: {
            autopilot: {
              ...this.state.autopilot,
              targetHeadingDegrees: command.headingDegrees,
              headingDegrees: command.headingDegrees,
            },
            fcu: {
              ...this.state.fcu,
              headingSelectedDegrees: command.headingDegrees,
            },
          },
          message: "Heading updated.",
        };
      case "autopilot.setAltitude":
        return {
          accepted: true,
          patch: {
            autopilot: {
              ...this.state.autopilot,
              targetAltitudeFeet: command.altitudeFeet,
              altitudeFeet: command.altitudeFeet,
            },
            fcu: {
              ...this.state.fcu,
              altitudeSelectedFeet: command.altitudeFeet,
            },
          },
          message: "Altitude updated.",
        };
      case "autopilot.setVerticalSpeed":
        return {
          accepted: true,
          patch: {
            autopilot: {
              ...this.state.autopilot,
              verticalSpeedFpm: command.verticalSpeedFpm,
            },
            fcu: {
              ...this.state.fcu,
              verticalSpeedSelectedFpm: command.verticalSpeedFpm,
            },
          },
          message: "Vertical speed updated.",
        };
      case "autopilot.setSpeed":
        return {
          accepted: true,
          patch: {
            autopilot: {
              ...this.state.autopilot,
              targetSpeedKnots: command.speedKnots,
              speedKnots: command.speedKnots,
            },
            fcu: {
              ...this.state.fcu,
              speedSelectedKnots: command.speedKnots,
            },
          },
          message: "Speed updated.",
        };
      case "radio.com1.setActive":
        return {
          accepted: true,
          patch: {
            radios: {
              ...this.state.radios,
              com1ActiveMHz: command.frequencyMHz,
            },
          },
          message: "COM1 active frequency updated.",
        };
      case "radio.com1.setStandby":
        return {
          accepted: true,
          patch: {
            radios: {
              ...this.state.radios,
              com1StandbyMHz: command.frequencyMHz,
            },
          },
          message: "COM1 standby frequency updated.",
        };
      case "radio.com1.swap":
        return {
          accepted: true,
          patch: {
            radios: {
              com1ActiveMHz: this.state.radios.com1StandbyMHz,
              com1StandbyMHz: this.state.radios.com1ActiveMHz,
            },
          },
          message: "COM1 frequencies swapped.",
        };
      case "electrical.setBattery":
        return {
          accepted: true,
          patch: {
            electrical: {
              ...this.state.electrical,
              batteryOn: command.on,
            },
          },
          message: "Battery state updated.",
        };
      case "electrical.setApu":
        return {
          accepted: true,
          patch: {
            electrical: {
              ...this.state.electrical,
              apuOn: command.on,
            },
          },
          message: "APU state updated.",
        };
      case "radio.panel.setActive":
        return this.applyRadioPanelPatch(command.radio, {
          activeFrequencyMHz: command.frequencyMHz,
        });
      case "radio.panel.setStandby":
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
        return {
          accepted: true,
          patch: {},
          message: "Overhead electrical input dispatched.",
        };
      }
      case "overhead.apu.toggleMaster":
        return this.applyOverheadPatch({
          apuMasterOn: command.enabled ?? !this.state.overhead.apuMasterOn,
        });
      case "overhead.apu.toggleAvailability":
        return this.applyOverheadPatch({
          apuAvailableOn: command.enabled ?? !this.state.overhead.apuAvailableOn,
        });
      case "overhead.fuel.togglePump":
        return this.applyOverheadPatch({
          [overheadFuelPumpKey(command.tank, command.pump)]: command.enabled ?? !this.state.overhead[overheadFuelPumpKey(command.tank, command.pump)],
        } as Partial<AircraftState["overhead"]>);
      case "overhead.hydraulic.toggle":
        return this.applyOverheadPatch(
          command.circuit === "green"
            ? {
                hydraulicGreenOn: command.enabled ?? !this.state.overhead.hydraulicGreenOn,
              }
            : command.circuit === "blue"
              ? {
                  hydraulicBlueOn: command.enabled ?? !this.state.overhead.hydraulicBlueOn,
                }
              : {
                  hydraulicYellowOn: command.enabled ?? !this.state.overhead.hydraulicYellowOn,
                },
        );
      case "overhead.light.setMode":
        return this.applyOverheadPatch({
          [command.light]: command.mode,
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
                engineMaster1On: command.enabled ?? !this.state.pedestal.engineMaster1On,
              }
            : {
                engineMaster2On: command.enabled ?? !this.state.pedestal.engineMaster2On,
              },
        );
      case "pedestal.engineMode.set":
        return this.applyPedestalPatch({
          engineMode: command.mode,
        });
      case "pedestal.apu.toggleMaster":
        return this.applyPedestalPatch({
          apuMasterOn: command.enabled ?? !this.state.pedestal.apuMasterOn,
        });
      case "pedestal.apu.toggleStart":
        return this.applyPedestalPatch({
          apuStartOn: command.enabled ?? !this.state.pedestal.apuStartOn,
        });
      case "pedestal.gpws.toggleTerrain":
        return this.applyPedestalPatch({
          gpwsTerrainOn: command.enabled ?? !this.state.pedestal.gpwsTerrainOn,
        });
      case "pedestal.gpws.toggleSystem":
        return this.applyPedestalPatch({
          gpwsSystemArmed: command.enabled ?? !this.state.pedestal.gpwsSystemArmed,
        });
      case "pedestal.fuel.togglePump":
        return this.applyPedestalPatch({
          [fuelPumpKey(command.tank)]: command.enabled ?? !this.state.pedestal[fuelPumpKey(command.tank)],
        });
      case "pedestal.antiIce.toggle":
        return this.applyPedestalPatch(
          command.system === "wing"
            ? {
                antiIceWingOn: command.enabled ?? !this.state.pedestal.antiIceWingOn,
              }
            : {
                antiIceEngineOn: command.enabled ?? !this.state.pedestal.antiIceEngineOn,
              },
        );
      default:
        return {
          accepted: false,
          message: "Unsupported command for the SimConnect adapter.",
        };
    }
  }
}

function buildStatePatchFromSimConnect(
  state: AircraftState,
  flight: SimSnapshot,
  radios: SimSnapshot,
  electrical: SimSnapshot,
): Partial<AircraftState> | null {
  const patch: Partial<AircraftState> = {};

  const heading = readNumericValue(flight, "PLANE HEADING DEGREES MAGNETIC");
  const altitude = readNumericValue(flight, "PLANE ALTITUDE");
  const speed = readNumericValue(flight, "AIRSPEED INDICATED");
  const verticalSpeed = readNumericValue(flight, "VERTICAL SPEED");
  const targetHeading = readNumericValue(flight, "AUTOPILOT HEADING LOCK DIR");
  const targetAltitude = readNumericValue(flight, "AUTOPILOT ALTITUDE LOCK VAR");
  const targetSpeed = readNumericValue(flight, "AUTOPILOT AIRSPEED HOLD VAR");
  const targetVerticalSpeed = readNumericValue(flight, "AUTOPILOT VERTICAL HOLD VAR");

  const autopilotMaster = readBooleanValue(radios, "AUTOPILOT MASTER");
  const flightDirector = readBooleanValue(radios, "AUTOPILOT FLIGHT DIRECTOR ACTIVE:1");
  const autoThrottle = readBooleanValue(radios, "AUTOTHROTTLE ACTIVE");
  const batteryOn = readBooleanValue(electrical, "ELECTRICAL MASTER BATTERY");
  const apuOn = readBooleanValue(electrical, "APU SWITCH");
  const apuGeneratorOn = readBooleanValue(electrical, "APU GENERATOR SWITCH:1");
  const externalPowerOn = readBooleanValue(electrical, "EXTERNAL POWER ON:1");
  const externalPowerAvailable = readBooleanValue(electrical, "EXTERNAL POWER AVAILABLE:1");
  const com1Active = readNumericValue(radios, "COM ACTIVE FREQUENCY:1");
  const com1Standby = readNumericValue(radios, "COM STANDBY FREQUENCY:1");
  const com2Active = readNumericValue(radios, "COM ACTIVE FREQUENCY:2");
  const com2Standby = readNumericValue(radios, "COM STANDBY FREQUENCY:2");
  const nav1Active = readNumericValue(radios, "NAV ACTIVE FREQUENCY:1");
  const nav1Standby = readNumericValue(radios, "NAV STANDBY FREQUENCY:1");
  const spoilerPosition = readNumericValue(flight, "SPOILERS HANDLE POS");
  const flapPosition = readNumericValue(flight, "FLAPS HANDLE INDEX:1");
  const throttle1Position = readNumericValue(flight, "GENERAL ENG THROTTLE LEVER POSITION:1");
  const throttle2Position = readNumericValue(flight, "GENERAL ENG THROTTLE LEVER POSITION:2");
  const throttle1Reverse = readBooleanValue(flight, "GENERAL ENG REVERSE THRUST ENGAGED:1");
  const throttle2Reverse = readBooleanValue(flight, "GENERAL ENG REVERSE THRUST ENGAGED:2");
  const engine1Running = readBooleanValue(flight, "GENERAL ENG COMBUSTION:1");
  const engine2Running = readBooleanValue(flight, "GENERAL ENG COMBUSTION:2");
  const engine1Starter = readBooleanValue(flight, "GENERAL ENG STARTER:1");
  const engine2Starter = readBooleanValue(flight, "GENERAL ENG STARTER:2");
  const fuelLeftPump1 = readBooleanValue(electrical, "FUELSYSTEM PUMP SWITCH:1");
  const fuelLeftPump2 = readBooleanValue(electrical, "FUELSYSTEM PUMP SWITCH:2");
  const fuelCenterPump1 = readBooleanValue(electrical, "FUELSYSTEM PUMP SWITCH:3");
  const fuelCenterPump2 = readBooleanValue(electrical, "FUELSYSTEM PUMP SWITCH:4");
  const fuelRightPump1 = readBooleanValue(electrical, "FUELSYSTEM PUMP SWITCH:5");
  const fuelRightPump2 = readBooleanValue(electrical, "FUELSYSTEM PUMP SWITCH:6");
  const wingAntiIce = readBooleanValue(flight, "STRUCTURAL DEICE SWITCH");
  const engineAntiIce1 = readBooleanValue(flight, "GENERAL ENG ANTI ICE POSITION:1");
  const engineAntiIce2 = readBooleanValue(flight, "GENERAL ENG ANTI ICE POSITION:2");
  const strobeLights = readBooleanValue(electrical, "LIGHT STROBE");
  const beaconLights = readBooleanValue(electrical, "LIGHT BEACON");
  const wingLights = readBooleanValue(electrical, "LIGHT WING");
  const landingLights =
    readBooleanValue(electrical, "LIGHTING_LANDING_1") ??
    readBooleanValue(electrical, "LIGHTING_LANDING_2") ??
    readBooleanValue(electrical, "LIGHTING_LANDING_3");
  const thrust1 = normalizePercent(readNumericValue(flight, "GENERAL ENG THROTTLE LEVER POSITION:1"));
  const thrust2 = normalizePercent(readNumericValue(flight, "GENERAL ENG THROTTLE LEVER POSITION:2"));

  const nextAutopilot = {
    ...state.autopilot,
    headingDegrees: heading ?? state.autopilot.headingDegrees,
    targetHeadingDegrees: targetHeading ?? state.autopilot.targetHeadingDegrees,
    altitudeFeet: altitude ?? state.autopilot.altitudeFeet,
    targetAltitudeFeet: targetAltitude ?? state.autopilot.targetAltitudeFeet,
    targetSpeedKnots: targetSpeed ?? state.autopilot.targetSpeedKnots,
    verticalSpeedFpm: verticalSpeed ?? state.autopilot.verticalSpeedFpm,
    speedKnots: speed ?? state.autopilot.speedKnots,
    apEngaged: autopilotMaster ?? state.autopilot.apEngaged,
  };

  const nextFcu = {
    ...state.fcu,
    flightDirectorOn: flightDirector ?? state.fcu.flightDirectorOn,
    autoThrottleOn: autoThrottle ?? state.fcu.autoThrottleOn,
    ap1Engaged: autopilotMaster ?? state.fcu.ap1Engaged,
  };

  const nextRadios = {
    ...state.radios,
    com1ActiveMHz: com1Active === null ? state.radios.com1ActiveMHz : formatMHz(com1Active),
    com1StandbyMHz: com1Standby === null ? state.radios.com1StandbyMHz : formatMHz(com1Standby),
  };

  const nextRadioPanel = {
    ...state.radioPanel,
    vhf1: {
      ...state.radioPanel.vhf1,
      activeFrequencyMHz: nextRadios.com1ActiveMHz,
      standbyFrequencyMHz: nextRadios.com1StandbyMHz,
    },
    vhf2: {
      ...state.radioPanel.vhf2,
      activeFrequencyMHz:
        com2Active === null ? state.radioPanel.vhf2.activeFrequencyMHz : formatMHz(com2Active),
      standbyFrequencyMHz:
        com2Standby === null ? state.radioPanel.vhf2.standbyFrequencyMHz : formatMHz(com2Standby),
    },
    nav: {
      ...state.radioPanel.nav,
      activeFrequencyMHz:
        nav1Active === null ? state.radioPanel.nav.activeFrequencyMHz : formatMHz(nav1Active),
      standbyFrequencyMHz:
        nav1Standby === null ? state.radioPanel.nav.standbyFrequencyMHz : formatMHz(nav1Standby),
    },
  };

  const nextElectrical = {
    ...state.electrical,
    batteryOn: batteryOn ?? state.electrical.batteryOn,
    apuOn: apuOn ?? state.electrical.apuOn,
  };

  const nextPedestal = {
    ...state.pedestal,
    speedBrakePosition: readSpeedBrakePosition(spoilerPosition, state.pedestal.speedBrakePosition),
    flapPosition: readFlapPosition(flapPosition, state.pedestal.flapPosition),
    leftThrottleDetent: readThrottleDetent(
      throttle1Position,
      throttle1Reverse,
      state.pedestal.leftThrottleDetent,
    ),
    rightThrottleDetent: readThrottleDetent(
      throttle2Position,
      throttle2Reverse,
      state.pedestal.rightThrottleDetent,
    ),
    engineMaster1On: engine1Running ?? engine1Starter ?? state.pedestal.engineMaster1On,
    engineMaster2On: engine2Running ?? engine2Starter ?? state.pedestal.engineMaster2On,
    apuMasterOn: apuOn ?? state.pedestal.apuMasterOn,
    apuStartOn: apuGeneratorOn ?? state.pedestal.apuStartOn,
    fuelLeftPumpOn: fuelLeftPump1 ?? state.pedestal.fuelLeftPumpOn,
    fuelCenterPumpOn: fuelCenterPump1 ?? state.pedestal.fuelCenterPumpOn,
    fuelRightPumpOn: fuelRightPump1 ?? state.pedestal.fuelRightPumpOn,
    antiIceWingOn: wingAntiIce ?? state.pedestal.antiIceWingOn,
    antiIceEngineOn:
      engineAntiIce1 ?? engineAntiIce2 ?? state.pedestal.antiIceEngineOn,
    thrustRatingPercent:
      thrust1 === null && thrust2 === null
        ? state.pedestal.thrustRatingPercent
        : Math.round(((thrust1 ?? 0) + (thrust2 ?? 0)) / (thrust1 !== null && thrust2 !== null ? 2 : 1)),
  };

  const nextOverhead = {
    ...state.overhead,
    battery1: readBackedSwitchPosition(batteryOn, state.overhead.battery1),
    battery2: readBackedSwitchPosition(batteryOn, state.overhead.battery2),
    idg1: readBackedSwitchPosition(readBooleanValue(electrical, "MASTER ALTERNATOR"), state.overhead.idg1),
    idg2: readBackedSwitchPosition(
      readBooleanValue(electrical, "MASTER ALTERNATOR:2"),
      state.overhead.idg2,
    ),
    gen1: readBackedSwitchPosition(readBooleanValue(electrical, "MASTER ALTERNATOR"), state.overhead.gen1),
    externalPower: readBackedSwitchPosition(
      externalPowerOn ?? externalPowerAvailable,
      state.overhead.externalPower,
    ),
    externalPowerAvailableOn: externalPowerAvailable ?? state.overhead.externalPowerAvailableOn,
    gen2: readBackedSwitchPosition(
      readBooleanValue(electrical, "MASTER ALTERNATOR:2"),
      state.overhead.gen2,
    ),
    busTie: state.overhead.busTie,
    apuMasterOn: apuOn ?? state.overhead.apuMasterOn,
    apuAvailableOn: apuGeneratorOn ?? state.overhead.apuAvailableOn,
    fuelLeftPump1On: readBooleanValue(electrical, "FUELSYSTEM_PUMP_SWITCH:1") ?? state.overhead.fuelLeftPump1On,
    fuelLeftPump2On: readBooleanValue(electrical, "FUELSYSTEM_PUMP_SWITCH:2") ?? state.overhead.fuelLeftPump2On,
    fuelCenterPump1On:
      readBooleanValue(electrical, "FUELSYSTEM_PUMP_SWITCH:3") ?? state.overhead.fuelCenterPump1On,
    fuelCenterPump2On:
      readBooleanValue(electrical, "FUELSYSTEM_PUMP_SWITCH:4") ?? state.overhead.fuelCenterPump2On,
    fuelRightPump1On:
      readBooleanValue(electrical, "FUELSYSTEM_PUMP_SWITCH:5") ?? state.overhead.fuelRightPump1On,
    fuelRightPump2On:
      readBooleanValue(electrical, "FUELSYSTEM_PUMP_SWITCH:6") ?? state.overhead.fuelRightPump2On,
    hydraulicGreenOn: state.overhead.hydraulicGreenOn,
    hydraulicBlueOn: state.overhead.hydraulicBlueOn,
    hydraulicYellowOn: state.overhead.hydraulicYellowOn,
    strobe: strobeLights === null ? state.overhead.strobe : strobeLights ? "on" : "off",
    beacon: beaconLights === null ? state.overhead.beacon : beaconLights ? "on" : "off",
    wing: wingLights === null ? state.overhead.wing : wingLights ? "on" : "off",
    landing:
      landingLights === null
        ? state.overhead.landing
        : landingLights
          ? "on"
          : "off",
  };

  if (!deepEqual(state.autopilot, nextAutopilot)) {
    patch.autopilot = nextAutopilot;
  }

  if (!deepEqual(state.fcu, nextFcu)) {
    patch.fcu = nextFcu;
  }

  if (!deepEqual(state.radios, nextRadios)) {
    patch.radios = nextRadios;
  }

  if (!deepEqual(state.radioPanel, nextRadioPanel)) {
    patch.radioPanel = nextRadioPanel;
  }

  if (!deepEqual(state.electrical, nextElectrical)) {
    patch.electrical = nextElectrical;
  }

  if (!deepEqual(state.pedestal, nextPedestal)) {
    patch.pedestal = nextPedestal;
  }

  if (!deepEqual(state.overhead, nextOverhead)) {
    patch.overhead = nextOverhead;
  }

  return Object.keys(patch).length > 0 ? patch : null;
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
          speedKnots: value,
          targetSpeedKnots: value,
        },
        fcu: {
          ...state.fcu,
          speedSelectedKnots: value,
        },
      };
    case "heading":
      return {
        autopilot: {
          ...state.autopilot,
          headingDegrees: value,
          targetHeadingDegrees: value,
        },
        fcu: {
          ...state.fcu,
          headingSelectedDegrees: value,
        },
      };
    case "altitude":
      return {
        autopilot: {
          ...state.autopilot,
          altitudeFeet: value,
          targetAltitudeFeet: value,
        },
        fcu: {
          ...state.fcu,
          altitudeSelectedFeet: value,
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
        },
      };
  }
}

function readNumericValue(snapshot: SimSnapshot, name: string): number | null {
  const direct = snapshot[name];
  if (typeof direct === "number" && Number.isFinite(direct)) {
    return direct;
  }

  const underscoreKey = normalizeSimKey(name);
  const underscored = snapshot[underscoreKey];
  if (typeof underscored === "number" && Number.isFinite(underscored)) {
    return underscored;
  }

  if (typeof underscored === "string" && underscored.trim() !== "" && Number.isFinite(Number(underscored))) {
    return Number(underscored);
  }

  return null;
}

function readBooleanValue(snapshot: SimSnapshot, name: string): boolean | null {
  const direct = snapshot[name];
  if (typeof direct === "boolean") {
    return direct;
  }

  if (typeof direct === "number") {
    return direct !== 0;
  }

  const underscoreKey = normalizeSimKey(name);
  const underscored = snapshot[underscoreKey];
  if (typeof underscored === "boolean") {
    return underscored;
  }

  if (typeof underscored === "number") {
    return underscored !== 0;
  }

  return null;
}

function normalizeSimKey(name: string): string {
  return name.replace(/[^A-Z0-9]+/gi, "_").replace(/^_+|_+$/g, "");
}

function formatMHz(value: number): string {
  return value.toFixed(3);
}

function frequencyToSimValue(value: string): number {
  return Number(value.replace(/[^0-9.]/g, "")) * 1000;
}

function frequencyToHz(value: string): number {
  return Math.round(Number(value.replace(/[^0-9.]/g, "")) * 1000);
}

function normalizePercent(value: number | null): number | null {
  if (value === null) {
    return null;
  }

  if (value > 100) {
    return Math.round((value / 16384) * 100);
  }

  return Math.round(value);
}

function readBackedSwitchPosition(
  value: boolean | null,
  current: "off" | "on" | "auto" | "disc",
): "off" | "on" | "auto" | "disc" {
  if (value === null) {
    return current;
  }

  return value ? "on" : "off";
}

function readThrottleDetent(
  value: number | null,
  reverseEngaged: boolean | null,
  current: "toga" | "flex" | "cl" | "idle" | "rev",
): "toga" | "flex" | "cl" | "idle" | "rev" {
  if (reverseEngaged) {
    return "rev";
  }

  const percent = normalizePercent(value);
  if (percent === null) {
    return current;
  }

  if (percent >= 90) {
    return "toga";
  }

  if (percent >= 70) {
    return "flex";
  }

  if (percent >= 30) {
    return "cl";
  }

  return "idle";
}

function readSpeedBrakePosition(
  value: number | null,
  current: "ret" | "half" | "full",
): "ret" | "half" | "full" {
  const percent = normalizePercent(value);
  if (percent === null) {
    return current;
  }

  if (percent >= 80) {
    return "full";
  }

  if (percent >= 20) {
    return "half";
  }

  return "ret";
}

function readFlapPosition(
  value: number | null,
  current: "0" | "1" | "2" | "3" | "full",
): "0" | "1" | "2" | "3" | "full" {
  if (value === null) {
    return current;
  }

  if (value <= 0) {
    return "0";
  }

  if (value === 1) {
    return "1";
  }

  if (value === 2) {
    return "2";
  }

  if (value === 3) {
    return "3";
  }

  return "full";
}

function deepEqual<T>(left: T, right: T): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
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

function fuelPumpKey(tank: "left" | "center" | "right"): "fuelLeftPumpOn" | "fuelCenterPumpOn" | "fuelRightPumpOn" {
  if (tank === "left") {
    return "fuelLeftPumpOn";
  }

  if (tank === "center") {
    return "fuelCenterPumpOn";
  }

  return "fuelRightPumpOn";
}

function overheadFuelPumpIndex(tank: "left" | "center" | "right", pump: 1 | 2): number {
  if (tank === "left") {
    return pump;
  }

  if (tank === "center") {
    return pump + 2;
  }

  return pump + 4;
}

function hasMeaningfulPatch(patch: Partial<AircraftState> | undefined): boolean {
  if (!patch) {
    return false;
  }

  return Object.values(patch).some((value) => value !== undefined);
}
