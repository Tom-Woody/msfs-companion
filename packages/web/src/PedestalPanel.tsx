import { type AircraftState, type Command } from "@sim/shared";

type ThrottleDetent = "toga" | "flex" | "cl" | "idle" | "rev";
type SpeedBrakePosition = "ret" | "half" | "full";
type FlapPosition = "0" | "1" | "2" | "3" | "full";
type EngineMode = "crank" | "norm" | "ign-start";

const throttleDetents: ThrottleDetent[] = ["toga", "flex", "cl", "idle", "rev"];

const throttleLabels: Record<ThrottleDetent, string> = {
  toga: "TOGA",
  flex: "FLX/MCT",
  cl: "CL",
  idle: "IDLE",
  rev: "REV",
};

const speedBrakeLabels: Record<SpeedBrakePosition, string> = {
  ret: "RET",
  half: "1/2",
  full: "FULL",
};

const flapLabels: Record<FlapPosition, string> = {
  "0": "0",
  "1": "1",
  "2": "2",
  "3": "3",
  full: "FULL",
};

const engineModeLabels: Record<EngineMode, string> = {
  crank: "CRANK",
  norm: "NORM",
  "ign-start": "IGN/START",
};

export function PedestalPanel(props: {
  aircraftState: AircraftState;
  connectionStatus: AircraftState["connectionStatus"];
  lastMessage: string;
  sendCommand: (command: Command) => void;
}) {
  const connectionLabel = props.connectionStatus.toUpperCase();
  const pedestal = props.aircraftState.pedestal;
  const thrustRating = pedestal.thrustRatingPercent;

  return (
    <section className="pedestal-panel">
      <div className="pedestal-panel-header">
        <div className="pedestal-panel-brand">
          <p className="eyebrow">Pedestal Unit</p>
          <h1>Throttle Quadrant</h1>
          <p className="lede">
            Local cockpit controls for thrust, speed brake, flaps, and pedestal systems. These
            controls are interactive in the UI only for now and do not send simulator commands.
          </p>
        </div>

        <div className="pedestal-panel-meta">
          <div className="cockpit-shell-connection pedestal-shell-connection">
            <span className={`status-dot status-dot-${props.connectionStatus}`} />
            <div>
              <span className="cockpit-shell-connection-label">{connectionLabel}</span>
              <span className="cockpit-shell-connection-message">{props.lastMessage}</span>
            </div>
          </div>
          <div className="pedestal-status-strip">
            <StatusChip label="THRUST RATING" value={`${thrustRating.toFixed(1)} % N1`} tone="primary" />
            <StatusChip label="ENGINE MODE" value={engineModeLabels[pedestal.engineMode]} tone="secondary" />
          </div>
        </div>
      </div>

      <div className="pedestal-main-grid">
        <section className="pedestal-side-card">
          <SectionHeader label="SPEED BRAKE" />
          <div className="pedestal-vertical-card">
            <VerticalIndicator
              position={pedestal.speedBrakePosition}
              topLabel="RET"
              bottomLabel="FULL"
              middleLabel="1/2"
            />
            <button
              type="button"
              className="pedestal-cycle-button"
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.speedBrake.setPosition",
                  position: cycleSpeedBrake(pedestal.speedBrakePosition),
                })
              }
            >
              {speedBrakeLabels[pedestal.speedBrakePosition]}
            </button>
          </div>
        </section>

        <section className="pedestal-center-card">
          <SectionHeader label="THROTTLE QUADRANT" />
          <div className="pedestal-throttle-layout">
            <div className="pedestal-detent-labels pedestal-detent-labels-left" aria-hidden="true">
              {throttleDetents.map((detent) => (
                <span key={`left-${detent}`}>{throttleLabels[detent]}</span>
              ))}
            </div>

            <div className="pedestal-throttle-bay">
              <ThrottleLever
                label="ENG 1"
                detent={pedestal.leftThrottleDetent}
                onClick={() =>
                  props.sendCommand({
                    kind: "pedestal.throttle.setDetent",
                    engine: 1,
                    detent: cycleThrottle(pedestal.leftThrottleDetent),
                  })
                }
                tone="primary"
              />
              <ThrottleLever
                label="ENG 2"
                detent={pedestal.rightThrottleDetent}
                onClick={() =>
                  props.sendCommand({
                    kind: "pedestal.throttle.setDetent",
                    engine: 2,
                    detent: cycleThrottle(pedestal.rightThrottleDetent),
                  })
                }
                tone="secondary"
              />
            </div>

            <div className="pedestal-detent-labels pedestal-detent-labels-right" aria-hidden="true">
              {throttleDetents.map((detent) => (
                <span key={`right-${detent}`} className={detent === "idle" ? "pedestal-detent-active" : ""}>
                  {throttleLabels[detent]}
                </span>
              ))}
            </div>
          </div>
        </section>

        <section className="pedestal-side-card pedestal-side-card-right">
          <SectionHeader label="FLAPS" />
          <div className="pedestal-vertical-card">
            <VerticalIndicator
              position={flapsPositionMap[pedestal.flapPosition]}
              topLabel="0"
              bottomLabel="FULL"
              middleLabel="1/2"
            />
            <button
              type="button"
              className="pedestal-cycle-button"
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.flaps.setPosition",
                  position: cycleFlaps(pedestal.flapPosition),
                })
              }
            >
              {flapLabels[pedestal.flapPosition]}
            </button>
          </div>
        </section>

        <section className="pedestal-lower-card">
          <div className="pedestal-lower-grid">
            <PedestalSwitchBlock
              label="ENG 1 MASTER"
              value={pedestal.engineMaster1On ? "ON" : "OFF"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.engineMaster.toggle",
                  engine: 1,
                })
              }
            />
            <ModeSelector
              value={pedestal.engineMode}
              onChange={(value) =>
                props.sendCommand({
                  kind: "pedestal.engineMode.set",
                  mode: value,
                })
              }
            />
            <PedestalSwitchBlock
              label="ENG 2 MASTER"
              value={pedestal.engineMaster2On ? "ON" : "OFF"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.engineMaster.toggle",
                  engine: 2,
                })
              }
            />
          </div>
        </section>

        <section className="pedestal-card">
          <SectionHeader label="APU UNIT" />
          <div className="pedestal-card-grid">
            <KorryTile
              label="MASTER"
              state={pedestal.apuMasterOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.apu.toggleMaster",
                })
              }
            />
            <KorryTile
              label="START"
              state={pedestal.apuStartOn ? "on" : "auto"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.apu.toggleStart",
                })
              }
            />
          </div>
        </section>

        <section className="pedestal-card">
          <SectionHeader label="GPWS" />
          <div className="pedestal-card-grid">
            <KorryTile
              label="TERR"
              state={pedestal.gpwsTerrainOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.gpws.toggleTerrain",
                })
              }
            />
            <KorryTile
              label="SYS"
              state={pedestal.gpwsSystemArmed ? "auto" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.gpws.toggleSystem",
                })
              }
            />
          </div>
        </section>

        <section className="pedestal-card">
          <SectionHeader label="FUEL PUMPS" />
          <div className="pedestal-card-grid">
            <KorryTile
              label="TK 1"
              state={pedestal.fuelLeftPumpOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.fuel.togglePump",
                  tank: "left",
                  pump: 1,
                })
              }
            />
            <KorryTile
              label="TK 2"
              state={pedestal.fuelRightPumpOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.fuel.togglePump",
                  tank: "right",
                  pump: 2,
                })
              }
            />
            <KorryTile
              label="CTR"
              state={pedestal.fuelCenterPumpOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.fuel.togglePump",
                  tank: "center",
                  pump: 1,
                })
              }
            />
          </div>
        </section>

        <section className="pedestal-card">
          <SectionHeader label="ANTI ICE" />
          <div className="pedestal-card-grid">
            <KorryTile
              label="WING"
              state={pedestal.antiIceWingOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.antiIce.toggle",
                  system: "wing",
                })
              }
            />
            <KorryTile
              label="ENG"
              state={pedestal.antiIceEngineOn ? "on" : "off"}
              onClick={() =>
                props.sendCommand({
                  kind: "pedestal.antiIce.toggle",
                  system: "engine",
                })
              }
            />
          </div>
        </section>

        <section className="pedestal-card pedestal-telemetry-card">
          <SectionHeader label="TELEMETRY" />
          <div className="pedestal-telemetry-top">
            <div>
              <span className="pedestal-telemetry-label">THRUST RATING</span>
              <h2>
                {thrustRating.toFixed(1)} <span>% N1</span>
              </h2>
            </div>
            <div className="pedestal-telemetry-icon">A</div>
          </div>

          <div className="pedestal-telemetry-grid">
            <TelemetryStat label="EGT" value="540°C" tone="secondary" />
            <TelemetryStat label="FF" value="2400 KG" tone="primary" />
            <TelemetryStat label="OIL P" value="84 PSI" tone="secondary" />
          </div>
        </section>
      </div>
    </section>
  );
}

function SectionHeader(props: { label: string }) {
  return (
    <div className="pedestal-section-header">
      <h2>{props.label}</h2>
      <span />
    </div>
  );
}

function StatusChip(props: { label: string; value: string; tone: "primary" | "secondary" }) {
  return (
    <div className={`pedestal-status-chip pedestal-status-chip-${props.tone}`}>
      <span className="pedestal-status-chip-label">{props.label}</span>
      <span className="pedestal-status-chip-value">{props.value}</span>
    </div>
  );
}

function VerticalIndicator(props: {
  position: SpeedBrakePosition;
  topLabel: string;
  middleLabel: string;
  bottomLabel: string;
}) {
  return (
    <div className="pedestal-vertical-indicator">
      <div className="pedestal-vertical-track">
        <div className={`pedestal-vertical-handle pedestal-vertical-handle-${props.position}`} />
      </div>
      <div className="pedestal-vertical-labels">
        <span>{props.topLabel}</span>
        <span className="pedestal-vertical-active">{props.middleLabel}</span>
        <span>{props.bottomLabel}</span>
      </div>
    </div>
  );
}

function ThrottleLever(props: {
  label: string;
  detent: ThrottleDetent;
  tone: "primary" | "secondary";
  onClick: () => void;
}) {
  return (
    <button type="button" className="pedestal-lever" onClick={props.onClick}>
      <span className="pedestal-lever-track" />
      <span className="pedestal-lever-handle" data-tone={props.tone} data-detent={props.detent}>
        <span className="pedestal-lever-grip" />
      </span>
      <span className="pedestal-lever-label">{props.label}</span>
    </button>
  );
}

function PedestalSwitchBlock(props: {
  label: string;
  value: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="pedestal-switch-block" onClick={props.onClick}>
      <span className="pedestal-switch-label">{props.label}</span>
      <span className="pedestal-switch-slot">
        <span className="pedestal-switch-toggle" />
      </span>
      <span className="pedestal-switch-value">{props.value}</span>
    </button>
  );
}

function ModeSelector(props: {
  value: EngineMode;
  onChange: (value: EngineMode) => void;
}) {
  return (
    <button
      type="button"
      className="pedestal-mode-selector"
      onClick={() => props.onChange(cycleEngineMode(props.value))}
    >
      <div className="pedestal-mode-ring">
        <div className={`pedestal-mode-handle pedestal-mode-handle-${props.value}`} />
      </div>
      <span className="pedestal-mode-label">ENG MODE</span>
      <span className="pedestal-mode-value">{engineModeLabels[props.value]}</span>
    </button>
  );
}

function KorryTile(props: {
  label: string;
  state: "off" | "on" | "auto";
  onClick: () => void;
}) {
  return (
    <button type="button" className="pedestal-korry-tile" onClick={props.onClick}>
      <span className="pedestal-korry-tile-label">{props.label}</span>
      <span className={`pedestal-korry-tile-value pedestal-korry-tile-value-${props.state}`}>
        {props.state.toUpperCase()}
      </span>
    </button>
  );
}

function TelemetryStat(props: { label: string; value: string; tone: "primary" | "secondary" }) {
  return (
    <div className="pedestal-telemetry-stat">
      <span className="pedestal-telemetry-stat-label">{props.label}</span>
      <span className={`pedestal-telemetry-stat-value pedestal-telemetry-stat-value-${props.tone}`}>
        {props.value}
      </span>
    </div>
  );
}

function cycleSpeedBrake(position: SpeedBrakePosition): SpeedBrakePosition {
  if (position === "ret") {
    return "half";
  }

  if (position === "half") {
    return "full";
  }

  return "ret";
}

const flapsPositionMap: Record<FlapPosition, SpeedBrakePosition> = {
  "0": "ret",
  "1": "ret",
  "2": "half",
  "3": "half",
  full: "full",
};

function cycleFlaps(position: FlapPosition): FlapPosition {
  if (position === "0") {
    return "1";
  }

  if (position === "1") {
    return "2";
  }

  if (position === "2") {
    return "3";
  }

  if (position === "3") {
    return "full";
  }

  return "0";
}

function cycleThrottle(detent: ThrottleDetent): ThrottleDetent {
  const index = throttleDetents.indexOf(detent);
  return throttleDetents[(index + 1) % throttleDetents.length]!;
}

function cycleEngineMode(mode: EngineMode): EngineMode {
  if (mode === "crank") {
    return "norm";
  }

  if (mode === "norm") {
    return "ign-start";
  }

  return "crank";
}
