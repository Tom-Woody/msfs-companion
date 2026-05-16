declare module "msfs-simconnect-api-wrapper";
declare module "msfs-simconnect-api-wrapper/simvars/index.js" {
  export const SimVars: any;
}
declare module "msfs-simconnect-api-wrapper/simvars/simvar-utils.js" {
  export const Bool: any;
  export const SInt32: any;
  export function define(desc: string, unit: any, type: any): any;
}
