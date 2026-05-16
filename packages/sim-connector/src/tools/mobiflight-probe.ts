import {
  ClientDataPeriod,
  ClientDataRequestFlag,
  Protocol,
  RawBuffer,
  open,
  type RecvException,
  type RecvSimObjectData,
} from "node-simconnect/dist/index.js";

const SIMCONNECT_HOST = process.env.SIMCONNECT_HOST ?? "127.0.0.1";
const SIMCONNECT_PORT = Number(process.env.SIMCONNECT_PORT ?? 500);
const PROBE_TIMEOUT_MS = Number(process.env.MOBIFLIGHT_PROBE_TIMEOUT_MS ?? 3000);

const COMMAND_CHANNEL_ID = 10000;
const RESPONSE_CHANNEL_ID = 10001;
const COMMAND_DEFINITION_ID = 12000;
const RESPONSE_DEFINITION_ID = 12001;
const RESPONSE_REQUEST_ID = 12001;

async function main(): Promise<void> {
  const { handle } = await open("Sim Companion MobiFlight Probe", Protocol.KittyHawk, {
    host: SIMCONNECT_HOST,
    port: SIMCONNECT_PORT,
  });

  console.log("[probe] connected to SimConnect");

  handle.on("exception", (exception: RecvException) => {
    console.log(`[probe] exception=${exception.exceptionName} sendId=${exception.sendId ?? "n/a"}`);
  });

  handle.on("clientData", (recv: RecvSimObjectData) => {
    if (recv.requestID !== RESPONSE_REQUEST_ID) {
      return;
    }

    const text = recv.data.readString256().replace(/\0.*$/, "");
    console.log(`[probe] response=${text}`);
  });

  console.log("[probe] mapping channels");
  handle.mapClientDataNameToID("MobiFlight.Command", COMMAND_CHANNEL_ID);
  handle.mapClientDataNameToID("MobiFlight.Response", RESPONSE_CHANNEL_ID);
  handle.addToClientDataDefinition(RESPONSE_DEFINITION_ID, 0, 256);
  handle.requestClientData(
    RESPONSE_CHANNEL_ID,
    RESPONSE_REQUEST_ID,
    RESPONSE_DEFINITION_ID,
    ClientDataPeriod.ON_SET,
    ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_CHANGED,
  );

  await sendCommand(handle, "MF.Version.Get");
  await sendCommand(handle, "MF.Ping");

  console.log(`[probe] waiting ${PROBE_TIMEOUT_MS}ms for responses...`);
  await delay(PROBE_TIMEOUT_MS);
  console.log("[probe] done");
  (handle as unknown as { close?: () => void }).close?.();
}

async function sendCommand(
  handle: Awaited<ReturnType<typeof open>>["handle"],
  command: string,
): Promise<void> {
  const buffer = new RawBuffer(256);
  buffer.writeString256(command);
  handle.setClientData(COMMAND_CHANNEL_ID, COMMAND_DEFINITION_ID, 0, 1, 256, buffer.getBuffer());
  console.log(`[probe] command=${command}`);
  await delay(150);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

void main().catch((error: unknown) => {
  console.error("[probe] failed");
  console.error(error);
  process.exitCode = 1;
});
