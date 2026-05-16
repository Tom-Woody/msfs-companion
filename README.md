# Sim Companion Scaffold

Monorepo scaffold for a real-time Microsoft Flight Simulator control system.

## Running

- `pnpm dev` starts the gateway, sim connector, and web UI together.
- The web app is intended to be opened from a browser on the same LAN, including Safari on iPhone or iPad.
- The browser talks to the gateway over WebSocket, so the page should be opened from the PC's LAN address instead of `localhost` when using another device.

## Backend Selection

- `SIM_CONNECTOR_BACKEND=simconnect` uses the direct SimConnect backend.
- `SIM_CONNECTOR_BACKEND=placeholder` uses the no-sim development adapter.
- `SIM_CONNECTOR_AIRCRAFT=fbw` selects the FBW-oriented backend automatically for A32NX-style control mapping.

## Packages

- `packages/shared`: protocol and aircraft state types
- `packages/sim-connector`: SimConnect bridge and A320 adapter
- `packages/gateway`: WebSocket server
- `packages/web`: React + Vite frontend
