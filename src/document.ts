import { Op, StampedOp } from './types';
import { applyOp, transformOpAgainstHistory } from './ot';

export interface PresenceState {
  cursor: number;
  selection?: [number, number];
}

export class Document {
  public readonly id: string;
  private content: string;
  private version: number;
  private history: StampedOp[];
  private clients: Map<string, PresenceState | null>;

  constructor(id: string, initialContent: string = '') {
    this.id = id;
    this.content = initialContent;
    this.version = 0;
    this.history = [];
    this.clients = new Map();
  }

  getContent(): string {
    return this.content;
  }

  getVersion(): number {
    return this.version;
  }

  getHistory(): StampedOp[] {
    return this.history.slice();
  }

  getClientIds(): string[] {
    return Array.from(this.clients.keys());
  }

  getPresence(): Map<string, PresenceState | null> {
    return new Map(this.clients);
  }

  addClient(clientId: string): void {
    if (!this.clients.has(clientId)) {
      this.clients.set(clientId, null);
    }
  }

  removeClient(clientId: string): void {
    this.clients.delete(clientId);
  }

  updatePresence(clientId: string, presence: PresenceState): void {
    if (this.clients.has(clientId)) {
      this.clients.set(clientId, presence);
    }
  }

  applyClientOp(
    clientId: string,
    op: Op,
    baseVersion: number
  ): StampedOp {
    if (baseVersion < 0 || baseVersion > this.version) {
      throw new Error(
        `Invalid base version ${baseVersion}, current version is ${this.version}`
      );
    }

    let transformed = op;
    if (baseVersion < this.version) {
      transformed = transformOpAgainstHistory(
        op,
        this.history,
        baseVersion,
        this.version,
        clientId
      );
    }

    this.content = applyOp(this.content, transformed);

    const stamped: StampedOp = {
      op: transformed,
      clientId,
      version: this.version,
      timestamp: Date.now(),
    };

    this.history.push(stamped);
    this.version += 1;

    return stamped;
  }

  getSnapshot() {
    return {
      id: this.id,
      content: this.content,
      version: this.version,
    };
  }
}

export class DocumentManager {
  private documents: Map<string, Document> = new Map();

  getOrCreate(docId: string, initialContent: string = ''): Document {
    let doc = this.documents.get(docId);
    if (!doc) {
      doc = new Document(docId, initialContent);
      this.documents.set(docId, doc);
    }
    return doc;
  }

  get(docId: string): Document | undefined {
    return this.documents.get(docId);
  }

  remove(docId: string): boolean {
    return this.documents.delete(docId);
  }
}
