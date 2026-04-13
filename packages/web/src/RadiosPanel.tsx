import { useEffect, useState } from "react";
import { type AircraftState, type Command, type RadioPanelMode } from "@sim/shared";

const keypadKeys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "CLR"];

const radioModes: Record<
  RadioPanelMode,
  {
    label: string;
    helper: string;
    selectedMode: string;
    displayClassName?: string;
  }
> = {
  vhf1: {
    label: "VHF 1",
    helper: "COMM 1",
    selectedMode: "Automatic",
  },
  vhf2: {
    label: "VHF 2",
    helper: "COMM 2",
    selectedMode: "Automatic",
    displayClassName: "radios-value-secondary",
  },
  nav: {
    label: "NAV",
    helper: "NAV 1",
    selectedMode: "Tuning",
    displayClassName: "radios-value-nav",
  },
};

export function RadiosPanel(props: {
  aircraftState: AircraftState;
  connectionStatus: AircraftState["connectionStatus"];
  lastMessage: string;
  sendCommand: (command: Command) => void;
}) {
  const connectionLabel = props.connectionStatus.toUpperCase();
  const [selectedRadio, setSelectedRadio] = useState<RadioPanelMode>("vhf1");
  const [draftValues, setDraftValues] = useState<Record<RadioPanelMode, string>>(() => ({
    vhf1: props.aircraftState.radioPanel.vhf1.standbyFrequencyMHz,
    vhf2: props.aircraftState.radioPanel.vhf2.standbyFrequencyMHz,
    nav: props.aircraftState.radioPanel.nav.standbyFrequencyMHz,
  }));

  const radio = radioModes[selectedRadio];
  const radioState = props.aircraftState.radioPanel[selectedRadio];
  const draftValue = draftValues[selectedRadio];

  useEffect(() => {
    setDraftValues((current) => ({
      ...current,
      [selectedRadio]: radioState.standbyFrequencyMHz,
    }));
  }, [radioState.standbyFrequencyMHz, selectedRadio]);

  return (
    <section className="radios-panel">
      <div className="radios-panel-header">
        <div className="radios-panel-brand">
          <p className="eyebrow">Radio Management Panel</p>
          <h1>COMMS Control Surface</h1>
          <p className="lede">
            Backend-backed radio tuning for the cockpit shell. The selector stays local while the
            frequencies and transfer actions flow through the shared simulator state.
          </p>
        </div>
        <div className="radios-panel-meta">
          <div className="cockpit-shell-connection radios-shell-connection">
            <span className={`status-dot status-dot-${props.connectionStatus}`} />
            <div>
              <span className="cockpit-shell-connection-label">{connectionLabel}</span>
              <span className="cockpit-shell-connection-message">{props.lastMessage}</span>
            </div>
          </div>
          <div className="version-chip radios-version-chip">CONNECTED</div>
        </div>
      </div>

      <div className="radios-grid">
        <section className="radios-main-card">
          <div className="radios-display-grid">
            <RadioDisplay label="Active" helper={radio.helper} value={radioState.activeFrequencyMHz} />
            <RadioDisplay
              label="Standby"
              helper="Preset"
              value={radioState.standbyFrequencyMHz}
              valueClassName={radio.displayClassName ?? "radios-value-secondary"}
              bordered
            />
          </div>

          <div className="radios-transfer-row">
            <button
              type="button"
              className="radios-transfer-button"
              onClick={() => {
                props.sendCommand({
                  kind: "radio.panel.swap",
                  radio: selectedRadio,
                });
              }}
            >
              STBY → ACT
            </button>
          </div>

          <div className="radios-selector-row" aria-label="Radio selector state">
            <RadioSelector
              label="VHF 1"
              active={selectedRadio === "vhf1"}
              onClick={() => {
                setSelectedRadio("vhf1");
              }}
            />
            <RadioSelector
              label="VHF 2"
              active={selectedRadio === "vhf2"}
              onClick={() => {
                setSelectedRadio("vhf2");
              }}
            />
            <RadioSelector
              label="NAV"
              icon="↗"
              active={selectedRadio === "nav"}
              onClick={() => {
                setSelectedRadio("nav");
              }}
            />
          </div>

          <div className="radios-summary-row">
            <div className="radios-summary-card">
              <span className="radios-summary-label">Selected Mode</span>
              <span className="radios-summary-value">
                <span className="status-dot status-dot-connected radios-summary-dot" />
                {radio.selectedMode}
              </span>
            </div>
            <button
              type="button"
              className="shell-button radios-reset-button"
              onClick={() => {
                setDraftValues((current) => ({
                  ...current,
                  [selectedRadio]: radioState.standbyFrequencyMHz,
                }));
              }}
            >
              Reset
            </button>
          </div>
        </section>

        <div className="radios-side-column">
          <section className="radios-card">
            <h2 className="radios-card-title">Numeric Entry</h2>
            <div className="radios-entry-display">
              <span className="radios-entry-label">Draft Frequency</span>
              <span className={`radios-entry-value ${radio.displayClassName ?? ""}`}>{draftValue}</span>
            </div>
            <div className="radios-keypad" aria-label="Numeric keypad preview">
              {keypadKeys.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`radios-key ${key === "CLR" ? "radios-key-clear" : ""}`}
                  onClick={() => {
                    if (key === "CLR") {
                      setDraftValues((current) => ({ ...current, [selectedRadio]: "" }));
                      return;
                    }

                    setDraftValues((current) => ({
                      ...current,
                      [selectedRadio]: appendKey(current[selectedRadio], key),
                    }));
                  }}
                >
                  {key}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="radios-enter-button"
              onClick={() => {
                if (!draftValue) {
                  return;
                }

                props.sendCommand({
                  kind: "radio.panel.setStandby",
                  radio: selectedRadio,
                  frequencyMHz: draftValue,
                });
              }}
            >
              Enter Frequency
            </button>
          </section>

          <section className="radios-card radios-guard-card">
            <div className="radios-guard-row">
              <span className="radios-card-title">Guard Freq</span>
              <span className="radios-guard-value">{radioState.guardFrequencyMHz}</span>
            </div>
            <button type="button" className="radios-emergency-button" disabled>
              Emergency Transmit
            </button>
          </section>
        </div>
      </div>
    </section>
  );
}

function RadioDisplay(props: {
  label: string;
  helper: string;
  value: string;
  valueClassName?: string;
  bordered?: boolean;
}) {
  return (
    <div className="radios-display-block">
      <div className="radios-display-header">
        <span className="radios-display-label">{props.label}</span>
        <span className="radios-display-helper">{props.helper}</span>
      </div>
      <div className={`radios-display ${props.bordered ? "radios-display-bordered" : ""}`}>
        <span className={`radios-display-value ${props.valueClassName ?? ""}`}>{props.value}</span>
      </div>
    </div>
  );
}

function RadioSelector(props: {
  label: string;
  active?: boolean;
  icon?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`radio-selector ${props.active ? "radio-selector-active" : ""}`}
      onClick={props.onClick}
      aria-pressed={props.active ?? false}
    >
      {props.icon ? <span className="radio-selector-icon">{props.icon}</span> : null}
      <span>{props.label}</span>
    </button>
  );
}

function appendKey(current: string, key: string): string {
  if (key === ".") {
    if (current.includes(".")) {
      return current;
    }

    return current ? `${current}.` : "0.";
  }

  if (current.length >= 7) {
    return current;
  }

  return `${current}${key}`;
}
