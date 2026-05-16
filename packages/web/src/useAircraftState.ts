import { useEffect } from "react";
import { useAircraftStore } from "./store";

export function useAircraftState() {
  const connectionStatus = useAircraftStore((state) => state.connectionStatus);
  const aircraftState = useAircraftStore((state) => state.state);
  const lastMessage = useAircraftStore((state) => state.lastMessage);
  const sendCommand = useAircraftStore((state) => state.sendCommand);
  const setAircraftSelection = useAircraftStore((state) => state.setAircraftSelection);
  const connect = useAircraftStore((state) => state.connect);
  const disconnect = useAircraftStore((state) => state.disconnect);

  useEffect(() => {
    connect();

    return () => {
      disconnect();
    };
  }, [connect, disconnect]);

  return {
    connectionStatus,
    aircraftState,
    lastMessage,
    sendCommand,
    setAircraftSelection,
  };
}
