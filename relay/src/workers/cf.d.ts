/**
 * Minimal ambient declarations for the Cloudflare Workers runtime APIs the relay uses.
 *
 * `@cloudflare/workers-types` is deliberately NOT a dependency: it redeclares the DOM globals
 * (`WebSocket`, `Request`, `Response`, ...) and conflicts with the `DOM` lib + `bun` types the
 * repo-wide `tsc` run uses. Only the surface actually called by `RoomDO` / `worker.ts` is listed.
 * Reference: https://developers.cloudflare.com/durable-objects/api/
 */

/** A server-side WebSocket from a `WebSocketPair`, with the hibernation attachment methods. */
export interface CfWebSocket extends WebSocket {
  /** Legacy (non-hibernating) accept; used only to deliver an immediate close code. */
  accept(): void;
  /** Stores a structured-cloneable value (≤ 2 KiB) that survives hibernation. */
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface DurableObjectStorage {
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface DurableObjectState {
  /** Marks the socket hibernatable: the runtime delivers events to the `webSocket*` methods. */
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): CfWebSocket[];
  readonly storage: DurableObjectStorage;
}

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface ExecutionContext {
  readonly props: unknown;
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

declare global {
  /** Workers-only global: `[client, server]` ends of a WebSocket. */
  class WebSocketPair {
    0: CfWebSocket;
    1: CfWebSocket;
  }

  interface ResponseInit {
    /** Workers-only: the client end of a `WebSocketPair` for a 101 response. */
    webSocket?: WebSocket | null;
  }
}
