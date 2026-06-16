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
        throw new Error(`Invalid delete range: ${op.position}+${len}`);
      }
      return content.slice(0, op.position) + content.slice(op.position + len);
    }

    case OpType.Retain:
      return content;

    default:
      throw new Error(`Unknown op type: ${(op as Op).type}`);
  }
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

function transformInsertAgainstInsert(
  a: Op,
  b: Op,
  priorityLeft: boolean
): Op {
  if (a.position < b.position) {
    return a;
  }
  if (a.position > b.position) {
    return { ...a, position: a.position + (b.chars || '').length };
  }
  return priorityLeft
    ? a
    : { ...a, position: a.position + (b.chars || '').length };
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

function transformDeleteAgainstInsert(a: Op, b: Op): Op {
  const insertedLen = (b.chars || '').length;
  if (b.position >= a.position + (a.length || 0)) {
    return a;
  }
  if (b.position <= a.position) {
    return { ...a, position: a.position + insertedLen };
  }
  return { ...a, length: (a.length || 0) + insertedLen };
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

export function transform(a: Op, b: Op, priorityLeft: boolean = true): Op {
  if (a.type === OpType.Retain || b.type === OpType.Retain) {
    return a;
  }

  if (a.type === OpType.Insert && b.type === OpType.Insert) {
    return transformInsertAgainstInsert(a, b, priorityLeft);
  }

  if (a.type === OpType.Insert && b.type === OpType.Delete) {
    return transformInsertAgainstDelete(a, b);
  }

  if (a.type === OpType.Delete && b.type === OpType.Insert) {
    return transformDeleteAgainstInsert(a, b);
  }

  if (a.type === OpType.Delete && b.type === OpType.Delete) {
    const result = transformDeleteAgainstDelete(a, b);
    return result || { type: OpType.Retain, position: 0 };
  }

  return a;
}

export function transformOpAgainstHistory(
  op: Op,
  history: StampedOp[],
  fromVersion: number,
  toVersion: number,
  clientId: string
): Op {
  let result = op;
  for (let v = fromVersion; v < toVersion; v++) {
    const concurrent = history[v];
    if (!concurrent) continue;
    const priorityLeft = concurrent.clientId < clientId;
    result = transform(result, concurrent.op, priorityLeft);
  }
  return result;
}
