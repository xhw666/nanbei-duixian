// 南北对线局 · 纯函数战斗引擎（浏览器单机与服务端好友房共用）
import {
  SIDES,
  ROLE_INFO,
  ACTION_MAP,
  getHero,
  otherSide,
} from './data.js';

const SIDES_ORDER = ['gd', 'db'];

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

/** 清理玩家自填嘴替台词：去掉控制字符、压空格、按码点限制 60 字。 */
export function cleanLine(value) {
  if (typeof value !== 'string') return '';
  const noCtl = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(noCtl).slice(0, 60).join('');
}

function pick(list, rng) {
  if (!Array.isArray(list) || list.length === 0) return '';
  const i = Math.min(list.length - 1, Math.floor(rng() * list.length));
  return list[i];
}

function makeFighter(hero, seat, side) {
  const mod = ROLE_INFO[hero.role];
  const maxHp = Math.round((112 + hero.stats.aura * 0.62) * mod.hp);
  return {
    uid: `${side}-${seat}`,
    heroId: hero.id,
    side,
    seat,
    name: hero.name,
    emoji: hero.emoji,
    role: hero.role,
    maxHp,
    hp: maxHp,
    energy: 30,
    alive: true,
    tilt: 0,
    tiltPower: 0.25,
    buff: false,
    damageDealt: 0,
    healingDone: 0,
    kills: 0,
    actions: 0,
  };
}

function brief(fighter) {
  return {
    uid: fighter.uid,
    heroId: fighter.heroId,
    side: fighter.side,
    seat: fighter.seat,
    name: fighter.name,
    emoji: fighter.emoji,
    role: fighter.role,
    hp: fighter.hp,
    maxHp: fighter.maxHp,
    energy: fighter.energy,
    alive: fighter.alive,
    tilt: fighter.tilt,
    buff: fighter.buff,
  };
}

/** 开一局 5V5。lineups: { gd: [heroId × 5], db: [heroId × 5] }，顺序即座位顺序。 */
export function createBattle(lineups) {
  const order = { gd: [], db: [] };
  const fighters = {};

  for (const side of SIDES_ORDER) {
    const ids = lineups?.[side];
    if (!Array.isArray(ids) || ids.length !== 5) {
      throw new Error(`${side} 队需要正好 5 位嘴替`);
    }
    const seen = new Set();
    ids.forEach((heroId, seat) => {
      const hero = getHero(heroId);
      if (!hero || hero.side !== side) throw new Error(`无效的${side}队角色：${heroId}`);
      if (seen.has(heroId)) throw new Error(`角色重复：${heroId}`);
      seen.add(heroId);
      const uid = `${side}-${seat}`;
      fighters[uid] = makeFighter(hero, seat, side);
      order[side].push(uid);
    });
  }

  return {
    order,
    fighters,
    turn: 'gd',
    turnCount: 0,
    over: false,
    winner: null,
    lastEvent: null,
    history: [],
    seq: 0,
  };
}

/** 当前轮到开麦的存活角色 uid（按座位顺序）。 */
export function activeUid(state, side) {
  if (!state?.order?.[side]) return null;
  for (const uid of state.order[side]) {
    if (state.fighters[uid]?.alive) return uid;
  }
  return null;
}

export function getActiveFighter(state, side) {
  const uid = activeUid(state, side);
  return uid ? state.fighters[uid] : null;
}

export function aliveUids(state, side) {
  if (!state?.order?.[side]) return [];
  return state.order[side].filter((uid) => state.fighters[uid]?.alive);
}

/** 找到指定座位对应的角色 uid；可能已阵亡。 */
export function uidForSeat(side, seat) {
  return `${side}-${seat}`;
}

/**
 * 执行一次出招。
 * input: { side, actionId, targetUid?, line? }
 * 返回 { ok: true, event } 或 { ok: false, error }。
 */
export function applyAction(state, input, rng = Math.random) {
  if (!state || !input) return { ok: false, error: '无效操作' };
  if (state.over) return { ok: false, error: '本局已经结束' };
  const side = input.side;
  if (side !== 'gd' && side !== 'db') return { ok: false, error: '无效阵营' };
  if (state.turn !== side) return { ok: false, error: '还没轮到你开麦' };

  const actorUid = activeUid(state, side);
  if (!actorUid) return { ok: false, error: '你们队已经没人能开麦了' };
  const actor = state.fighters[actorUid];

  const action = ACTION_MAP[input.actionId];
  if (!action) return { ok: false, error: '没有这一招' };
  if (action.id === 'ult' && actor.energy < 100) {
    return { ok: false, error: '能量还没攒满 100，先别急着放必杀' };
  }

  const enemySide = otherSide(side);
  let target = actor;
  if (action.target === 'enemy') {
    const candidate = state.fighters[input.targetUid];
    if (!candidate || candidate.side !== enemySide || !candidate.alive) {
      return { ok: false, error: '选一个还站着的对手当目标' };
    }
    target = candidate;
  }

  const hero = getHero(actor.heroId);
  const mod = ROLE_INFO[actor.role];
  const custom = cleanLine(input.line);
  const pool =
    action.id === 'ult'
      ? [hero.lines.ult]
      : action.id === 'guard'
        ? hero.lines.guard
        : action.id === 'yin'
          ? hero.lines.yin
          : hero.lines.attack;
  const text = custom || pick(pool, rng);

  let damage = 0;
  let heal = 0;
  let crit = false;
  let killed = false;
  let reply = null;
  let tiltApplied = false;
  const round = Math.floor(state.turnCount / 2) + 1;

  if (action.target === 'enemy') {
    const stats = hero.stats;
    let raw =
      (17 + stats.speed * 0.075 + stats.wit * 0.035 + stats.aura * 0.02) *
      mod.dmg *
      action.mult;

    if (actor.buff) {
      raw *= 1.3;
      actor.buff = false;
    }
    if (actor.tilt > 0) {
      raw *= Math.max(0.3, 1 - actor.tiltPower);
    }

    const critChance = 0.1 + (mod.crit || 0);
    if (rng() < critChance) {
      crit = true;
      raw *= 1.35;
    }
    raw *= 0.92 + rng() * 0.16;
    const rolled = Math.max(1, Math.round(raw));
    const actual = Math.min(target.hp, rolled);

    target.hp = Math.max(0, target.hp - rolled);
    target.energy = Math.min(100, target.energy + 12);
    actor.damageDealt += actual;
    damage = actual;

    if (target.hp <= 0) {
      target.hp = 0;
      target.alive = false;
      target.energy = 0;
      target.buff = false;
      target.tilt = 0;
      killed = true;
      actor.kills += 1;
      reply = pick(SIDES[target.side].lines.defeat, rng);
    } else if (action.id === 'yin') {
      target.tilt = 1;
      target.tiltPower = mod.tilt || 0.25;
      tiltApplied = true;
      reply = pick(SIDES[target.side].lines.tilt, rng);
    } else {
      reply = pick(SIDES[target.side].lines.hurt, rng);
    }

    actor.energy =
      action.id === 'ult'
        ? 0
        : clamp(actor.energy + Math.round(action.energy * (mod.energy || 1)), 0, 100);
  } else {
    // 接梗回血：不造成伤害，回血并给下一击攒 buff
    heal = Math.min(actor.maxHp - actor.hp, Math.round(actor.maxHp * 0.14 * (mod.heal || 1)));
    actor.hp += heal;
    actor.buff = true;
    actor.energy = clamp(actor.energy + Math.round(action.energy * (mod.energy || 1)), 0, 100);
  }

  actor.healingDone += heal;
  actor.actions += 1;
  actor.tilt = Math.max(0, actor.tilt - 1);

  state.turnCount += 1;

  if (aliveUids(state, enemySide).length === 0) {
    state.over = true;
    state.winner = side;
  } else {
    state.turn = enemySide;
  }

  const event = {
    id: ++state.seq,
    round,
    turnCount: state.turnCount,
    side,
    actionId: action.id,
    actionName: action.name,
    icon: action.icon,
    actor: brief(actor),
    target: action.target === 'enemy' ? brief(target) : null,
    text,
    reply,
    custom: Boolean(custom),
    damage,
    heal,
    crit,
    killed,
    tiltApplied,
    buffed: action.target === 'self',
  };

  state.lastEvent = event;
  state.history.unshift(event);
  if (state.history.length > 24) state.history.length = 24;

  return { ok: true, event };
}

/** 简单但不太笨的 AI：会收残血、会放大招、残血会喝茶回血。 */
export function chooseAiAction(state, side, rng = Math.random) {
  const actorUid = activeUid(state, side);
  if (!actorUid) return null;
  const actor = state.fighters[actorUid];
  const enemies = aliveUids(state, otherSide(side)).map((uid) => state.fighters[uid]);
  if (enemies.length === 0) return null;

  const byKill = [...enemies].sort((a, b) => a.hp - b.hp || a.seat - b.seat);
  const byThreat = [...enemies].sort(
    (a, b) => b.damageDealt - a.damageDealt || a.hp - b.hp || a.seat - b.seat,
  );

  if (actor.hp / actor.maxHp < 0.34 && !actor.buff && rng() < 0.6) {
    return { actionId: 'guard', targetUid: null, line: null };
  }
  if (actor.energy >= 100) {
    return { actionId: 'ult', targetUid: byKill[0].uid, line: null };
  }
  if (rng() < 0.24) {
    return { actionId: 'yin', targetUid: byThreat[0].uid, line: null };
  }
  return { actionId: 'normal', targetUid: byKill[0].uid, line: null };
}

/** 本局 MVP：胜方综合输出、收声数和回血量最高者。 */
export function getMvp(state) {
  const side = state.winner || 'gd';
  const list = (state.order[side] || [])
    .map((uid) => state.fighters[uid])
    .filter(Boolean)
    .sort((a, b) => {
      const scoreA = a.damageDealt + a.kills * 25 + a.healingDone * 0.7 + a.actions * 0.2;
      const scoreB = b.damageDealt + b.kills * 25 + b.healingDone * 0.7 + b.actions * 0.2;
      return scoreB - scoreA || a.seat - b.seat;
    });
  return list[0] || null;
}

export function totalDamage(state, side) {
  return (state.order[side] || []).reduce(
    (sum, uid) => sum + Math.round(state.fighters[uid]?.damageDealt || 0),
    0,
  );
}
