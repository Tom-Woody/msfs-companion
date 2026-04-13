import { type ReactNode } from "react";
import { type AircraftState, type Command, type FcuAxisMode } from "@sim/shared";
import { useFcuUiStore } from "./fcuUiStore";

export interface FcuCockpitProps {
  aircraftState: AircraftState;
  sendCommand: (command: Command) => void;
}

export function FcuCockpit(props: FcuCockpitProps) {
  return (
    <div className="a320-panel">
      <section className="status-header">
        <div>
          <p className="eyebrow">Auto Flight System</p>
          <h1>FCU Unit 01</h1>
          <p className="lede">
            Airbus-style flight control surface with live command wiring and mock aircraft state.
          </p>
        </div>
        <div className="version-chip">V2.4.1-NEO</div>
      </section>

      <section className="fcu-grid">
        <SpeedModule state={props.aircraftState} sendCommand={props.sendCommand} />
        <HeadingModule state={props.aircraftState} sendCommand={props.sendCommand} />
        <AltitudeModule state={props.aircraftState} sendCommand={props.sendCommand} />
        <VerticalSpeedModule state={props.aircraftState} sendCommand={props.sendCommand} />
      </section>

      <section className="fma-strip">
        <StripTile label="THR CLB" value={props.aircraftState.fcu.autoThrottleOn ? "ACTIVE" : "IDLE"} />
        <StripTile label="CLB" value={props.aircraftState.fcu.flightDirectorOn ? "FD ON" : "FD OFF"} />
        <StripTile
          label="NAV"
          value={props.aircraftState.fcu.headingDisplayMode === "trk" ? "TRACK" : "HDG"}
        />
        <StripTile
          label="1FD2"
          value={props.aircraftState.fcu.ap1Engaged ? "AP1" : props.aircraftState.fcu.ap2Engaged ? "AP2" : "STBY"}
        />
        <StripTile label="A/THR" value={props.aircraftState.fcu.autoThrottleOn ? "BLUE" : "ARMED"} />
      </section>

      <section className="lower-grid">
        <NdPreview state={props.aircraftState} />
        <SystemsRack state={props.aircraftState} sendCommand={props.sendCommand} />
      </section>
    </div>
  );
}

function SpeedModule(props: { state: AircraftState; sendCommand: (command: Command) => void }) {
  const speedDraft = useFcuUiStore((state) => state.speedDraft);
  const speedMode = useFcuUiStore((state) => state.speedMode);
  const setDraft = useFcuUiStore((state) => state.setDraft);
  const setMode = useFcuUiStore((state) => state.setMode);
  const readoutValue = speedDraft;

  const modeLabel = speedMode === "managed" ? "Managed" : "Selected";

  return (
    <FlightModule title="SPD / MACH" modeLabel={modeLabel}>
      <Readout value={readoutValue} accent={speedMode === "managed"} />

        <div className="module-actions">
        <PushPullControl
          activeMode={speedMode}
          onPush={() => {
            setMode("speed", "managed");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "speed",
              mode: "managed",
            });
          }}
          onPull={() => {
            setMode("speed", "selected");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "speed",
              mode: "selected",
            });
          }}
        />

        <div className="button-row">
          <MicroButton
            label={props.state.fcu.speedDisplayMode === "mach" ? "MACH" : "SPD"}
            active={props.state.fcu.speedDisplayMode === "knots"}
            onClick={() =>
              props.sendCommand({
                kind: "fcu.speed.setDisplayMode",
                displayMode: props.state.fcu.speedDisplayMode === "knots" ? "mach" : "knots",
              })
            }
          />
          <MicroButton
            label={props.state.fcu.speedDisplayMode === "mach" ? "CAS" : "MACH"}
            active={props.state.fcu.speedDisplayMode === "mach"}
            onClick={() =>
              props.sendCommand({
                kind: "fcu.speed.setDisplayMode",
                displayMode: props.state.fcu.speedDisplayMode === "knots" ? "mach" : "knots",
              })
            }
          />
        </div>

        <ValueRow
          label="Set speed"
          value={speedDraft}
          onChange={(nextValue) => setDraft("speed", nextValue)}
          onApply={() =>
            props.sendCommand({
              kind: "fcu.axis.setValue",
              axis: "speed",
              value: Number(speedDraft),
            })
          }
          onCommit={() => undefined}
        />
      </div>
    </FlightModule>
  );
}

function HeadingModule(props: { state: AircraftState; sendCommand: (command: Command) => void }) {
  const headingDraft = useFcuUiStore((state) => state.headingDraft);
  const headingMode = useFcuUiStore((state) => state.headingMode);
  const setDraft = useFcuUiStore((state) => state.setDraft);
  const setMode = useFcuUiStore((state) => state.setMode);

  return (
    <FlightModule
      title="HDG / TRK"
      modeLabel={headingMode === "managed" ? "Managed" : "Selected"}
    >
      <Readout
        value={headingDraft}
        accent={headingMode === "selected"}
        compact
      />

      <div className="module-actions">
        <PushPullControl
          activeMode={headingMode}
          onPush={() => {
            setMode("heading", "managed");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "heading",
              mode: "managed",
            });
          }}
          onPull={() => {
            setMode("heading", "selected");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "heading",
              mode: "selected",
            });
          }}
        />

        <div className="button-row">
          <MicroButton
            label={props.state.fcu.headingDisplayMode === "hdg" ? "HDG" : "TRK"}
            active={props.state.fcu.headingDisplayMode === "hdg"}
            onClick={() =>
              props.sendCommand({
                kind: "fcu.heading.setDisplayMode",
                displayMode: props.state.fcu.headingDisplayMode === "hdg" ? "trk" : "hdg",
              })
            }
          />
          <MicroButton
            label="V/S"
            active={props.state.fcu.headingDisplayMode === "trk"}
            onClick={() =>
              props.sendCommand({
                kind: "fcu.heading.setDisplayMode",
                displayMode: props.state.fcu.headingDisplayMode === "hdg" ? "trk" : "hdg",
              })
            }
          />
        </div>

        <ValueRow
          label="Set heading"
          value={headingDraft}
          onChange={(nextValue) => setDraft("heading", nextValue)}
          onApply={() =>
            props.sendCommand({
              kind: "fcu.axis.setValue",
              axis: "heading",
              value: Number(headingDraft),
            })
          }
          onCommit={() => undefined}
        />
      </div>
    </FlightModule>
  );
}

function AltitudeModule(props: { state: AircraftState; sendCommand: (command: Command) => void }) {
  const altitudeDraft = useFcuUiStore((state) => state.altitudeDraft);
  const altitudeMode = useFcuUiStore((state) => state.altitudeMode);
  const altitudeStepFeet = useFcuUiStore((state) => state.altitudeStepFeet);
  const setDraft = useFcuUiStore((state) => state.setDraft);
  const setMode = useFcuUiStore((state) => state.setMode);
  const setAltitudeStepFeet = useFcuUiStore((state) => state.setAltitudeStepFeet);

  return (
    <FlightModule
      title="ALTITUDE"
      modeLabel={altitudeMode === "managed" ? "Managed" : "Selected"}
    >
      <Readout value={altitudeDraft} accent compact />

      <div className="module-actions">
        <PushPullControl
          activeMode={altitudeMode}
          onPush={() => {
            setMode("altitude", "managed");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "altitude",
              mode: "managed",
            });
          }}
          onPull={() => {
            setMode("altitude", "selected");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "altitude",
              mode: "selected",
            });
          }}
        />

        <div className="button-row">
          <MicroButton
            label="100"
            active={altitudeStepFeet === 100}
            onClick={() => {
              setAltitudeStepFeet(100);
              props.sendCommand({
                kind: "fcu.altitude.setStep",
                stepFeet: 100,
              });
            }}
          />
          <MicroButton
            label="1000"
            active={altitudeStepFeet === 1000}
            onClick={() => {
              setAltitudeStepFeet(1000);
              props.sendCommand({
                kind: "fcu.altitude.setStep",
                stepFeet: 1000,
              });
            }}
          />
        </div>

        <ValueRow
          label="Set altitude"
          value={altitudeDraft}
          onChange={(nextValue) => setDraft("altitude", nextValue)}
          onApply={() =>
            props.sendCommand({
              kind: "fcu.axis.setValue",
              axis: "altitude",
              value: Number(altitudeDraft),
            })
          }
          onCommit={() => undefined}
        />
      </div>
    </FlightModule>
  );
}

function VerticalSpeedModule(props: {
  state: AircraftState;
  sendCommand: (command: Command) => void;
}) {
  const verticalSpeedDraft = useFcuUiStore((state) => state.verticalSpeedDraft);
  const verticalSpeedMode = useFcuUiStore((state) => state.verticalSpeedMode);
  const setDraft = useFcuUiStore((state) => state.setDraft);
  const setMode = useFcuUiStore((state) => state.setMode);

  return (
    <FlightModule
      title="V/S / FPA"
      modeLabel={verticalSpeedMode === "managed" ? "Managed" : "Selected"}
    >
      <Readout value={verticalSpeedDraft} accent compact />

      <div className="module-actions">
        <PushPullControl
          activeMode={verticalSpeedMode}
          onPush={() => {
            setMode("verticalSpeed", "managed");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "verticalSpeed",
              mode: "managed",
            });
          }}
          onPull={() => {
            setMode("verticalSpeed", "selected");
            props.sendCommand({
              kind: "fcu.axis.setMode",
              axis: "verticalSpeed",
              mode: "selected",
            });
          }}
        />

        <div className="button-row">
          <MicroButton
            label={props.state.fcu.verticalSpeedDisplayMode === "vs" ? "V/S" : "FPA"}
            active={props.state.fcu.verticalSpeedDisplayMode === "vs"}
            onClick={() =>
              props.sendCommand({
                kind: "fcu.verticalSpeed.setDisplayMode",
                displayMode: props.state.fcu.verticalSpeedDisplayMode === "vs" ? "fpa" : "vs",
              })
            }
          />
          <MicroButton
            label="LEVEL"
            active={props.state.fcu.verticalSpeedSelectedFpm === 0}
            onClick={() =>
              props.sendCommand({
                kind: "fcu.axis.setValue",
                axis: "verticalSpeed",
                value: 0,
              })
            }
          />
        </div>

        <ValueRow
          label="Set V/S"
          value={verticalSpeedDraft}
          onChange={(nextValue) => setDraft("verticalSpeed", nextValue)}
          onApply={() =>
            props.sendCommand({
              kind: "fcu.axis.setValue",
              axis: "verticalSpeed",
              value: Number(verticalSpeedDraft),
            })
          }
          onCommit={() => undefined}
        />
      </div>
    </FlightModule>
  );
}

function SystemsRack(props: { state: AircraftState; sendCommand: (command: Command) => void }) {
  const com1Active = useFcuUiStore((state) => state.com1ActiveDraft);
  const com1Standby = useFcuUiStore((state) => state.com1StandbyDraft);
  const setCom1Field = useFcuUiStore((state) => state.setCom1Field);

  return (
    <section className="systems-rack">
      <div className="systems-header">
        <h3>Aircraft Systems</h3>
        <p>Radio and power controls remain in the same real-time command path.</p>
      </div>

      <div className="systems-grid">
        <div className="system-card">
          <div className="system-title">COM1</div>
          <ValueRow
            label="Active"
            value={com1Active}
            onChange={(nextValue) => setCom1Field("com1Active", nextValue)}
            onApply={() =>
              props.sendCommand({
                kind: "radio.com1.setActive",
                frequencyMHz: com1Active,
              })
            }
            onCommit={() => undefined}
          />
          <ValueRow
            label="Standby"
            value={com1Standby}
            onChange={(nextValue) => setCom1Field("com1Standby", nextValue)}
            onApply={() =>
              props.sendCommand({
                kind: "radio.com1.setStandby",
                frequencyMHz: com1Standby,
              })
            }
            onCommit={() => undefined}
          />
          <MicroButton
            label="SWAP"
            active={false}
            onClick={() => props.sendCommand({ kind: "radio.com1.swap" })}
          />
        </div>

        <div className="system-card">
          <div className="system-title">Electrical</div>
          <div className="button-stack">
            <PrimaryButton
              label={`Battery ${props.state.electrical.batteryOn ? "On" : "Off"}`}
              onClick={() =>
                props.sendCommand({
                  kind: "electrical.setBattery",
                  on: !props.state.electrical.batteryOn,
                })
              }
            />
            <PrimaryButton
              label={`APU ${props.state.electrical.apuOn ? "On" : "Off"}`}
              onClick={() =>
                props.sendCommand({
                  kind: "electrical.setApu",
                  on: !props.state.electrical.apuOn,
                })
              }
            />
            <PrimaryButton
              label={`A/THR ${props.state.fcu.autoThrottleOn ? "On" : "Off"}`}
              onClick={() =>
                props.sendCommand({
                  kind: "fcu.autoThrottle.toggle",
                  enabled: !props.state.fcu.autoThrottleOn,
                })
              }
            />
            <PrimaryButton
              label={`FD ${props.state.fcu.flightDirectorOn ? "On" : "Off"}`}
              onClick={() =>
                props.sendCommand({
                  kind: "fcu.flightDirector.toggle",
                  enabled: !props.state.fcu.flightDirectorOn,
                })
              }
            />
            <PrimaryButton
              label={`AP ${props.state.autopilot.apEngaged ? "On" : "Off"}`}
              onClick={() =>
                props.sendCommand({
                  kind: "fcu.autopilot.toggle",
                  enabled: !props.state.autopilot.apEngaged,
                })
              }
            />
          </div>
        </div>
      </div>
    </section>
  );
}

function NdPreview(props: { state: AircraftState }) {
  return (
    <section className="nd-preview">
      <div className="nd-backdrop" />
      <div className="nd-content">
        <p className="nd-label">ND SCANNER ACTIVE</p>
        <div className="nd-radar">
          <div className="nd-ring nd-ring-1" />
          <div className="nd-ring nd-ring-2" />
          <div className="nd-ring nd-ring-3" />
          <div className="nd-path" />
          <div className="nd-point" />
        </div>
        <div className="nd-metrics">
          <Metric label="Heading" value={formatHeading(props.state)} />
          <Metric label="Altitude" value={formatAltitude(props.state)} />
          <Metric label="AP" value={props.state.autopilot.apEngaged ? "ENGAGED" : "STANDBY"} />
        </div>
      </div>
    </section>
  );
}

function FlightModule(props: { title: string; modeLabel: string; children: ReactNode }) {
  return (
    <section className="flight-module">
      <div className="module-header">
        <span className="module-title">{props.title}</span>
        <span className="module-mode">{props.modeLabel}</span>
      </div>
      {props.children}
    </section>
  );
}

function Readout(props: { value: string; accent?: boolean; compact?: boolean }) {
  return (
    <div className={`fcu-readout ${props.compact ? "fcu-readout-compact" : ""}`}>
      <span className={`fcu-readout-value ${props.accent ? "fcu-readout-value-accent" : ""}`}>
        {props.value}
      </span>
      <span className="fcu-readout-dot" />
    </div>
  );
}

function PushPullControl(props: {
  activeMode: FcuAxisMode;
  onPush: () => void;
  onPull: () => void;
}) {
  return (
    <div className="push-pull-control" role="group" aria-label="Push pull control">
      <button
        type="button"
        className={`dial-button dial-button-push ${
          props.activeMode === "managed" ? "dial-button-active" : ""
        }`}
        onClick={props.onPush}
        aria-pressed={props.activeMode === "managed"}
      >
        <span className="dial-label-top">PUSH</span>
        <span className="dial-knob">
          <span className="dial-knob-mark" />
        </span>
        <span className="dial-label-bottom">Managed</span>
      </button>

      <button
        type="button"
        className={`dial-button dial-button-pull ${
          props.activeMode === "selected" ? "dial-button-active" : ""
        }`}
        onClick={props.onPull}
        aria-pressed={props.activeMode === "selected"}
      >
        <span className="dial-label-top">PULL</span>
        <span className="dial-knob">
          <span className="dial-knob-mark" />
        </span>
        <span className="dial-label-bottom">Selected</span>
      </button>
    </div>
  );
}

function MicroButton(props: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`micro-button ${props.active ? "micro-button-active" : ""}`}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
}

function PrimaryButton(props: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="primary-button" onClick={props.onClick}>
      {props.label}
    </button>
  );
}

function ValueRow(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onApply: () => void;
  onCommit?: () => void;
}) {
  return (
    <div className="value-row">
      <label className="value-label">
        <span>{props.label}</span>
        <input
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
          onBlur={props.onCommit}
        />
      </label>
      <button
        type="button"
        className="value-apply"
        onClick={() => {
          props.onApply();
          props.onCommit?.();
        }}
      >
        Apply
      </button>
    </div>
  );
}

function StripTile(props: { label: string; value: string }) {
  return (
    <div className="strip-tile">
      <span className="strip-label">{props.label}</span>
      <span className="strip-value">{props.value}</span>
    </div>
  );
}

function Metric(props: { label: string; value: string }) {
  return (
    <div className="metric">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
    </div>
  );
}

function MobileFooter(props: {
  activePanel: string;
  onNavigate: (panel: "overhead" | "pedestal" | "nd" | "checklist") => void;
}) {
  return (
    <footer className="mobile-footer">
      <FooterButton
        active={props.activePanel === "pedestal"}
        label="RMP 1"
        onClick={() => props.onNavigate("pedestal")}
      />
      <FooterButton
        active={props.activePanel === "nd"}
        label="NAV"
        onClick={() => props.onNavigate("nd")}
      />
      <FooterButton
        active={props.activePanel === "overhead"}
        label="RAD"
        onClick={() => props.onNavigate("overhead")}
      />
      <FooterButton
        active={props.activePanel === "checklist"}
        label="DATA"
        onClick={() => props.onNavigate("checklist")}
      />
    </footer>
  );
}

function FooterButton(props: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`footer-button ${props.active ? "footer-button-active" : ""}`}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
}

function formatHeading(state: AircraftState): string {
  const value = state.fcu.headingMode === "selected"
    ? state.fcu.headingSelectedDegrees ?? state.autopilot.targetHeadingDegrees ?? state.autopilot.headingDegrees
    : state.autopilot.headingDegrees ?? state.autopilot.targetHeadingDegrees ?? state.fcu.headingSelectedDegrees;

  return value === null ? "---" : pad3(Math.round(value));
}

function formatAltitude(state: AircraftState): string {
  const value = state.fcu.altitudeMode === "selected"
    ? state.fcu.altitudeSelectedFeet ?? state.autopilot.targetAltitudeFeet ?? state.autopilot.altitudeFeet
    : state.autopilot.altitudeFeet ?? state.autopilot.targetAltitudeFeet ?? state.fcu.altitudeSelectedFeet;

  return value === null ? "-----" : String(Math.round(value));
}

function formatVerticalSpeed(state: AircraftState): string {
  const value =
    state.fcu.verticalSpeedMode === "selected"
      ? state.fcu.verticalSpeedSelectedFpm ?? state.autopilot.verticalSpeedFpm
      : state.autopilot.verticalSpeedFpm ?? state.fcu.verticalSpeedSelectedFpm;

  if (value === null) {
    return "---";
  }

  const sign = value > 0 ? "+" : "";
  return `${sign}${Math.round(value)}`;
}

function formatSpeed(state: AircraftState): string {
  const value =
    state.fcu.speedMode === "selected"
      ? state.fcu.speedSelectedKnots ?? state.autopilot.targetSpeedKnots ?? state.autopilot.speedKnots
      : state.autopilot.speedKnots ?? state.fcu.speedSelectedKnots ?? state.autopilot.targetSpeedKnots;

  if (value === null) {
    return "---";
  }

  return state.fcu.speedDisplayMode === "mach" ? `M ${formatMach(value)}` : `${Math.round(value)}`;
}

function formatMach(knots: number): string {
  return (knots / 666).toFixed(2).replace(/^0/, "");
}

function pad3(value: number): string {
  return value.toString().padStart(3, "0");
}
