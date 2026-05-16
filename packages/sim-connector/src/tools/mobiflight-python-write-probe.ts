import { getMobiFlightPythonClient } from "../bridge/mobiflight-python-client";

const DEFAULT_LVAR = "A32NX_OVHD_ELEC_BAT_1_PB_IS_AUTO";
const DEFAULT_VALUE = 1;
const READBACK_DELAY_MS = Number(process.env.MOBIFLIGHT_PROBE_READBACK_DELAY_MS ?? 250);

async function main(): Promise<void> {
  const name = process.argv[2] ?? DEFAULT_LVAR;
  const value = Number(process.argv[3] ?? DEFAULT_VALUE);

  if (!Number.isFinite(value)) {
    throw new Error(`Probe value must be numeric. Received: ${process.argv[3]}`);
  }

  const client = getMobiFlightPythonClient();
  console.log(`[probe] connecting python bridge`);
  await client.connect();
  console.log(`[probe] bridge state=${client.getHealth().state}`);

  const before = await client.getOne(name);
  console.log(`[probe] before ${name}=${formatValue(before)}`);

  const expr = `${value} (>L:${name})`;
  console.log(`[probe] write ${expr}`);
  await client.setExpr(expr);

  await delay(READBACK_DELAY_MS);
  const after = await client.getOne(name);
  console.log(`[probe] after ${name}=${formatValue(after)}`);
  console.log(`[probe] expected=${value} changed=${!valuesEqual(before, after)} matched=${valuesEqual(after, value)}`);
}

function valuesEqual(actual: unknown, expected: unknown): boolean {
  if (typeof actual === "boolean" && typeof expected === "number") {
    return (actual ? 1 : 0) === expected;
  }

  if (typeof actual === "number" && typeof expected === "number") {
    return Math.abs(actual - expected) < 0.0001;
  }

  return actual === expected;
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
