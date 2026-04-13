import { type ReactNode } from "react";
import {
  type AircraftState,
  type Command,
  type OverheadLightMode,
  type OverheadSwitchPosition,
} from "@sim/shared";

export function OverheadPanel(props: {
  aircraftState: AircraftState;
  connectionStatus: AircraftState["connectionStatus"];
  lastMessage: string;
  sendCommand: (command: Command) => void;
}) {
  const connectionLabel = props.connectionStatus.toUpperCase();
  const overhead = props.aircraftState.overhead;

  return (
    <section className="overhead-panel">
      <div className="overhead-panel-header">
        <div className="overhead-panel-brand">
          <p className="eyebrow">Overhead System Panel</p>
          <h1>Primary System Controls</h1>
          <p className="lede">
            Backend-backed overhead controls for the A320 layout. The switches stay responsive in
            the shell while the adapter owns the current state.
          </p>
        </div>

        <div className="overhead-panel-meta">
          <div className="cockpit-shell-connection overhead-shell-connection">
            <span className={`status-dot status-dot-${props.connectionStatus}`} />
            <div>
              <span className="cockpit-shell-connection-label">{connectionLabel}</span>
              <span className="cockpit-shell-connection-message">{props.lastMessage}</span>
            </div>
          </div>
          <div className="overhead-status-strip">
            <StatusChip label="DC BUS 1" value={overhead.battery1.toUpperCase()} tone="primary" />
            <StatusChip label="AC BUS 1" value={overhead.gen1.toUpperCase()} tone="secondary" />
          </div>
        </div>
      </div>

      <div className="overhead-grid">
        <section className="overhead-card overhead-electrical-card">
          <SectionHeader label="ELEC" />
          <div className="overhead-electrical-grid">
            <KorryButton
              label="BAT 1"
              state={overhead.battery1}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "battery1",
                  position: cycleSwitch(overhead.battery1),
                })
              }
            />
            <KorryButton
              label="BAT 2"
              state={overhead.battery2}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "battery2",
                  position: cycleSwitch(overhead.battery2),
                })
              }
            />
            <KorryButton
              label="IDG 1"
              state={overhead.idg1}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "idg1",
                  position: cycleSwitch(overhead.idg1),
                })
              }
            />
            <KorryButton
              label="IDG 2"
              state={overhead.idg2}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "idg2",
                  position: cycleSwitch(overhead.idg2),
                })
              }
            />
            <KorryButton
              label="GEN 1"
              state={overhead.gen1}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "gen1",
                  position: cycleSwitch(overhead.gen1),
                })
              }
            />
            <KorryButton
              label="EXT PWR"
              state={overhead.externalPower}
              accent="AVAILABLE"
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "externalPower",
                  position: cycleSwitch(overhead.externalPower),
                })
              }
            />
            <KorryButton
              label="GEN 2"
              state={overhead.gen2}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "gen2",
                  position: cycleSwitch(overhead.gen2),
                })
              }
            />
            <KorryButton
              label="BUS TIE"
              state={overhead.busTie}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "busTie",
                  position: cycleSwitch(overhead.busTie),
                })
              }
            />
          </div>
        </section>

        <section className="overhead-card overhead-apu-card">
          <SectionHeader label="APU" />
          <div className="overhead-apu-grid">
            <KorryButton
              label="MASTER"
              state={overhead.apuMasterOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.apu.toggleMaster",
                })
              }
            />
            <KorryButton
              label="AVAIL"
              state={overhead.apuAvailableOn ? "auto" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "overhead.apu.toggleAvailability",
                })
              }
            />
          </div>
          <div className="overhead-meter">
            <div className="overhead-meter-label">
              <span>EGT</span>
              <span className="overhead-meter-value">{overhead.apuEgtCelsius}°C</span>
            </div>
            <div className="overhead-meter-track">
              <div className="overhead-meter-fill" style={{ width: "60%" }} />
            </div>
          </div>
        </section>

        <section className="overhead-card overhead-fuel-card">
          <SectionHeader label="FUEL" />
          <div className="overhead-three-column">
            <FuelColumn
              title="L TK"
              pumps={[overhead.fuelLeftPump1On, overhead.fuelLeftPump2On]}
              onToggle={(index) =>
                props.sendCommand({
                  kind: "overhead.fuel.togglePump",
                  tank: "left",
                  pump: (index + 1) as 1 | 2,
                })
              }
            />
            <FuelColumn
              title="CTR TK"
              pumps={[overhead.fuelCenterPump1On, overhead.fuelCenterPump2On]}
              onToggle={(index) =>
                props.sendCommand({
                  kind: "overhead.fuel.togglePump",
                  tank: "center",
                  pump: (index + 1) as 1 | 2,
                })
              }
            />
            <FuelColumn
              title="R TK"
              pumps={[overhead.fuelRightPump1On, overhead.fuelRightPump2On]}
              onToggle={(index) =>
                props.sendCommand({
                  kind: "overhead.fuel.togglePump",
                  tank: "right",
                  pump: (index + 1) as 1 | 2,
                })
              }
            />
          </div>
        </section>

        <section className="overhead-card overhead-hyd-card">
          <SectionHeader label="HYD" />
          <div className="overhead-three-column">
            <HydColumn
              title="GREEN"
              tone="secondary"
              pressure="3000 PSI"
              enabled={overhead.hydraulicGreenOn}
              onToggle={() =>
                props.sendCommand({
                  kind: "overhead.hydraulic.toggle",
                  circuit: "green",
                })
              }
            />
            <HydColumn
              title="BLUE"
              tone="primary"
              pressure="2980 PSI"
              enabled={overhead.hydraulicBlueOn}
              onToggle={() =>
                props.sendCommand({
                  kind: "overhead.hydraulic.toggle",
                  circuit: "blue",
                })
              }
            />
            <HydColumn
              title="YELLOW"
              tone="warning"
              pressure="3010 PSI"
              enabled={overhead.hydraulicYellowOn}
              onToggle={() =>
                props.sendCommand({
                  kind: "overhead.hydraulic.toggle",
                  circuit: "yellow",
                })
              }
            />
          </div>
        </section>

        <section className="overhead-card overhead-lights-card">
          <SectionHeader label="EXT LT" />
          <div className="overhead-lights-grid">
            <LightGroup label="STROBE">
              <TogglePillGroup
                value={overhead.strobe}
                options={[
                  { label: "OFF", value: "off" },
                  { label: "AUTO", value: "auto" },
                  { label: "ON", value: "on" },
                ]}
                onChange={(value) =>
                  props.sendCommand({
                    kind: "overhead.light.setMode",
                    light: "strobe",
                    mode: value,
                  })
                }
              />
            </LightGroup>
            <LightGroup label="BEACON">
              <TogglePillGroup
                value={overhead.beacon}
                options={[
                  { label: "OFF", value: "off" },
                  { label: "ON", value: "on" },
                ]}
                onChange={(value) =>
                  props.sendCommand({
                    kind: "overhead.light.setMode",
                    light: "beacon",
                    mode: value,
                  })
                }
              />
            </LightGroup>
            <LightGroup label="WING">
              <TogglePillGroup
                value={overhead.wing}
                options={[
                  { label: "OFF", value: "off" },
                  { label: "ON", value: "on" },
                ]}
                onChange={(value) =>
                  props.sendCommand({
                    kind: "overhead.light.setMode",
                    light: "wing",
                    mode: value,
                  })
                }
              />
            </LightGroup>
            <LightGroup label="LANDING">
              <TogglePillGroup
                value={overhead.landing}
                options={[
                  { label: "RETRACT", value: "retract" },
                  { label: "OFF", value: "off" },
                  { label: "ON", value: "on" },
                ]}
                onChange={(value) =>
                  props.sendCommand({
                    kind: "overhead.light.setMode",
                    light: "landing",
                    mode: value as OverheadLightMode,
                  })
                }
              />
            </LightGroup>
          </div>
        </section>
      </div>
    </section>
  );
}

function SectionHeader(props: { label: string }) {
  return (
    <div className="overhead-section-header">
      <h2>{props.label}</h2>
      <span />
    </div>
  );
}

function StatusChip(props: { label: string; value: string; tone: "primary" | "secondary" }) {
  return (
    <div className={`overhead-status-chip overhead-status-chip-${props.tone}`}>
      <span className="overhead-status-chip-label">{props.label}</span>
      <span className="overhead-status-chip-value">{props.value}</span>
    </div>
  );
}

function KorryButton(props: {
  label: string;
  state: OverheadSwitchPosition;
  accent?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="korry-button overhead-korry-button" onClick={props.onClick}>
      <div className="korry-upper">
        <span className="overhead-korry-label">{props.label}</span>
      </div>
      <div className={`korry-lower overhead-korry-state overhead-state-${props.state}`}>
        <span>{props.accent ?? stateLabel(props.state)}</span>
      </div>
    </button>
  );
}

function FuelColumn(props: {
  title: string;
  pumps: boolean[];
  onToggle: (index: number) => void;
}) {
  return (
    <div className="overhead-column">
      <p className="overhead-column-title">{props.title}</p>
      {props.pumps.map((enabled, index) => (
        <button
          key={`${props.title}-${index}`}
          type="button"
          className="overhead-pump-button"
          onClick={() => props.onToggle(index)}
        >
          <span className="overhead-pump-label">PUMP {index + 1}</span>
          <span className={`overhead-pump-state ${enabled ? "overhead-pump-state-on" : "overhead-pump-state-off"}`}>
            {enabled ? "ON" : "OFF"}
          </span>
        </button>
      ))}
    </div>
  );
}

function HydColumn(props: {
  title: string;
  tone: "primary" | "secondary" | "warning";
  pressure: string;
  enabled: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="overhead-column">
      <div className="overhead-hyd-head">
        <span className={`overhead-hyd-dot overhead-hyd-dot-${props.tone}`} />
        <p className="overhead-column-title">{props.title}</p>
      </div>
      <button type="button" className="overhead-pump-button" onClick={props.onToggle}>
        <span className="overhead-pump-label">ENG PUMP</span>
        <span className={`overhead-pump-state ${props.enabled ? "overhead-pump-state-on" : "overhead-pump-state-off"}`}>
          {props.enabled ? "ON" : "AUTO"}
        </span>
      </button>
      <div className="overhead-pressure">{props.pressure}</div>
    </div>
  );
}

function LightGroup(props: { label: string; children: ReactNode }) {
  return (
    <div className="overhead-light-group">
      <span className="overhead-light-label">{props.label}</span>
      {props.children}
    </div>
  );
}

function TogglePillGroup<T extends string>(props: {
  value: T;
  options: Array<{ label: string; value: T }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="overhead-pill-group">
      {props.options.map((option) => (
        <button
          key={option.label}
          type="button"
          className={`overhead-pill ${props.value === option.value ? "overhead-pill-active" : ""}`}
          onClick={() => props.onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function cycleSwitch(state: OverheadSwitchPosition): OverheadSwitchPosition {
  if (state === "off") {
    return "on";
  }

  if (state === "on") {
    return "auto";
  }

  if (state === "auto") {
    return "disc";
  }

  return "off";
}

function stateLabel(state: OverheadSwitchPosition): string {
  switch (state) {
    case "off":
      return "OFF";
    case "on":
      return "ON";
    case "auto":
      return "AUTO";
    case "disc":
      return "DISC";
  }
}
