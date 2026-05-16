import { startGateway } from "./server";

startGateway().catch((error: unknown) => {
  console.error("Gateway failed to start.");
  console.error(error);
  process.exitCode = 1;
});

