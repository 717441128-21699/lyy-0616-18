import test from 'node:test';
import assert from 'node:assert/strict';
import { Op, OpType } from './types';
import {
  applyOp,
  applyOps,
  transform,
  transformOpAgainstHistory,
  validateOpStrict,
} from './ot';
import { Document } from './document';

const INS = (position: number, chars: string): Op => ({
  type: OpType.Insert,
  position,
  chars,
});

const DEL = (position: number, length: number): Op => ({
  type: OpType.Delete,
  position,
  length,
});

function simulateDualClients(
  initial: string,
  aClient: string,
  aOp: Op,
  bClient: string,
  bOp: Op
): { aResult: string; bResult: string; serverResult: string } {
  const aFirst = new Document('test', initial);
  aFirst.applyClientOp(aClient, aOp, 0);
  const aFirstResult = aFirst.applyClientOp(bClient, bOp, 0);

  const bFirst = new Document('test2', initial);
  bFirst.applyClientOp(bClient, bOp, 0);
  const bFirstResult = bFirst.applyClientOp(aClient, aOp, 0);

  return {
    aResult: aFirstResult.finalContent,
    bResult: bFirstResult.finalContent,
    serverResult: aFirst.getContent(),
  };
}

test('1. 同位置双插入 -> 基于 clientId 字典序稳定收敛，内容一致', () => {
  const result = simulateDualClients(
    'AB',
    'client-a',
    INS(1, 'x'),
    'client-b',
    INS(1, 'y')
  );

  assert.equal(
    result.aResult,
    result.bResult,
    `A 先到 vs B 先到的结果应一致: A端="${result.aResult}" B端="${result.bResult}"`
  );
  assert.ok(
    result.aResult.includes('x') && result.aResult.includes('y'),
    `两方插入的字符都应保留: got "${result.aResult}"`
  );
  assert.equal(
    result.aResult,
    'AxyB',
    `client-a 字典序 < client-b，所以 x 排在 y 左边，应为 AxyB，实际 "${result.aResult}"`
  );
});

test('2. 插入在删除范围内 -> insert-wins: 字符保留，只删除原范围字符', () => {
  const initial = 'ABCDE';
  const aClient = 'client-del';
  const bClient = 'client-ins';
  const delOp = DEL(1, 3);
  const insOp = INS(2, 'X');

  const { aResult, bResult } = simulateDualClients(initial, aClient, delOp, bClient, insOp);

  assert.equal(
    aResult,
    bResult,
    `两种到达顺序结果应一致: A端="${aResult}" B端="${bResult}"`
  );
  assert.ok(
    aResult.includes('X'),
    `并发插入的 X 应被保留 (insert-wins)，实际内容 "${aResult}"`
  );
  assert.ok(
    !aResult.includes('B') && !aResult.includes('C') && !aResult.includes('D'),
    `原范围 B C D 应被删除，实际内容 "${aResult}"`
  );
  assert.ok(
    aResult.includes('A') && aResult.includes('E'),
    `范围外的 A 和 E 应保留，实际内容 "${aResult}"`
  );
  assert.equal(
    aResult,
    'AXE',
    `预期 A X E（删除 BCD，保留并发插入的 X），实际 "${aResult}"`
  );
});

test('3. 插入在删除起始边界 -> insert-wins 正确', () => {
  const initial = 'ABCDE';
  const del = DEL(1, 2);
  const ins = INS(1, 'Z');

  const { aResult, bResult } = simulateDualClients(initial, 'alice', del, 'bob', ins);
  assert.equal(aResult, bResult);
  assert.ok(aResult.includes('Z'));
  assert.ok(!aResult.includes('B') && !aResult.includes('C'));
});

test('4. 重叠删除 -> 双方都要删除的范围不会重复删，结果收敛', () => {
  const initial = 'ABCDEFGH';
  const aOp = DEL(2, 4);
  const bOp = DEL(4, 2);

  const { aResult, bResult } = simulateDualClients(initial, 'aa', aOp, 'bb', bOp);

  assert.equal(aResult, bResult, `重叠删除应收敛: "${aResult}" vs "${bResult}"`);
  assert.ok(
    !aResult.includes('C') && !aResult.includes('D') && !aResult.includes('E') && !aResult.includes('F'),
    `重叠部分 C D E F 都被删除，实际 "${aResult}"`
  );
  assert.equal(aResult, 'ABGH');
});

test('5. 完全包含删除 -> 大范围删完小范围，最终内容一致', () => {
  const initial = '0123456789';
  const big = DEL(0, 10);
  const small = DEL(3, 2);

  const { aResult, bResult } = simulateDualClients(initial, 'A', big, 'B', small);
  assert.equal(aResult, bResult);
  assert.equal(aResult, '', '任一种顺序下 10 个字符全删完应为空');
});

test('6. 旧版本提交 -> 服务端 ack 带回实际生效的 ops[] 和最终内容快照', () => {
  const doc = new Document('doc1', 'ABCDE');

  const clientA = 'aaa';
  const clientB = 'bbb';

  doc.applyClientOp(clientA, INS(5, '!'), 0);
  assert.equal(doc.getVersion(), 1);
  assert.equal(doc.getContent(), 'ABCDE!');

  const ack = doc.applyClientOp(clientB, INS(2, 'X'), 0);

  assert.equal(ack.baseVersion, 1, 'baseVersion 是操作应用前服务端的版本');
  assert.equal(ack.finalVersion, 2, 'finalVersion 是应用后新版本');
  assert.equal(
    ack.finalContent,
    doc.getContent(),
    'ack.content 必须等于服务端权威内容'
  );
  assert.ok(
    ack.appliedOps.length >= 1,
    'ack.appliedOps 应包含实际生效的操作'
  );
  for (const stamped of ack.appliedOps) {
    assert.equal(stamped.clientId, clientB, 'stamped op 必须归属提交者');
    assert.equal(
      stamped.op.type,
      OpType.Insert,
      '转换后仍应是插入类型'
    );
    assert.ok(
      Number.isInteger(stamped.op.position),
      '转换后位置必须是整数'
    );
  }
  assert.equal(ack.finalContent, 'ABXCDE!', '最终内容: A B X C D E !');
});

test('7. 提交旧版本且服务端已有多步并发 -> ack 内容可直接用于本地校正', () => {
  const doc = new Document('doc2', '________');
  const slow = 'slow-client';
  const fast = 'fast-client';

  doc.applyClientOp(fast, INS(0, 'A'), 0);
  doc.applyClientOp(fast, INS(2, 'B'), 1);
  doc.applyClientOp(fast, INS(4, 'C'), 2);
  assert.equal(doc.getVersion(), 3);

  const ack = doc.applyClientOp(slow, INS(1, 'Z'), 0);

  assert.equal(
    ack.finalContent,
    doc.getContent(),
    'ack.content 与服务端实时内容一致'
  );
  assert.ok(
    ack.finalContent.includes('A') &&
      ack.finalContent.includes('B') &&
      ack.finalContent.includes('C') &&
      ack.finalContent.includes('Z'),
    `所有并发字符都保留: "${ack.finalContent}"`
  );

  const simulatedSlow = '________';
  const clientContentAfterOwnOp = applyOp(simulatedSlow, INS(1, 'Z'));
  assert.notEqual(
    clientContentAfterOwnOp,
    ack.finalContent,
    '客户端只应用自己的操作后内容 != 服务端权威内容（需要 ack 校正）'
  );
});

test('8. 小数位置 -> validateOpStrict 直接拒绝', () => {
  const bad1 = validateOpStrict({ type: 'insert', position: 1.5, chars: 'x' });
  assert.equal(bad1.ok, false);
  assert.match(bad1.reason || '', /integer/, '错误信息应提到 integer');

  const bad2 = validateOpStrict({ type: 'delete', position: 0, length: 2.718 });
  assert.equal(bad2.ok, false);
  assert.match(bad2.reason || '', /integer/);

  const bad3 = validateOpStrict({ type: 'insert', position: -3, chars: 'x' });
  assert.equal(bad3.ok, false);

  const bad4 = validateOpStrict({ type: 'delete', position: 5, length: -1 });
  assert.equal(bad4.ok, false);
});

test('9. 合法整数 -> validateOpStrict 通过', () => {
  assert.equal(validateOpStrict({ type: 'insert', position: 0, chars: '' }).ok, true);
  assert.equal(validateOpStrict({ type: 'insert', position: 100, chars: 'hello' }).ok, true);
  assert.equal(validateOpStrict({ type: 'delete', position: 0, length: 0 }).ok, true);
  assert.equal(validateOpStrict({ type: 'delete', position: 42, length: 7 }).ok, true);
});

test('10. 极端: 删除遇多次并发插入 -> 所有插入字符保留，两段删除合并', () => {
  const doc = new Document('doc3', 'ABCDEF');
  doc.applyClientOp('inserter1', INS(2, 'X'), 0);
  doc.applyClientOp('inserter2', INS(4, 'Y'), 1);

  const ack = doc.applyClientOp('deleter', DEL(1, 4), 0);

  assert.ok(
    ack.finalContent.includes('X'),
    `并发插入的 X 应保留: "${ack.finalContent}"`
  );
  assert.ok(
    ack.finalContent.includes('Y'),
    `并发插入的 Y 应保留: "${ack.finalContent}"`
  );
  assert.equal(ack.finalContent, doc.getContent());
});

test('11. transformOpAgainstHistory 对历史空操作安全跳过', () => {
  const ops = transformOpAgainstHistory(INS(0, 'a'), [], 0, 0, 'c');
  assert.deepEqual(ops, [INS(0, 'a')]);
});

test('12. applyOps 多操作链式应用结果正确', () => {
  const result = applyOps('ABC', [INS(1, 'X'), DEL(2, 2)]);
  assert.equal(result, 'AX', 'ABC -> 插X@1=AXBC -> 删@2长2=删掉BC -> AX');
});

test('12b. OT 输出的多操作经 sortForApply 后，先降序删除再降序插入是应用安全顺序', () => {
  const { aResult, bResult } = simulateDualClients(
    'ABCDE',
    'alice-del',
    DEL(1, 3),
    'bob-ins',
    INS(3, 'ZZ')
  );
  assert.equal(aResult, bResult, `两边应收敛: A端="${aResult}" B端="${bResult}"`);
  assert.ok(aResult.includes('ZZ'), '插入在删除边界的并发字符保留');
});
