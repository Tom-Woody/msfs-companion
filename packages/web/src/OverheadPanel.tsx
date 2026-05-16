import { type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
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
  onExitPanel: () => void;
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
          <button type="button" className="shell-button overhead-exit-button" onClick={props.onExitPanel}>
            Autoflight
          </button>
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
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "battery1",
                })
              }
            />
            <KorryButton
              label="BAT 2"
              state={overhead.battery2}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "battery2",
                })
              }
            />
            <KorryButton
              label="IDG 1"
              state={overhead.idg1}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "idg1",
                })
              }
            />
            <KorryButton
              label="IDG 2"
              state={overhead.idg2}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "idg2",
                })
              }
            />
            <KorryButton
              label="GEN 1"
              state={overhead.gen1}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "gen1",
                })
              }
            />
            <KorryButton
              label="EXT PWR"
              state={overhead.externalPower}
              accent={overhead.externalPowerAvailableOn ? "AVAILABLE" : "UNAVAIL"}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "externalPower",
                })
              }
            />
            <KorryButton
              label="GEN 2"
              state={overhead.gen2}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "gen2",
                })
              }
            />
            <KorryButton
              label="BUS TIE"
              state={overhead.busTie}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "busTie",
                })
              }
            />
            <KorryButton
              label="AC ESS FEED"
              state={overhead.acEssFeedNormal ? "on" : "off"}
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.setElectricalSwitch",
                  item: "acEssFeed",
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
              onPress={() =>
                props.sendCommand({
                  kind: "overhead.apu.toggleMaster",
                })
              }
            />
            <KorryButton
              label="AVAIL"
              state={overhead.apuAvailableOn ? "on" : "off"}
              onPress={() =>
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
          <div className="overhead-panel-note">
            The current FBW overhead model does not expose this simplified hydraulic control block yet.
            The pressure readouts remain visible, but the switches are intentionally disabled until we
            can map the real hyd panel.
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
  onPress: () => void;
}) {
  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    console.log(`[web][diag] Korry press ${props.label}`);
    props.onPress();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    console.log(`[web][diag] Korry keypress ${props.label}`);
    props.onPress();
  }

  return (
    <button
      type="button"
      className="korry-button overhead-korry-button"
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
    >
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
