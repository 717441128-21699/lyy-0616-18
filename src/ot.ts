import { Op, OpType, StampedOp } from './types';

export function applyOp(content: string, op: Op): string {
  switch (op.type) {
    case OpType.Insert:
      if (op.position < 0 || op.position > content.length) {
        throw new Error(`Invalid insert position: ${op.position}`);
      }
      return content.slice(0, op.position) + (op.chars || '') + content.slice(op.position);

    case OpType.Delete: {
      const len = op.length || 0;
      if (op.position < 0 || op.position + len > content.length) {
        throw new Error(`Invalid delete range: ${op.position}+${len} on content length ${content.length}`);
      }
      return content.slice(0, op.position) + content.slice(op.position + len);
    }

    case OpType.Retain:
      return content;

    default:
      throw new Error(`Unknown op type: ${(op as Op).type}`);
  }
}

export function applyOps(content: string, ops: Op[]): string {
  for (const op of ops) {
    content = applyOp(content, op);
  }
  return content;
}

export function invertOp(op: Op, content: string): Op {
  switch (op.type) {
    case OpType.Insert:
      return {
        type: OpType.Delete,
        position: op.position,
        length: (op.chars || '').length,
      };
    case OpType.Delete: {
      const len = op.length || 0;
      return {
        type: OpType.Insert,
        position: op.position,
        chars: content.slice(op.position, op.position + len),
      };
    }
    case OpType.Retain:
      return { type: OpType.Retain, position: 0 };
  }
}

function isNoop(op: Op): boolean {
  if (op.type === OpType.Retain) return true;
  if (op.type === OpType.Insert) return (op.chars || '').length === 0;
  if (op.type === OpType.Delete) return (op.length || 0) === 0;
  return false;
}

function sortForApply(ops: Op[]): Op[] {
  const inserts: Op[] = [];
  const deletes: Op[] = [];
  const retains: Op[] = [];
  for (const op of ops) {
    if (op.type === OpType.Delete) deletes.push(op);
    else if (op.type === OpType.Insert) inserts.push(op);
    else retains.push(op);
  }
  deletes.sort((a, b) => b.position - a.position);
  inserts.sort((a, b) => b.position - a.position);
  return [...deletes, ...inserts, ...retains];
}

function compact(ops: Op[]): Op[] {
  return sortForApply(ops.filter((op) => !isNoop(op)));
}

function transformInsertAgainstInsert(
  a: Op,
  b: Op,
  bHasPriority: boolean
): Op {
  const bLen = (b.chars || '').length;
  if (a.position < b.position) {
    return a;
  }
  if (a.position > b.position) {
    return { ...a, position: a.position + bLen };
  }
  return bHasPriority
    ? { ...a, position: a.position + bLen }
    : a;
}

function transformInsertAgainstDelete(a: Op, b: Op): Op {
  const delEnd = b.position + (b.length || 0);
  if (a.position <= b.position) {
    return a;
  }
  if (a.position >= delEnd) {
    return { ...a, position: a.position - (b.length || 0) };
  }
  return { ...a, position: b.position };
}

function transformDeleteAgainstInsert(a: Op, b: Op): Op[] {
  const aLen = a.length || 0;
  const insertedLen = (b.chars || '').length;
  const aEnd = a.position + aLen;

  if (b.position >= aEnd) {
    return [a];
  }
  if (b.position <= a.position) {
    return [{ ...a, position: a.position + insertedLen }];
  }

  const leftLen = b.position - a.position;
  const rightLen = aEnd - b.position;

  const result: Op[] = [];
  if (leftLen > 0) {
    result.push({ type: OpType.Delete, position: a.position, length: leftLen });
  }
  if (rightLen > 0) {
    result.push({
      type: OpType.Delete,
      position: a.position + leftLen + insertedLen,
      length: rightLen,
    });
  }
  return result;
}

function transformDeleteAgainstDelete(a: Op, b: Op): Op | null {
  const aStart = a.position;
  const aEnd = a.position + (a.length || 0);
  const bStart = b.position;
  const bEnd = b.position + (b.length || 0);

  if (aEnd <= bStart) {
    return a;
  }
  if (aStart >= bEnd) {
    return { ...a, position: aStart - (b.length || 0) };
  }

  const overlapStart = Math.max(aStart, bStart);
  const overlapEnd = Math.min(aEnd, bEnd);
  const overlap = overlapEnd - overlapStart;

  const newLen = (a.length || 0) - overlap;
  if (newLen <= 0) {
    return null;
  }

  if (aStart < bStart) {
    return { ...a, length: newLen };
  }
  return { ...a, position: bStart, length: newLen };
}

export function transform(a: Op, b: Op, bHasPriority: boolean = true): Op[] {
  if (a.type === OpType.Retain || b.type === OpType.Retain) {
    return [a];
  }

  if (a.type === OpType.Insert && b.type === OpType.Insert) {
    return compact([transformInsertAgainstInsert(a, b, bHasPriority)]);
  }

  if (a.type === OpType.Insert && b.type === OpType.Delete) {
    return compact([transformInsertAgainstDelete(a, b)]);
  }

  if (a.type === OpType.Delete && b.type === OpType.Insert) {
    return compact(transformDeleteAgainstInsert(a, b));
  }

  if (a.type === OpType.Delete && b.type === OpType.Delete) {
    const result = transformDeleteAgainstDelete(a, b);
    return result ? compact([result]) : [];
  }

  return [a];
}

export function transformOps(ops: Op[], b: Op, bHasPriority: boolean): Op[] {
  const out: Op[] = [];
  for (const op of ops) {
    out.push(...transform(op, b, bHasPriority));
  }
  return compact(out);
}

export function transformOpAgainstHistory(
  op: Op,
  history: StampedOp[],
  fromVersion: number,
  toVersion: number,
  clientId: string
): Op[] {
  let results: Op[] = [op];
  for (let v = fromVersion; v < toVersion; v++) {
    const concurrent = history[v];
    if (!concurrent) continue;
    const bHasPriority = concurrent.clientId < clientId;
    results = transformOps(results, concurrent.op, bHasPriority);
  }
  return compact(results);
}

export function validateOpStrict(op: unknown): { ok: boolean; reason?: string } {
  if (!op || typeof op !== 'object') {
    return { ok: false, reason: 'op must be an object' };
  }
  const o = op as Record<string, unknown>;
  if (typeof o.type !== 'string') {
    return { ok: false, reason: 'op.type must be a string' };
  }
  if (typeof o.position !== 'number') {
    return { ok: false, reason: 'op.position must be a number' };
  }
  if (!Number.isInteger(o.position)) {
    return { ok: false, reason: `op.position must be an integer (got ${o.position})` };
  }
  if (o.position < 0) {
    return { ok: false, reason: `op.position must be >= 0 (got ${o.position})` };
  }
  if (o.type === OpType.Insert) {
    if (typeof o.chars !== 'string') {
      return { ok: false, reason: 'insert op.chars must be a string' };
    }
  }
  if (o.type === OpType.Delete) {
    if (typeof o.length !== 'number') {
      return { ok: false, reason: 'delete op.length must be a number' };
    }
    if (!Number.isInteger(o.length)) {
      return { ok: false, reason: `op.length must be an integer (got ${o.length})` };
    }
    if (o.length < 0) {
      return { ok: false, reason: `op.length must be >= 0 (got ${o.length})` };
    }
  }
  return { ok: true };
}
