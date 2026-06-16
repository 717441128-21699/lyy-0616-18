import { WebSocket } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import { ClientMessage, ServerMessage } from './types';

export interface ClientSession {
  id: string;
  socket: WebSocket;
  docId: string | null;
  lastSeen: number;
}

export class ConnectionManager {
  private sessions: Map<string, ClientSession> = new Map();
  private docToClients: Map<string, Set<string>> = new Map();

  createSession(socket: WebSocket): ClientSession {
    const id = uuidv4();
    const session: ClientSession = {
      id,
      socket,
      docId: null,
      lastSeen: Date.now(),
    };
    this.sessions.set(id, session);
    return session;
  }

  getSession(clientId: string): ClientSession | undefined {
    return this.sessions.get(clientId);
  }

  removeSession(clientId: string): void {
    const session = this.sessions.get(clientId);
    if (session && session.docId) {
      this.unsubscribeFromDoc(clientId, session.docId);
    }
    this.sessions.delete(clientId);
  }

  subscribeToDoc(clientId: string, docId: string): void {
    const session = this.sessions.get(clientId);
    if (!session) return;

    if (session.docId && session.docId !== docId) {
      this.unsubscribeFromDoc(clientId, session.docId);
    }

    session.docId = docId;
    session.lastSeen = Date.now();

    if (!this.docToClients.has(docId)) {
      this.docToClients.set(docId, new Set());
    }
    this.docToClients.get(docId)!.add(clientId);
  }

  unsubscribeFromDoc(clientId: string, docId: string): void {
    const set = this.docToClients.get(docId);
    if (set) {
      set.delete(clientId);
      if (set.size === 0) {
        this.docToClients.delete(docId);
      }
    }
    const session = this.sessions.get(clientId);
    if (session && session.docId === docId) {
      session.docId = null;
    }
  }

  getClientsForDoc(docId: string): string[] {
    const set = this.docToClients.get(docId);
    return set ? Array.from(set) : [];
  }

  send(clientId: string, message: ServerMessage): boolean {
    const session = this.sessions.get(clientId);
    if (!session || session.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      session.socket.send(JSON.stringify(message));
      session.lastSeen = Date.now();
      return true;
    } catch {
      return false;
    }
  }

  broadcastToDoc(
    docId: string,
    message: ServerMessage,
    excludeClientId?: string
  ): string[] {
    const clientIds = this.getClientsForDoc(docId);
    const sent: string[] = [];
    for (const cid of clientIds) {
      if (excludeClientId && cid === excludeClientId) continue;
      if (this.send(cid, message)) {
        sent.push(cid);
      }
    }
    return sent;
  }

  broadcastPresence(docId: string, presencePayload: ServerMessage): void {
    this.broadcastToDoc(docId, presencePayload);
  }

  touch(clientId: string): void {
    const session = this.sessions.get(clientId);
    if (session) {
      session.lastSeen = Date.now();
    }
  }

  getSessionCount(): number {
    return this.sessions.size;
  }

  getDocCount(): number {
    return this.docToClients.size;
  }

  parseMessage(raw: string): ClientMessage | null {
    try {
      return JSON.parse(raw) as ClientMessage;
    } catch {
      return null;
    }
  }
}
