export const FBW_EXT_POWER_BUTTON_LVAR = "A32NX_OVHD_ELEC_EXT_PWR_PB_IS_ON";
export const FBW_EXT_POWER_AVAIL_LVARS = ["A32NX_EXT_PWR_AVAIL:1", "A32NX_ELEC_EXT_AVAIL"] as const;
export const FBW_EXT_POWER_CONTACTOR_LVARS = [
  "A32NX_ELEC_CONTACTOR_3XG_IS_CLOSED",
  "A32NX_ELEC_EXT_ON",
] as const;
export const FBW_EXT_POWER_BUS_LVARS = [
  "A32NX_ELEC_AC_1_BUS_IS_POWERED",
  "A32NX_ELEC_AC_2_BUS_IS_POWERED",
  "A32NX_ELEC_AC_ESS_BUS_IS_POWERED",
  "A32NX_ELEC_DC_1_BUS_IS_POWERED",
  "A32NX_ELEC_DC_2_BUS_IS_POWERED",
  "A32NX_ELEC_DC_ESS_BUS_IS_POWERED",
] as const;

export async function pulseFbwExternalPower(
  writeVariable: (name: string, value: number | string | boolean) => Promise<void>,
  holdMs: number,
): Promise<void> {
  await writeVariable(FBW_EXT_POWER_BUTTON_LVAR, true);
  await delay(holdMs);
  await writeVariable(FBW_EXT_POWER_BUTTON_LVAR, false);
}

export async function setFbwExternalPower(
  writeVariable: (name: string, value: number | string | boolean) => Promise<void>,
  enabled: boolean,
): Promise<void> {
  await writeVariable(FBW_EXT_POWER_BUTTON_LVAR, enabled);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
