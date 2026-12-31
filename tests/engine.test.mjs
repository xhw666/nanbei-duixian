import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBattle,
  applyAction,
  chooseAiAction,
  activeUid,
  aliveUids,
  getMvp,
  totalDamage,
} from '../public/js/engine.js';
import { rosterFor, ACTION_MAP } from '../public/js/data.js';

const FULL = () => ({
  gd: rosterFor('gd').slice(0, 5).map((h) => h.id),
  db: rosterFor('db').slice(0, 5).map((h) => h.id),
});
const half = () => 0.5;

test('createBattle 生成 10 个角色，广东先手，座位顺序正确', () => {
  const battle = createBattle(FULL());
  assert.equal(Object.keys(battle.fighters).length, 10);
  assert.equal(battle.turn, 'gd');
  assert.equal(battle.over, false);
  assert.equal(activeUid(battle, 'gd'), 'gd-0');
  assert.equal(activeUid(battle, 'db'), 'db-0');
  assert.deepEqual(aliveUids(battle, 'gd'), ['gd-0', 'gd-1', 'gd-2', 'gd-3', 'gd-4']);
  assert.ok(battle.fighters['gd-0'].hp > 100);
});

test('createBattle 拒绝缺人、重复或跨阵营阵容', () => {
  assert.throws(() => createBattle({ gd: ['slipper'], db: [] }));
  const dup = FULL();
  dup.gd[1] = dup.gd[0];
  assert.throws(() => createBattle(dup), /重复/);
  const mixed = FULL();
  mixed.gd[0] = 'bbq';
  assert.throws(() => createBattle(mixed), /无效/);
});

test('贴脸开大造成伤害、加能量、切换回合，并记录事件', () => {
  const battle = createBattle(FULL());
  const before = battle.fighters['db-0'].hp;
  const res = applyAction(
    battle,
    { side: 'gd', actionId: 'normal', targetUid: 'db-0' },
    half,
  );
  assert.equal(res.ok, true);
  assert.equal(res.event.damage > 0, true);
  assert.equal(battle.fighters['db-0'].hp, before - res.event.damage);
  assert.equal(battle.fighters['gd-0'].energy, 60);
  assert.equal(battle.fighters['db-0'].energy, 42);
  assert.equal(battle.turn, 'db');
  assert.equal(battle.turnCount, 1);
  assert.equal(battle.lastEvent.id, 1);
  assert.equal(battle.history.length, 1);
  assert.ok(res.event.text.length > 0);
  assert.ok(res.event.reply.length > 0);
  assert.equal(res.event.round, 1);
});

test('非法操作被拒绝且不改变状态', () => {
  const battle = createBattle(FULL());
  const snapshot = JSON.stringify(battle);

  assert.equal(applyAction(battle, { side: 'db', actionId: 'normal', targetUid: 'gd-0' }, half).ok, false);
  assert.equal(applyAction(battle, { side: 'gd', actionId: 'xxx', targetUid: 'db-0' }, half).ok, false);
  assert.equal(applyAction(battle, { side: 'gd', actionId: 'normal', targetUid: 'gd-0' }, half).ok, false);
  assert.equal(applyAction(battle, { side: 'gd', actionId: 'normal', targetUid: 'nope' }, half).ok, false);
  assert.equal(applyAction(battle, { side: 'gd', actionId: 'ult', targetUid: 'db-0' }, half).ok, false);

  assert.equal(JSON.stringify(battle), snapshot);
});

test('接梗回血：回 14% 气势、获得下一击 +30% buff、+40 能量', () => {
  const battle = createBattle(FULL());
  const actor = battle.fighters['gd-0'];
  actor.hp = 50;
  const res = applyAction(battle, { side: 'gd', actionId: 'guard' }, half);
  assert.equal(res.ok, true);
  assert.equal(res.event.damage, 0);
  const expectedHeal = Math.min(actor.maxHp - 50, Math.round(actor.maxHp * 0.14));
  assert.equal(res.event.heal, expectedHeal);
  assert.equal(actor.hp, 50 + expectedHeal);
  assert.equal(actor.buff, true);
  assert.equal(actor.energy, 70);
  assert.equal(res.event.reply, null);
  assert.equal(battle.turn, 'db');
});

test('buff 让下一次攻击提高 30%，且用后消耗', () => {
  const a = createBattle(FULL());
  const b = createBattle(FULL());
  applyAction(a, { side: 'gd', actionId: 'normal', targetUid: 'db-0' }, half);
  applyAction(a, { side: 'db', actionId: 'guard' }, half);

  applyAction(b, { side: 'gd', actionId: 'guard' }, half);
  applyAction(b, { side: 'db', actionId: 'normal', targetUid: 'gd-0' }, half);
  assert.equal(b.fighters['gd-0'].buff, true);

  const dmgA = applyAction(a, { side: 'gd', actionId: 'normal', targetUid: 'db-0' }, half).event
    .damage;
  const dmgB = applyAction(b, { side: 'gd', actionId: 'normal', targetUid: 'db-0' }, half).event
    .damage;
  assert.ok(dmgB > dmgA);
  assert.equal(b.fighters['gd-0'].buff, false);
  // 同一角色同目标，仅在 b 中带有 +30%：误差应接近 30%
  const ratio = dmgB / dmgA;
  assert.ok(ratio > 1.22 && ratio < 1.38, `ratio=${ratio}`);
});

test('阴阳怪气让目标“上头”，目标下次攻击约降低 25%', () => {
  const a = createBattle(FULL()); // 正常对打
  const b = createBattle(FULL()); // 广东先阴阳 db-0
  applyAction(a, { side: 'gd', actionId: 'guard' }, half);
  applyAction(b, { side: 'gd', actionId: 'yin', targetUid: 'db-0' }, half);
  assert.equal(b.fighters['db-0'].tilt, 1);

  const dmgA = applyAction(a, { side: 'db', actionId: 'normal', targetUid: 'gd-0' }, half).event.damage;
  const dmgB = applyAction(b, { side: 'db', actionId: 'normal', targetUid: 'gd-0' }, half).event.damage;
  assert.ok(dmgB < dmgA);
  const ratio = dmgB / dmgA;
  assert.ok(ratio > 0.7 && ratio < 0.8, `ratio=${ratio}`);
  assert.equal(b.fighters['db-0'].tilt, 0);
});

test('不同角色的“阴阳怪气”减伤不同：控场 35% 强于普通 25%', () => {
  const a = createBattle(FULL()); // gd-0 输出
  const b = createBattle(FULL()); // 换成控场包租公在首位
  b.order.gd = ['gd-3', ...b.order.gd.filter((uid) => uid !== 'gd-3')];

  applyAction(a, { side: 'gd', actionId: 'yin', targetUid: 'db-0' }, half);
  applyAction(b, { side: 'gd', actionId: 'yin', targetUid: 'db-0' }, half);

  const a2 = createBattle(FULL());
  const b2 = createBattle(FULL());
  b2.order.gd = ['gd-3', ...b2.order.gd.filter((uid) => uid !== 'gd-3')];
  applyAction(a2, { side: 'gd', actionId: 'guard' }, half);
  applyAction(b2, { side: 'gd', actionId: 'guard' }, half);
  const base = applyAction(a2, { side: 'db', actionId: 'normal', targetUid: 'gd-0' }, half).event.damage;
  const tiltNormal = applyAction(
    { ...a, turn: 'db' },
    { side: 'db', actionId: 'normal', targetUid: 'gd-0' },
    half,
  ).event.damage;
  const tiltControl = applyAction(
    { ...b, turn: 'db' },
    { side: 'db', actionId: 'normal', targetUid: 'gd-0' },
    half,
  ).event.damage;
  assert.ok(tiltControl < tiltNormal);
  assert.ok(tiltNormal < base);
  assert.equal(a.fighters['db-0'].tiltPower, 0.25);
  assert.equal(b.fighters['db-0'].tiltPower, 0.35);
});

test('能量满 100 才能放必杀；必杀约 1.6 倍伤害并清空能量', () => {
  const battle = createBattle(FULL());
  const actor = battle.fighters['gd-0'];
  actor.energy = 100;

  // 先记录同条件下普通攻击伤害，再在另一局放必杀
  const normalBattle = createBattle(FULL());
  normalBattle.fighters['gd-0'].energy = 100;
  const normalDmg = applyAction(
    normalBattle,
    { side: 'gd', actionId: 'normal', targetUid: 'db-0' },
    half,
  ).event.damage;

  const res = applyAction(battle, { side: 'gd', actionId: 'ult', targetUid: 'db-0' }, half);
  assert.equal(res.ok, true);
  const ratio = res.event.damage / normalDmg;
  assert.ok(ratio > 1.45 && ratio < 1.75, `ratio=${ratio}`);
  assert.equal(actor.energy, 0);
  assert.equal(res.event.actionId, 'ult');
});

test('目标阵亡后自动换下一位，最后一人阵亡则结束并产生胜者与 MVP', () => {
  const battle = createBattle(FULL());
  const dbMvpSeed = { ...FULL() };
  assert.ok(dbMvpSeed);
  battle.fighters['db-0'].hp = 1;

  let res = applyAction(battle, { side: 'gd', actionId: 'normal', targetUid: 'db-0' }, half);
  assert.equal(res.event.killed, true);
  assert.equal(battle.fighters['db-0'].alive, false);
  assert.equal(activeUid(battle, 'db'), 'db-1');
  assert.equal(res.event.reply.length > 0, true);

  // 把东北队其余人打空
  battle.turn = 'gd';
  for (let i = 1; i < 5; i += 1) {
    const uid = `db-${i}`;
    battle.fighters[uid].hp = 1;
    res = applyAction(battle, { side: 'gd', actionId: 'normal', targetUid: uid }, half);
    assert.equal(res.event.killed, true);
    if (i < 4) battle.turn = 'gd';
  }
  assert.equal(battle.over, true);
  assert.equal(battle.winner, 'gd');
  assert.equal(applyAction(battle, { side: 'gd', actionId: 'guard' }, half).ok, false);

  const mvp = getMvp(battle);
  assert.equal(mvp.side, 'gd');
  assert.ok(totalDamage(battle, 'gd') > 0);
});

test('玩家自填台词会被清理、限制 60 字并原样进入事件', () => {
  const battle = createBattle(FULL());
  const longLine = '  靓仔，' + '讲嘢唔好咁大声！'.repeat(20) + '\n';
  const res = applyAction(
    battle,
    { side: 'gd', actionId: 'normal', targetUid: 'db-0', line: longLine },
    half,
  );
  assert.equal(res.ok, true);
  assert.equal(res.event.custom, true);
  assert.equal(Array.from(res.event.text).length, 60);
  assert.equal(res.event.text.includes('\n'), false);
  assert.ok(res.event.text.startsWith('靓仔，讲嘢'));
});

test('AI 选择合法；AI 对 AI 能正常打完一局', () => {
  const battle = createBattle(FULL());
  let guard = 0;
  while (!battle.over && guard < 500) {
    const choice = chooseAiAction(battle, battle.turn);
    assert.ok(choice);
    const res = applyAction(battle, { side: battle.turn, ...choice });
    assert.equal(res.ok, true, res.error);
    guard += 1;
  }
  assert.equal(battle.over, true, 'AI 对局应在 500 手内结束');
  assert.ok(['gd', 'db'].includes(battle.winner));
  assert.ok(battle.lastEvent);
  assert.ok(battle.history.length <= 24);
  assert.ok(getMvp(battle));
});

test('动作表完整且都有可读说明', () => {
  for (const id of ['normal', 'yin', 'guard', 'ult']) {
    const a = ACTION_MAP[id];
    assert.ok(a);
    assert.ok(a.name && a.icon && a.desc && a.short);
  }
});
