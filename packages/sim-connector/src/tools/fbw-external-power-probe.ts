import { getMobiFlightBridgeStatus, readMobiFlightVariables } from "../bridge/mobiflight-access";

const PROBE_NAMES = [
  "A32NX_OVHD_ELEC_EXT_PWR_PB_IS_ON",
  "A32NX_EXT_PWR_AVAIL:1",
  "A32NX_ELEC_EXT_AVAIL",
  "A32NX_ELEC_CONTACTOR_3XG_IS_CLOSED",
  "A32NX_ELEC_EXT_ON",
  "A32NX_ELEC_EXT_PWR_POTENTIAL",
  "A32NX_ELEC_EXT_PWR_POTENTIAL_NORMAL",
  "A32NX_ELEC_EXT_PWR_FREQUENCY",
  "A32NX_ELEC_EXT_PWR_FREQUENCY_NORMAL",
] as const;

async function main(): Promise<void> {
  console.log("[fbw-ext-probe] connecting MobiFlight bridge");
  const statusBefore = getMobiFlightBridgeStatus();
  console.log(`[fbw-ext-probe] bridge state=${statusBefore.state} mode=${statusBefore.mode}`);

  const values = await readMobiFlightVariables([...PROBE_NAMES]);

  for (const name of PROBE_NAMES) {
    console.log(`[fbw-ext-probe] ${name}=${formatValue(values[name])}`);
  }

  console.log(`[fbw-ext-probe] keys=${Object.keys(values).join(", ") || "(none)"}`);
}

function formatValue(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
    return String(value);
  }

  if (value === null || value === undefined) {
    return String(value);
  }

  return JSON.stringify(value);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
