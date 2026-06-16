import { Op, StampedOp } from './types';
import { applyOp, applyOps, transformOpAgainstHistory } from './ot';

export interface PresenceState {
  cursor: number;
  selection?: [number, number];
}

export interface ApplyResult {
  appliedOps: StampedOp[];
  baseVersion: number;
  finalVersion: number;
  finalContent: string;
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
  ): ApplyResult {
    if (baseVersion < 0 || baseVersion > this.version) {
      throw new Error(
        `Invalid base version ${baseVersion}, current version is ${this.version}`
      );
    }

    let transformedOps: Op[];
    if (baseVersion === this.version) {
      transformedOps = [op];
    } else {
      transformedOps = transformOpAgainstHistory(
        op,
        this.history,
        baseVersion,
        this.version,
        clientId
      );
    }

    const baseVer = this.version;
    const appliedOps: StampedOp[] = [];
    const now = Date.now();

    if (transformedOps.length === 0) {
      this.history.push({
        op: { type: 'retain' as any, position: 0 },
        clientId,
        version: this.version,
        timestamp: now,
      });
      this.version += 1;
      return {
        appliedOps: [],
        baseVersion: baseVer,
        finalVersion: this.version,
        finalContent: this.content,
      };
    }

    for (const tOp of transformedOps) {
      this.content = applyOp(this.content, tOp);
      const stamped: StampedOp = {
        op: tOp,
        clientId,
        version: this.version,
        timestamp: now,
      };
      this.history.push(stamped);
      appliedOps.push(stamped);
      this.version += 1;
    }

    return {
      appliedOps,
      baseVersion: baseVer,
      finalVersion: this.version,
      finalContent: this.content,
    };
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
