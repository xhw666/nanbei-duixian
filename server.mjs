#!/usr/bin/env node
// 南北对线局 · 零依赖 Node 服务端（静态站点 + 内存好友房 + SSE 实时同步）
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { CHEERS, getHero, rosterFor, otherSide } from './public/js/data.js';
import {
  createBattle,
  applyAction,
  chooseAiAction,
  getActiveFighter,
} from './public/js/engine.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_BODY = 32 * 1024;
const MAX_PLAYERS = 40;
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;
const HEARTBEAT_MS = 15000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sanitizeName(value, fallback = '匿名嘴替') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const name = Array.from(cleaned).slice(0, 12).join('');
  return name || fallback;
}

function normalizeCode(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toUpperCase().slice(0, 8);
}

function safeCode(value) {
  return /^[A-Z]{4}$/.test(value) ? value : '';
}

function isSeatNumber(n) {
  return Number.isInteger(n) && n >= 0 && n <= 4;
}

export function createArenaServer(options = {}) {
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const humanMs = Number.isFinite(options.turnMs) ? Math.max(20, options.turnMs) : 45000;
  const aiMs = Number.isFinite(options.aiMs) ? Math.max(5, options.aiMs) : 1400;
  const aiJitterMs = Number.isFinite(options.aiJitterMs)
    ? Math.max(0, options.aiJitterMs)
    : 300;
  // 可选的公网入口：设置后，即使你从 localhost 打开页面，“复制邀请”也会给出这个公网地址。
  // 允许带查询串（例如 Serveo 隧道跳过浏览器警告页的 ?serveo-skip-browser-warning=true）。
  let publicUrl = '';
  const rawPublicUrl = String(options.publicUrl ?? process.env.PUBLIC_URL ?? '').trim();
  if (rawPublicUrl) {
    try {
      const parsed = new URL(rawPublicUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        publicUrl = rawPublicUrl.replace(/\/+$/, '');
      }
    } catch {
      publicUrl = '';
    }
  }

  /** @type {Map<string, any>} */
  const rooms = new Map();

  function touch(room) {
    room.updatedAt = Date.now();
  }

  function newCode() {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      let code = '';
      for (let i = 0; i < 4; i += 1) {
        code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
      }
      if (!rooms.has(code)) return code;
    }
    throw new HttpError(503, '房间太多了，稍后再试');
  }

  function findPlayer(room, playerId) {
    return room.players.find((p) => p.id === playerId) || null;
  }

  function locate(room, playerId) {
    for (const side of ['gd', 'db']) {
      for (let seat = 0; seat < 5; seat += 1) {
        const entry = room.seats[side][seat];
        if (entry?.playerId === playerId) return { side, seat, heroId: entry.heroId };
      }
    }
    return null;
  }

  function clearSeatsOf(room, playerId) {
    for (const side of ['gd', 'db']) {
      for (let seat = 0; seat < 5; seat += 1) {
        if (room.seats[side][seat]?.playerId === playerId) room.seats[side][seat] = null;
      }
    }
  }

  function seatOwner(room, side, seat) {
    const entry = room.seats[side]?.[seat];
    if (!entry?.playerId) return null;
    return findPlayer(room, entry.playerId);
  }

  function usedHeroIds(room, side, exceptPlayerId = null) {
    const used = new Set();
    for (const entry of room.seats[side]) {
      if (entry?.playerId && entry.playerId !== exceptPlayerId) used.add(entry.heroId);
    }
    return used;
  }

  function freeHeroId(room, side, exceptPlayerId = null) {
    const used = usedHeroIds(room, side, exceptPlayerId);
    return rosterFor(side).find((h) => !used.has(h.id))?.id || null;
  }

  function seatedCount(room, side) {
    return room.seats[side].filter((entry) => entry?.playerId).length;
  }

  function firstEmptySeat(room, side) {
    return room.seats[side].findIndex((entry) => !entry?.playerId);
  }

  function ensureHost(room) {
    if (room.hostId && findPlayer(room, room.hostId)) return;
    const next = room.players.find((p) => p.online) || room.players[0] || null;
    room.hostId = next?.id || null;
  }

  function replaceOfflineHost(room, offlineId) {
    if (room.hostId !== offlineId) return;
    const next = room.players.find((p) => p.id !== offlineId && p.online);
    if (next) room.hostId = next.id;
  }

  function publicRoom(room) {
    const locations = new Map();
    for (const side of ['gd', 'db']) {
      room.seats[side].forEach((entry, seat) => {
        if (entry?.playerId) locations.set(entry.playerId, { side, seat });
      });
    }
    return {
      code: room.code,
      status: room.status,
      hostId: room.hostId,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      turnDeadline: room.status === 'battle' ? room.turnDeadline : null,
      players: room.players.map((p) => {
        const loc = locations.get(p.id);
        return {
          id: p.id,
          name: p.name,
          online: p.online,
          joinedAt: p.joinedAt,
          isHost: p.id === room.hostId,
          side: loc?.side || null,
          seat: loc?.seat ?? null,
        };
      }),
      seats: {
        gd: room.seats.gd.map((entry) => (entry ? { ...entry } : null)),
        db: room.seats.db.map((entry) => (entry ? { ...entry } : null)),
      },
      battle: room.state,
    };
  }

  function sseWrite(res, event, data) {
    if (res.writableEnded || res.destroyed) return false;
    try {
      const payload = typeof data === 'string' ? data : JSON.stringify(data);
      res.write(`event: ${event}\ndata: ${payload}\n\n`);
      return true;
    } catch {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return false;
    }
  }

  function broadcast(room) {
    const state = publicRoom(room);
    for (const set of room.clients.values()) {
      for (const res of [...set]) {
        if (!sseWrite(res, 'room', state)) {
          // 连接已断，cleanup 会通过 close 事件处理；这里只移除引用
          set.delete(res);
        }
      }
    }
  }

  function broadcastCheer(room, payload) {
    for (const set of room.clients.values()) {
      for (const res of [...set]) {
        if (!sseWrite(res, 'cheer', payload)) set.delete(res);
      }
    }
  }

  function endStreamsFor(room, playerId) {
    const set = room.clients.get(playerId);
    if (!set) return;
    room.clients.delete(playerId);
    for (const res of [...set]) {
      sseWrite(res, 'room_closed', { reason: 'left' });
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
  }

  function closeRoom(room) {
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
    for (const set of room.clients.values()) {
      for (const res of [...set]) {
        sseWrite(res, 'room_closed', { reason: 'expired' });
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    }
    room.clients.clear();
    rooms.delete(room.code);
  }

  function seatLineup(room, side) {
    const seats = room.seats[side];
    const roster = rosterFor(side);
    const used = new Set();
    const lineup = new Array(5).fill(null);

    for (let seat = 0; seat < 5; seat += 1) {
      const entry = seats[seat];
      if (!entry?.playerId) continue;
      const hero = getHero(entry.heroId);
      if (!hero || hero.side !== side || used.has(hero.id)) {
        throw new HttpError(409, '阵容数据有点乱，请回房间重新入座');
      }
      used.add(hero.id);
      lineup[seat] = hero.id;
    }

    for (let seat = 0; seat < 5; seat += 1) {
      if (lineup[seat]) continue;
      const hero = roster.find((h) => !used.has(h.id));
      if (!hero) throw new HttpError(409, '真人玩家太多，替补 AI 不够用了');
      used.add(hero.id);
      lineup[seat] = hero.id;
    }
    return lineup;
  }

  function scheduleTurn(room) {
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
    if (room.status !== 'battle' || !room.state || room.state.over) {
      room.turnDeadline = null;
      return;
    }

    const state = room.state;
    const side = state.turn;
    const actor = getActiveFighter(state, side);
    if (!actor) {
      // 理论上不会发生；保险起见让引擎判定结束，避免房间卡死
      state.over = true;
      state.winner = otherSide(side);
      room.status = 'ended';
      room.turnDeadline = null;
      return;
    }

    const owner = seatOwner(room, side, actor.seat);
    const isHumanTurn = Boolean(owner && owner.online);
    const delay = isHumanTurn ? humanMs : aiMs + Math.floor(rng() * aiJitterMs);
    const mark = state.turnCount;
    room.turnDeadline = Date.now() + delay;
    room.turnMark = mark;

    room.timer = setTimeout(() => {
      room.timer = null;
      if (
        room.status === 'battle' &&
        room.state === state &&
        !state.over &&
        state.turnCount === mark
      ) {
        autoAct(room);
      }
    }, delay);
    if (typeof room.timer.unref === 'function') room.timer.unref();
  }

  function finishAction(room, event) {
    touch(room);
    if (room.state.over) {
      room.status = 'ended';
      if (room.timer) clearTimeout(room.timer);
      room.timer = null;
      room.turnDeadline = null;
    } else {
      scheduleTurn(room);
    }
    broadcast(room);
    return event;
  }

  function autoAct(room) {
    if (room.status !== 'battle' || !room.state || room.state.over) return;
    const state = room.state;
    const side = state.turn;
    const choice = chooseAiAction(state, side, rng);
    if (!choice) return;
    const res = applyAction(state, { side, ...choice }, rng);
    if (!res.ok) {
      console.error('[autoAct]', res.error);
      return;
    }
    finishAction(room, res.event);
  }

  // ───────────────────────── 房间操作 ─────────────────────────

  function createRoom(name, side) {
    if (side !== 'gd' && side !== 'db') throw new HttpError(400, '先选一个阵营');
    const code = newCode();
    const playerId = crypto.randomUUID();
    const player = {
      id: playerId,
      name: sanitizeName(name, side === 'gd' ? '匿名靓仔' : '匿名老铁'),
      online: true,
      joinedAt: Date.now(),
    };
    const room = {
      code,
      hostId: playerId,
      status: 'lobby',
      players: [player],
      seats: { gd: Array(5).fill(null), db: Array(5).fill(null) },
      state: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      clients: new Map(),
      timer: null,
      turnDeadline: null,
      turnMark: 0,
      lastCheer: new Map(),
    };
    const heroId = freeHeroId(room, side);
    room.seats[side][0] = { playerId, heroId };
    rooms.set(code, room);
    return { room, playerId };
  }

  function joinRoom(room, body) {
    let player = typeof body.playerId === 'string' ? findPlayer(room, body.playerId) : null;
    let playerId = player?.id || null;

    if (player) {
      if (typeof body.name === 'string' && body.name.trim()) {
        player.name = sanitizeName(body.name, player.name);
      }
      player.online = true;
    } else {
      if (room.players.length >= MAX_PLAYERS) throw new HttpError(409, '房间已经挤满啦');
      playerId = crypto.randomUUID();
      const fallback = body.preferredSide === 'gd' ? '匿名靓仔' : '匿名老铁';
      player = {
        id: playerId,
        name: sanitizeName(body.name, fallback),
        online: true,
        joinedAt: Date.now(),
      };
      room.players.push(player);

      // 只有大厅阶段才自动入座；对局进行中或已结束时不抢座位，新朋友先坐观战席
      if (room.status === 'lobby') {
        // 自动入座：优先玩家点名的阵营（若还有空位），否则去人少的一边
        const counts = { gd: seatedCount(room, 'gd'), db: seatedCount(room, 'db') };
        let side =
          (body.preferredSide === 'gd' || body.preferredSide === 'db') &&
          firstEmptySeat(room, body.preferredSide) !== -1
            ? body.preferredSide
            : counts.gd <= counts.db
              ? 'gd'
              : 'db';
        let seat = firstEmptySeat(room, side);
        if (seat === -1) {
          side = otherSide(side);
          seat = firstEmptySeat(room, side);
        }
        if (seat !== -1) {
          const heroId = freeHeroId(room, side, playerId);
          if (heroId) room.seats[side][seat] = { playerId, heroId };
        }
      }
    }

    touch(room);
    return { playerId, state: publicRoom(room) };
  }

  function seatPlayer(room, body) {
    if (room.status !== 'lobby') throw new HttpError(409, '对局已经开始，入座请等下一局');
    const player = findPlayer(room, body.playerId);
    if (!player) throw new HttpError(404, '你不在这个房间里');

    if (body.side === null) {
      clearSeatsOf(room, player.id);
      touch(room);
      return publicRoom(room);
    }

    const side = body.side;
    const seat = Number(body.seat);
    if (side !== 'gd' && side !== 'db') throw new HttpError(400, '无效阵营');
    if (!isSeatNumber(seat)) throw new HttpError(400, '无效座位');

    const occupant = room.seats[side][seat];
    if (occupant?.playerId && occupant.playerId !== player.id) {
      throw new HttpError(409, '这个位置已经有人啦，换一个空位吧');
    }

    const previousHero = occupant?.playerId === player.id ? occupant.heroId : null;
    const requestedHero =
      typeof body.heroId === 'string' && body.heroId ? body.heroId : previousHero;

    let hero = null;
    if (requestedHero) {
      const candidate = getHero(requestedHero);
      if (!candidate || candidate.side !== side) throw new HttpError(400, '这个嘴替不属于该阵营');
      if (usedHeroIds(room, side, player.id).has(requestedHero)) {
        throw new HttpError(409, '这个嘴替已经被队友选走了');
      }
      hero = candidate;
    } else {
      const freeId = freeHeroId(room, side, player.id);
      hero = freeId ? getHero(freeId) : null;
    }
    if (!hero) throw new HttpError(409, '这个阵营没有空余嘴替了');

    clearSeatsOf(room, player.id);
    room.seats[side][seat] = { playerId: player.id, heroId: hero.id };
    touch(room);
    return publicRoom(room);
  }

  function startRoom(room, body) {
    if (room.status !== 'lobby') throw new HttpError(409, '房间已经开局了');
    if (room.hostId !== body.playerId) throw new HttpError(403, '只有房主可以发牌开局');
    const lineups = { gd: seatLineup(room, 'gd'), db: seatLineup(room, 'db') };
    room.state = createBattle(lineups);
    room.status = 'battle';
    room.lastCheer.clear();
    room.turnDeadline = null;
    touch(room);
    scheduleTurn(room);
    broadcast(room);
    return publicRoom(room);
  }

  function actInRoom(room, body) {
    if (room.status !== 'battle' || !room.state) throw new HttpError(409, '现在不在对局中');
    if (room.state.over) throw new HttpError(409, '这一局已经结束啦');
    const player = findPlayer(room, body.playerId);
    if (!player) throw new HttpError(404, '你不在这个房间里');

    const state = room.state;
    const side = state.turn;
    const actor = getActiveFighter(state, side);
    if (!actor) throw new HttpError(409, '当前没有可开麦的角色');
    const entry = room.seats[side]?.[actor.seat];
    if (!entry?.playerId || entry.playerId !== player.id) {
      throw new HttpError(409, '还没轮到你开麦，等队友或对手先出招');
    }

    const res = applyAction(
      state,
      {
        side,
        actionId: body.actionId,
        targetUid: body.targetUid,
        line: typeof body.line === 'string' ? body.line : '',
      },
      rng,
    );
    if (!res.ok) throw new HttpError(400, res.error);
    finishAction(room, res.event);
    return publicRoom(room);
  }

  function cheerInRoom(room, body) {
    if (room.status !== 'battle') throw new HttpError(409, '开局后才能帮腔');
    const player = findPlayer(room, body.playerId);
    if (!player) throw new HttpError(404, '你不在这个房间里');
    const text = typeof body.text === 'string' ? body.text : '';
    if (!CHEERS.includes(text)) throw new HttpError(400, '这句帮腔不在歌单里');
    const last = room.lastCheer.get(player.id) || 0;
    const now = Date.now();
    if (now - last < 800) throw new HttpError(429, '慢点儿，茶还没咽下去呢');
    room.lastCheer.set(player.id, now);
    const loc = locate(room, player.id);
    const payload = {
      id: crypto.randomUUID(),
      name: player.name,
      side: loc?.side || null,
      text,
    };
    broadcastCheer(room, payload);
    return payload;
  }

  function reopenRoom(room, body) {
    if (room.hostId !== body.playerId) throw new HttpError(403, '只有房主可以重开一局');
    if (room.status !== 'ended') throw new HttpError(409, '这一局还没结束');
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
    room.turnDeadline = null;
    room.state = null;
    room.status = 'lobby';
    room.lastCheer.clear();
    touch(room);
    broadcast(room);
    return publicRoom(room);
  }

  function leaveRoom(room, body) {
    const player = findPlayer(room, body.playerId);
    if (!player) return { ok: true };
    clearSeatsOf(room, player.id);
    room.players = room.players.filter((p) => p.id !== player.id);
    room.clients.delete(player.id);
    room.lastCheer.delete(player.id);
    if (room.players.length === 0) {
      closeRoom(room);
      return { ok: true, closed: true };
    }
    ensureHost(room);
    touch(room);
    if (room.status === 'battle' && room.state && !room.state.over) scheduleTurn(room);
    broadcast(room);
    endStreamsFor(room, player.id);
    return { ok: true };
  }

  // ───────────────────────── HTTP 处理 ─────────────────────────

  function sendJson(res, status, data) {
    if (res.writableEnded) return;
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      let done = false;
      req.on('data', (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > MAX_BODY) {
          done = true;
          reject(new HttpError(413, '请求体太大啦'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) return resolve({});
        try {
          const obj = JSON.parse(text);
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            throw new Error('not object');
          }
          resolve(obj);
        } catch {
          reject(new HttpError(400, '请求格式不正确'));
        }
      });
      req.on('error', (err) => {
        if (done) return;
        done = true;
        reject(err);
      });
    });
  }

  function openEventStream(req, res, room, urlObj) {
    const playerId = urlObj.searchParams.get('playerId') || '';
    const player = findPlayer(room, playerId);
    if (!player) {
      sendJson(res, 404, { error: '你不在这个房间里' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write('retry: 2000\n\n');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let set = room.clients.get(playerId);
    if (!set) {
      set = new Set();
      room.clients.set(playerId, set);
    }
    set.add(res);
    player.online = true;
    touch(room);

    // 心跳，顺便清理已断开的连接
    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(': ping\n\n');
      } catch {
        /* close 事件会清理 */
      }
    }, HEARTBEAT_MS);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      if (rooms.get(room.code) !== room) return;
      const current = room.clients.get(playerId);
      if (!current) return;
      current.delete(res);
      if (current.size > 0) return;
      room.clients.delete(playerId);
      const currentPlayer = findPlayer(room, playerId);
      if (!currentPlayer) return;
      currentPlayer.online = false;
      replaceOfflineHost(room, playerId);
      touch(room);
      if (room.status === 'battle' && room.state && !room.state.over) scheduleTurn(room);
      broadcast(room);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    // 新连接 / 重新上线：重设本回合倒计时，并把最新房间状态推给所有人
    if (room.status === 'battle' && room.state && !room.state.over) scheduleTurn(room);
    broadcast(room);
  }

  async function handleApi(req, res, pathname) {
    const method = req.method || 'GET';
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, { ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
    }

    if (pathname === '/api/config' && method === 'GET') {
      return sendJson(res, 200, { publicUrl });
    }

    if (pathname === '/api/rooms' && method === 'POST') {
      const body = await readJson(req);
      const { room, playerId } = createRoom(body.name, body.side);
      return sendJson(res, 201, { playerId, state: publicRoom(room) });
    }

    const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
    if (roomMatch && method === 'GET') {
      const room = rooms.get(normalizeCode(roomMatch[1]));
      if (!room) throw new HttpError(404, '房间不存在或已经关闭');
      return sendJson(res, 200, { state: publicRoom(room) });
    }

    const actionMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/(join|events|seat|start|action|cheer|reopen|leave)$/);
    if (!actionMatch) throw new HttpError(404, '接口不存在');
    const code = normalizeCode(actionMatch[1]);
    const action = actionMatch[2];
    const room = rooms.get(code);
    if (!room) throw new HttpError(404, '房间不存在或已经关闭');

    if (action === 'events') {
      if (method !== 'GET') throw new HttpError(405, '请求方法不支持');
      return openEventStream(req, res, room, new URL(req.url, 'http://localhost'));
    }

    if (method !== 'POST') throw new HttpError(405, '请求方法不支持');
    const body = await readJson(req);

    switch (action) {
      case 'join': {
        const result = joinRoom(room, body);
        broadcast(room);
        return sendJson(res, 200, result);
      }
      case 'seat': {
        const state = seatPlayer(room, body);
        broadcast(room);
        return sendJson(res, 200, { state });
      }
      case 'start': {
        const state = startRoom(room, body);
        return sendJson(res, 200, { state });
      }
      case 'action': {
        const state = actInRoom(room, body);
        return sendJson(res, 200, { ok: true, state });
      }
      case 'cheer': {
        const payload = cheerInRoom(room, body);
        return sendJson(res, 200, { ok: true, cheer: payload });
      }
      case 'reopen': {
        const state = reopenRoom(room, body);
        return sendJson(res, 200, { state });
      }
      case 'leave': {
        const result = leaveRoom(room, body);
        return sendJson(res, 200, result);
      }
      default:
        throw new HttpError(404, '接口不存在');
    }
  }

  async function serveStatic(req, res, pathname) {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }

    let rel;
    try {
      // /play 是构建产物 standalone.html：样式与脚本全部内联，公网隧道下首屏只需一个页面请求
      if (pathname === '/play' || pathname === '/play/') {
        rel = fs.existsSync(path.join(PUBLIC_DIR, 'standalone.html')) ? 'standalone.html' : 'index.html';
      } else {
        rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''));
      }
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const filePath = path.resolve(PUBLIC_DIR, rel);
    if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 · 这口茶没找着');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Accept-Ranges': 'bytes',
    };

    // 支持 HTTP Range：iOS Safari 播放音频时依赖 206 Partial Content
    const range = typeof req.headers.range === 'string' ? req.headers.range : '';
    const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (rangeMatch && (rangeMatch[1] || rangeMatch[2])) {
      let start;
      let end;
      if (rangeMatch[1] === '') {
        const suffixLength = Number(rangeMatch[2]);
        start = Math.max(0, stat.size - suffixLength);
        end = stat.size - 1;
      } else {
        start = Number(rangeMatch[1]);
        end = rangeMatch[2] === '' ? stat.size - 1 : Number(rangeMatch[2]);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, 'Accept-Ranges': 'bytes' });
        res.end();
        return;
      }
      end = Math.min(end, stat.size - 1);
      const rangeHeaders = {
        ...headers,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      };
      res.writeHead(206, rangeHeaders);
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const rangeStream = fs.createReadStream(filePath, { start, end });
      rangeStream.on('error', () => res.destroy());
      rangeStream.pipe(res);
      return;
    }

    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://localhost');
      const pathname = urlObj.pathname;
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname);
      } else {
        await serveStatic(req, res, pathname);
      }
    } catch (err) {
      if (res.writableEnded) return;
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        console.error('[request error]', err);
        sendJson(res, 500, { error: '服务器开小差了，再试一次' });
      }
    }
  });

  // 定期清理过期房间
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const room of [...rooms.values()]) {
      const emptyTooLong = room.clients.size === 0 && now - room.updatedAt > EMPTY_ROOM_TTL_MS;
      const tooOld = now - room.createdAt > ROOM_TTL_MS;
      if (emptyTooLong || tooOld) closeRoom(room);
    }
  }, 5 * 60 * 1000);
  if (typeof sweeper.unref === 'function') sweeper.unref();

  function close() {
    clearInterval(sweeper);
    for (const room of [...rooms.values()]) closeRoom(room);
    try {
      server.close();
    } catch {
      /* ignore */
    }
  }

  server.on('close', () => {
    clearInterval(sweeper);
    for (const room of [...rooms.values()]) {
      if (room.timer) clearTimeout(room.timer);
    }
  });

  return { server, rooms, close };
}

function lanAddresses() {
  const result = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) result.push(net.address);
    }
  }
  return result;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  const host = process.env.HOST || '0.0.0.0';
  const app = createArenaServer();
  const publicUrl = String(process.env.PUBLIC_URL || '').trim();
  app.server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`端口 ${port} 被占用了，换个端口：PORT=4180 node server.mjs`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
  app.server.listen(port, host, () => {
    console.log('');
    console.log('  南北对线局 · 5V5 嘴替联赛 已开麦');
    console.log(`  本机打开   http://localhost:${port}`);
    for (const ip of lanAddresses()) console.log(`  同网段好友  http://${ip}:${port}`);
    if (publicUrl) console.log(`  公网入口   ${publicUrl}`);
    console.log('  按 Ctrl+C 收摊（好友房数据在内存里，重启会清空）');
    console.log('');
  });
  const shutdown = () => {
    app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
