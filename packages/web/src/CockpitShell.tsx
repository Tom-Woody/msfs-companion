import { useEffect, useState, type ReactNode } from "react";
import { type AircraftState } from "@sim/shared";
import { FcuCockpit } from "./FcuCockpit";
import { OverheadPanel } from "./OverheadPanel";
import { PedestalPanel } from "./PedestalPanel";
import { RadiosPanel } from "./RadiosPanel";
import { useAircraftState } from "./useAircraftState";

type Aircraft = "a320" | "b737";
type Panel = "autoflight" | "pedestal" | "radios" | "overhead";

export function CockpitShell() {
  const { connectionStatus, aircraftState, lastMessage, sendCommand, setAircraftSelection } =
    useAircraftState();
  const [aircraft, setAircraft] = useState<Aircraft>("a320");
  const [panel, setPanel] = useState<Panel>("autoflight");

  useEffect(() => {
    setAircraftSelection(aircraft);
  }, [aircraft, setAircraftSelection]);

  return (
    <div className="cockpit-shell">
      <header className="cockpit-shell-header">
        <div className="cockpit-shell-brand">
          <p className="cockpit-shell-eyebrow">Cockpit Shell</p>
          <h1>Aircraft selection and panel routing</h1>
          <p className="cockpit-shell-lede">
            UI-only navigation on top of the live sim connection. The selected aircraft changes the
            view, not the backend runtime.
          </p>
        </div>

        <div className="cockpit-shell-meta">
          <div className="cockpit-shell-connection">
            <span className={`status-dot status-dot-${connectionStatus}`} />
            <div>
              <span className="cockpit-shell-connection-label">{connectionStatus.toUpperCase()}</span>
              <span className="cockpit-shell-connection-message">{lastMessage}</span>
            </div>
          </div>
        </div>
      </header>

      <div className="cockpit-shell-controls">
        <ControlGroup label="Aircraft">
          <ShellButton
            active={aircraft === "a320"}
            label="A320"
            onClick={() => {
              setAircraft("a320");
              setPanel("autoflight");
            }}
          />
          <ShellButton
            active={aircraft === "b737"}
            label="B737"
            onClick={() => {
              setAircraft("b737");
              setPanel("autoflight");
            }}
          />
        </ControlGroup>

        {panel === "overhead" ? null : (
          <ControlGroup label="Panels">
            <ShellButton active={panel === "autoflight"} label="Autoflight" onClick={() => setPanel("autoflight")} />
            <ShellButton active={panel === "pedestal"} label="Pedestal" onClick={() => setPanel("pedestal")} />
            <ShellButton active={panel === "radios"} label="Radios" onClick={() => setPanel("radios")} />
            <ShellButton active={false} label="Overhead" onClick={() => setPanel("overhead")} />
          </ControlGroup>
        )}
      </div>

      <main className="cockpit-shell-content">
        {aircraft === "a320" && panel === "autoflight" ? (
          <FcuCockpit
            aircraftState={aircraftState}
            sendCommand={sendCommand}
          />
        ) : panel === "radios" ? (
          <RadiosPanel
            aircraftState={aircraftState}
            connectionStatus={connectionStatus}
            lastMessage={lastMessage}
            sendCommand={sendCommand}
          />
        ) : panel === "overhead" ? (
          <OverheadPanel
            aircraftState={aircraftState}
            connectionStatus={connectionStatus}
            lastMessage={lastMessage}
            sendCommand={sendCommand}
            onExitPanel={() => setPanel("autoflight")}
          />
        ) : panel === "pedestal" ? (
          <PedestalPanel
            aircraftState={aircraftState}
            connectionStatus={connectionStatus}
            lastMessage={lastMessage}
            sendCommand={sendCommand}
          />
        ) : (
          <PlaceholderPanel aircraft={aircraft} panel={panel} connectionStatus={connectionStatus} />
        )}
      </main>
    </div>
  );
}

function ControlGroup(props: { label: string; children: ReactNode }) {
  return (
    <section className="cockpit-control-group">
      <span className="cockpit-control-label">{props.label}</span>
      <div className="cockpit-control-row">{props.children}</div>
    </section>
  );
}

function ShellButton(props: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`shell-button ${props.active ? "shell-button-active" : ""}`}
      onClick={() => {
        console.log(`[web][diag] Shell nav ${props.label}`);
        props.onClick();
      }}
      aria-pressed={props.active}
    >
      {props.label}
    </button>
  );
}

function PlaceholderPanel(props: {
  aircraft: Aircraft;
  panel: Panel;
  connectionStatus: AircraftState["connectionStatus"];
}) {
  return (
    <section className="placeholder-panel">
      <div className="placeholder-card">
        <p className="placeholder-kicker">
          {props.aircraft.toUpperCase()} / {props.panel.toUpperCase()}
        </p>
        <h2>{panelTitle(props.aircraft)}</h2>
        <p className="placeholder-text">
          This panel is not implemented yet. The shell is routing navigation locally, while the live
          websocket connection continues to power the A320 autoflight view.
        </p>
        <div className="placeholder-status">
          <span className={`status-dot status-dot-${props.connectionStatus}`} />
          <span>{props.connectionStatus.toUpperCase()}</span>
        </div>
      </div>
    </section>
  );
}

function panelTitle(aircraft: Aircraft): string {
  if (aircraft === "b737") {
    return "B737 Autoflight Placeholder";
  }

  return "Autoflight Placeholder";
}
