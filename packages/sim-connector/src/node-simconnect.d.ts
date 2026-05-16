declare module "node-simconnect/dist/index.js" {
  export enum ClientDataPeriod {
    NEVER = 0,
    ONCE = 1,
    VISUAL_FRAME = 2,
    ON_SET = 3,
    SECOND = 4,
  }

  export enum ClientDataRequestFlag {
    CLIENT_DATA_REQUEST_FLAG_DEFAULT = 0,
    CLIENT_DATA_REQUEST_FLAG_CHANGED = 1,
    CLIENT_DATA_REQUEST_FLAG_TAGGED = 2,
  }

  export enum Protocol {
    KittyHawk = 1,
  }

  export class RawBuffer {
    constructor(b: Buffer | number);
    writeString256(value: string | null): void;
    readString256(): string;
    readFloat32(): number;
    getBuffer(): Buffer;
  }

  export interface RecvSimObjectData {
    requestID: number;
    data: RawBuffer;
  }

  export interface RecvException {
    exception: number;
    sendId: number;
    index: number;
    exceptionName: string;
  }

  export interface ConnectionHandle {
    _clientSocket?: { close(): void };
    on(event: "clientData", listener: (recv: RecvSimObjectData) => void): this;
    on(event: "exception", listener: (exception: RecvException) => void): this;
    on(event: "close", listener: () => void): this;
    mapClientDataNameToID(clientDataName: string, clientDataId: number): number;
    createClientData(clientDataId: number, size: number, readOnly: boolean): number;
    addToClientDataDefinition(
      dataDefinitionId: number,
      offset: number,
      sizeOrType: number,
      epsilon?: number,
      datumId?: number,
    ): number;
    requestClientData(
      clientDataId: number,
      dataRequestId: number,
      clientDataDefineID: number,
      period: ClientDataPeriod,
      flags: ClientDataRequestFlag,
      origin?: number,
      interval?: number,
      limit?: number,
    ): number;
    setClientData(
      clientDataId: number,
      clientDataDefineID: number,
      reserved: number,
      arrayCount: number,
      unitSize: number,
      data: Buffer,
    ): number;
  }

  export interface OpenEvent {
    handle: ConnectionHandle;
  }

  export function open(
    appName: string,
    protocolVersion: Protocol,
    options?: { host: string; port: number },
  ): Promise<OpenEvent>;
}
