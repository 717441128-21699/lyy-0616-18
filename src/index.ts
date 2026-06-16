import { WebSocketServer, WebSocket } from 'ws';
import { ConnectionManager, ClientSession } from './connection';
import { DocumentManager, Document } from './document';
import { ClientMessage, ServerMessage, Op, OpType } from './types';
import { validateOpStrict } from './ot';

const PORT = Number(process.env.PORT) || 3001;
const HEARTBEAT_INTERVAL = 30000;

function validateOp(op: unknown): { ok: boolean; reason?: string } {
  return validateOpStrict(op);
}

function validateDocId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0;
}

class CollaborativeEditorServer {
  private wss: WebSocketServer;
  private connections: ConnectionManager;
  private documents: DocumentManager;
  private heartbeatTimer: NodeJS.Timeout;

  constructor(port: number) {
    this.connections = new ConnectionManager();
    this.documents = new DocumentManager();

    this.wss = new WebSocketServer({ port });
    this.wss.on('connection', (socket) => this.handleConnection(socket));

    this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_INTERVAL);

    console.log(`[CollabEditor] WebSocket server listening on ws://localhost:${port}`);
  }

  private heartbeat(): void {
    const now = Date.now();
    for (const [clientId, session] of (this.connections as any).sessions as Map<string, ClientSession>) {
      if (session.socket.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (now - session.lastSeen > HEARTBEAT_INTERVAL * 2) {
        console.log(`[CollabEditor] Client ${clientId} timed out`);
        this.cleanupClient(clientId);
      } else {
        try {
          session.socket.ping();
        } catch {
          this.cleanupClient(clientId);
        }
      }
    }
  }

  private handleConnection(socket: WebSocket): void {
    const session = this.connections.createSession(socket);
    console.log(`[CollabEditor] Client connected: ${session.id}`);

    this.connections.send(session.id, {
      type: 'hello',
      clientId: session.id,
    });

    socket.on('message', (data) => {
      const raw = data.toString();
      this.connections.touch(session.id);
      const msg = this.connections.parseMessage(raw);
      if (!msg) {
        this.connections.send(session.id, {
          type: 'error',
          error: 'Invalid JSON',
        });
        return;
      }
      this.handleMessage(session.id, msg);
    });

    socket.on('close', () => {
      console.log(`[CollabEditor] Client disconnected: ${session.id}`);
      this.cleanupClient(session.id);
    });

    socket.on('error', (err) => {
      console.error(`[CollabEditor] Socket error for ${session.id}:`, err.message);
      this.cleanupClient(session.id);
    });
  }

  private cleanupClient(clientId: string): void {
    const session = this.connections.getSession(clientId);
    if (session && session.docId) {
      const doc = this.documents.get(session.docId);
      if (doc) {
        doc.removeClient(clientId);
        this.broadcastPresence(session.docId);
        if (doc.getClientIds().length === 0) {
          console.log(`[CollabEditor] Doc ${session.docId} has no more peers`);
        }
      }
    }
    this.connections.removeSession(clientId);
  }

  private handleMessage(clientId: string, msg: ClientMessage): void {
    try {
      switch (msg.type) {
        case 'hello':
          this.handleHello(clientId, msg);
          break;
        case 'op':
          this.handleOp(clientId, msg);
          break;
        case 'presence':
          this.handlePresence(clientId, msg);
          break;
        default:
          this.connections.send(clientId, {
            type: 'error',
            error: `Unknown message type: ${msg.type}`,
          });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.connections.send(clientId, { type: 'error', error: message });
    }
  }

  private handleHello(clientId: string, msg: ClientMessage): void {
    if (!validateDocId(msg.docId)) {
      this.connections.send(clientId, {
        type: 'error',
        error: 'Missing or invalid docId',
      });
      return;
    }

    const doc = this.documents.getOrCreate(msg.docId);
    doc.addClient(clientId);
    this.connections.subscribeToDoc(clientId, doc.id);

    const snapshot = doc.getSnapshot();
    this.connections.send(clientId, {
      type: 'welcome',
      docId: doc.id,
      content: snapshot.content,
      version: snapshot.version,
      peers: doc.getClientIds().filter((id) => id !== clientId),
    });

    this.broadcastPresence(doc.id);
    console.log(
      `[CollabEditor] Client ${clientId} joined doc ${doc.id} ` +
        `(version=${snapshot.version}, peers=${doc.getClientIds().length})`
    );
  }

  private handleOp(clientId: string, msg: ClientMessage): void {
    const session = this.connections.getSession(clientId);
    if (!session || !session.docId) {
      this.connections.send(clientId, {
        type: 'error',
        error: 'Not subscribed to a document. Send hello first.',
      });
      return;
    }

    const check = validateOp(msg.op);
    if (!check.ok) {
      this.connections.send(clientId, {
        type: 'error',
        error: `Invalid operation: ${check.reason}`,
      });
      return;
    }

    const baseVersion = typeof msg.version === 'number' ? msg.version : -1;
    if (baseVersion < 0) {
      this.connections.send(clientId, {
        type: 'error',
        error: 'Missing version for operation',
      });
      return;
    }

    const doc = this.documents.get(session.docId)!;
    try {
      const result = doc.applyClientOp(clientId, msg.op!, baseVersion);

      this.connections.send(clientId, {
        type: 'ack',
        docId: doc.id,
        baseVersion: result.baseVersion,
        version: result.finalVersion,
        ops: result.appliedOps,
        content: result.finalContent,
      });

      if (result.appliedOps.length > 0) {
        const broadcastMsg: ServerMessage =
          result.appliedOps.length === 1
            ? {
                type: 'op',
                docId: doc.id,
                op: result.appliedOps[0],
                version: result.finalVersion,
              }
            : {
                type: 'ops',
                docId: doc.id,
                ops: result.appliedOps,
                version: result.finalVersion,
              };

        this.connections.broadcastToDoc(doc.id, broadcastMsg, clientId);
      }

      const opSummary = result.appliedOps
        .map((s) => `${s.op.type}@${s.op.position}${s.op.chars ? `("${s.op.chars}")` : (s.op.length ? `[${s.op.length}]` : '')}`)
        .join(', ');
      console.log(
        `[CollabEditor] Applied ${opSummary || 'no-op'} by ${clientId} on ${doc.id}, ` +
          `v${result.baseVersion} -> v${result.finalVersion}, content="${result.finalContent}"`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.connections.send(clientId, { type: 'error', error: message });
    }
  }

  private handlePresence(clientId: string, msg: ClientMessage): void {
    const session = this.connections.getSession(clientId);
    if (!session || !session.docId) {
      return;
    }

    if (!msg.presence || typeof msg.presence.cursor !== 'number') {
      return;
    }

    const doc = this.documents.get(session.docId);
    if (!doc) return;

    doc.updatePresence(clientId, msg.presence);
    this.broadcastPresence(doc.id);
  }

  private broadcastPresence(docId: string): void {
    const doc = this.documents.get(docId);
    if (!doc) return;

    const plainPresence: Record<string, { cursor: number; selection?: [number, number] }> = {};
    for (const [cid, p] of doc.getPresence()) {
      if (p) plainPresence[cid] = p;
    }

    const payload = {
      presence: plainPresence,
    };

    this.connections.broadcastToDoc(docId, {
      type: 'presence',
      docId,
      ...payload,
    } as any);
  }

  close(): void {
    clearInterval(this.heartbeatTimer);
    this.wss.close();
  }
}

const server = new CollaborativeEditorServer(PORT);

process.on('SIGINT', () => {
  console.log('[CollabEditor] Shutting down...');
  server.close();
  process.exit(0);
});

export { CollaborativeEditorServer };
