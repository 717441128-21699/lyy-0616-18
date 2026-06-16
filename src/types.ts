export enum OpType {
  Insert = 'insert',
  Delete = 'delete',
  Retain = 'retain',
}

export interface Op {
  type: OpType;
  position: number;
  chars?: string;
  length?: number;
}

export interface StampedOp {
  op: Op;
  clientId: string;
  version: number;
  timestamp: number;
}

export type MessageType =
  | 'hello'
  | 'welcome'
  | 'op'
  | 'ops'
  | 'ack'
  | 'error'
  | 'presence';

export interface ClientMessage {
  type: MessageType;
  docId?: string;
  clientId?: string;
  op?: Op;
  version?: number;
  presence?: { cursor: number; selection?: [number, number] };
}

export interface ServerMessage {
  type: MessageType;
  docId?: string;
  clientId?: string;
  content?: string;
  version?: number;
  baseVersion?: number;
  op?: StampedOp;
  ops?: StampedOp[];
  error?: string;
  presence?: Map<string, { cursor: number; selection?: [number, number] }>;
  peers?: string[];
}
