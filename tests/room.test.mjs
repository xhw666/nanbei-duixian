import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createArenaServer } from '../server.mjs';

let app;
let base;
let roomCode;
let hostId;
let guestId;
let guestState;

async function call(path, { method = 'GET', body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

async function waitFor(fn, timeout = 2500, interval = 25) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`waitFor timed out; last=${JSON.stringify(last)}`);
}

before(async () => {
  app = createArenaServer({ aiMs: 25, turnMs: 900, aiJitterMs: 0, rng: () => 0.5 });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  app.close();
  await new Promise((r) => setTimeout(r, 60));
});

test('健康检查与首页静态资源', async () => {
  const health = await call('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const config = await call('/api/config');
  assert.equal(config.status, 200);
  assert.equal(config.data.publicUrl, '');

  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  const html = await home.text();
  assert.match(html, /南北对线局/);

  const play = await fetch(base + '/play');
  assert.equal(play.status, 200);
  const playHtml = await play.text();
  assert.match(playHtml, /id="app"/);
  assert.equal(playHtml.includes('src="/js/app.js"'), false, '/play 应为单文件内联版本');
  assert.equal(playHtml.includes('href="/css/styles.css"'), false, '/play 应内联样式');

  const song = await fetch(base + '/audio/gd-team.mp3', { headers: { Range: 'bytes=0-99' } });
  assert.equal(song.status, 206);
  assert.match(song.headers.get('content-type'), /audio\/mpeg/);
  assert.match(song.headers.get('content-range'), /^bytes 0-99\/\d+$/);
  assert.equal((await song.arrayBuffer()).byteLength, 100);

  const dbSong = await fetch(base + '/audio/db-team.mp3');
  assert.equal(dbSong.status, 200);
  assert.match(dbSong.headers.get('content-type'), /audio\/mpeg/);
  assert.equal(dbSong.headers.get('accept-ranges'), 'bytes');
  assert.ok(Number(dbSong.headers.get('content-length')) > 200000);
  await dbSong.arrayBuffer();

  const traversal = await fetch(base + '/..%2Fserver.mjs');
  assert.equal(traversal.status, 403);
});

test('创建房间：房主自动坐上指定阵营 0 号位并选到嘴替', async () => {
  const res = await call('/api/rooms', { method: 'POST', body: { name: '阿广', side: 'gd' } });
  assert.equal(res.status, 201);
  roomCode = res.data.state.code;
  hostId = res.data.playerId;
  guestState = res.data.state;

  assert.match(roomCode, /^[A-Z]{4}$/);
  assert.equal(guestState.status, 'lobby');
  assert.equal(guestState.hostId, hostId);
  assert.equal(guestState.players.length, 1);
  assert.equal(guestState.players[0].side, 'gd');
  assert.equal(guestState.players[0].seat, 0);
  assert.equal(guestState.players[0].isHost, true);
  assert.equal(guestState.seats.gd[0].playerId, hostId);
  assert.equal(guestState.seats.gd[0].heroId, 'slipper');
  assert.equal(guestState.battle, null);
});

test('好友加入自动补到人少的一边；入座、换座、换将生效', async () => {
  const res = await call(`/api/rooms/${roomCode}/join`, {
    method: 'POST',
    body: { name: '<b>翠花</b>超长名字超长名字超长名字' },
  });
  assert.equal(res.status, 200);
  guestId = res.data.playerId;
  guestState = res.data.state;

  const guest = guestState.players.find((p) => p.id === guestId);
  assert.equal(guest.side, 'db');
  assert.equal(guest.seat, 0);
  assert.equal(guest.name.length <= 12, true);
  assert.equal(guest.name.includes('<'), false);
  assert.ok(guestState.seats.db[0].heroId);

  // 换到东北队 4 号位，并换成大花袄翠花
  const moved = await call(`/api/rooms/${roomCode}/seat`, {
    method: 'POST',
    body: { playerId: guestId, side: 'db', seat: 4, heroId: 'cuihua' },
  });
  assert.equal(moved.status, 200);
  guestState = moved.data.state;
  assert.equal(guestState.seats.db[0], null);
  assert.equal(guestState.seats.db[4].playerId, guestId);
  assert.equal(guestState.seats.db[4].heroId, 'cuihua');

  // 已经有人坐的位置不能再坐
  const occupied = await call(`/api/rooms/${roomCode}/seat`, {
    method: 'POST',
    body: { playerId: guestId, side: 'gd', seat: 0 },
  });
  assert.equal(occupied.status, 409);

  // 跨阵营的嘴替不能选
  const wrongHero = await call(`/api/rooms/${roomCode}/seat`, {
    method: 'POST',
    body: { playerId: guestId, side: 'db', seat: 4, heroId: 'slipper' },
  });
  assert.equal(wrongHero.status, 400);
  // 失败的请求不应让玩家丢掉座位
  const afterFail = await call(`/api/rooms/${roomCode}`);
  assert.equal(afterFail.data.state.seats.db[4].playerId, guestId);
});

test('重新连接（带 playerId join）不会重复创建玩家', async () => {
  const res = await call(`/api/rooms/${roomCode}/join`, {
    method: 'POST',
    body: { playerId: guestId, name: '翠花' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.playerId, guestId);
  assert.equal(res.data.state.players.length, 2);
  guestState = res.data.state;
});

test('只有房主能开局；开局后空位由 AI 补齐且不能重新入座', async () => {
  const denied = await call(`/api/rooms/${roomCode}/start`, {
    method: 'POST',
    body: { playerId: guestId },
  });
  assert.equal(denied.status, 403);

  const started = await call(`/api/rooms/${roomCode}/start`, {
    method: 'POST',
    body: { playerId: hostId },
  });
  assert.equal(started.status, 200);
  const state = started.data.state;
  assert.equal(state.status, 'battle');
  assert.ok(state.battle);
  assert.equal(Object.keys(state.battle.fighters).length, 10);
  assert.equal(state.battle.fighters['gd-0'].heroId, 'slipper');
  assert.equal(state.battle.fighters['db-4'].heroId, 'cuihua');
  const gdHeroes = new Set(['gd-0', 'gd-1', 'gd-2', 'gd-3', 'gd-4'].map((uid) => state.battle.fighters[uid].heroId));
  const dbHeroes = new Set(['db-0', 'db-1', 'db-2', 'db-3', 'db-4'].map((uid) => state.battle.fighters[uid].heroId));
  assert.equal(gdHeroes.size, 5);
  assert.equal(dbHeroes.size, 5);
  assert.equal(state.battle.turn, 'gd');
  assert.ok(state.turnDeadline > Date.now());

  const lateSeat = await call(`/api/rooms/${roomCode}/seat`, {
    method: 'POST',
    body: { playerId: guestId, side: 'gd', seat: 1 },
  });
  assert.equal(lateSeat.status, 409);
});

test('回合权限：不是当前开麦角色不能出招；轮到的人可出招并可自填台词', async () => {
  const denied = await call(`/api/rooms/${roomCode}/action`, {
    method: 'POST',
    body: { playerId: guestId, actionId: 'normal', targetUid: 'gd-0' },
  });
  assert.equal(denied.status, 409);

  const invalid = await call(`/api/rooms/${roomCode}/action`, {
    method: 'POST',
    body: { playerId: hostId, actionId: 'ult', targetUid: 'db-0' },
  });
  assert.equal(invalid.status, 400);

  const acted = await call(`/api/rooms/${roomCode}/action`, {
    method: 'POST',
    body: {
      playerId: hostId,
      actionId: 'yin',
      targetUid: 'db-0',
      line: '后生仔，呢个月房租交咗未啊？',
    },
  });
  assert.equal(acted.status, 200);
  const state = acted.data.state;
  assert.equal(state.battle.turnCount, 1);
  assert.equal(state.battle.turn, 'db');
  assert.equal(state.battle.lastEvent.custom, true);
  assert.equal(state.battle.lastEvent.text, '后生仔，呢个月房租交咗未啊？');
  assert.equal(state.battle.lastEvent.tiltApplied, true);
  assert.equal(state.battle.fighters['gd-0'].energy, 52);
  assert.equal(state.battle.fighters['db-0'].tilt, 1);
});

test('AI 座位自动出招，轮回到真人时停下等待', async () => {
  const state = await waitFor(async () => {
    const res = await call(`/api/rooms/${roomCode}`);
    const s = res.data.state;
    if (s.battle.turn === 'gd' && s.battle.turnCount >= 2) return s;
    return null;
  }, 3000, 20);
  assert.equal(state.battle.turn, 'gd');
  assert.ok(state.battle.turnCount >= 2);
  assert.equal(state.seats.gd[0].playerId, hostId);
});

test('对局进行中新加入的朋友先坐观战席，不占用 AI 座位', async () => {
  const before = await call(`/api/rooms/${roomCode}`);
  const res = await call(`/api/rooms/${roomCode}/join`, {
    method: 'POST',
    body: { name: '路过嘴替' },
  });
  assert.equal(res.status, 200);
  const newcomer = res.data.state.players.find((p) => p.id === res.data.playerId);
  assert.equal(newcomer.side, null);
  assert.equal(newcomer.seat, null);
  assert.deepEqual(res.data.state.seats, before.data.state.seats);
  const left = await call(`/api/rooms/${roomCode}/leave`, {
    method: 'POST',
    body: { playerId: res.data.playerId },
  });
  assert.equal(left.status, 200);
});

test('帮腔白名单与频率限制', async () => {
  const bad = await call(`/api/rooms/${roomCode}/cheer`, {
    method: 'POST',
    body: { playerId: guestId, text: '<script>alert(1)</script>' },
  });
  assert.equal(bad.status, 400);

  const good = await call(`/api/rooms/${roomCode}/cheer`, {
    method: 'POST',
    body: { playerId: guestId, text: '整挺好' },
  });
  assert.equal(good.status, 200);
  assert.equal(good.data.cheer.name, '翠花');
  assert.equal(good.data.cheer.side, 'db');

  const again = await call(`/api/rooms/${roomCode}/cheer`, {
    method: 'POST',
    body: { playerId: guestId, text: '整挺好' },
  });
  assert.equal(again.status, 429);
});

test('SSE 连接收到 room 快照', async () => {
  const controller = new AbortController();
  const res = await fetch(
    `${base}/api/rooms/${roomCode}/events?playerId=${encodeURIComponent(hostId)}`,
    { signal: controller.signal },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const start = Date.now();
  while (!buffer.includes('event: room') && Date.now() - start < 1500) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  assert.ok(buffer.includes('event: room'), buffer.slice(0, 200));
  assert.ok(buffer.includes('"code":"' + roomCode + '"'));
  controller.abort();
  await new Promise((r) => setTimeout(r, 80));
});

test('未结束不能重开；离开房间会清空座位并转移房主', async () => {
  const current = await call(`/api/rooms/${roomCode}`);
  assert.equal(current.data.state.status, 'battle');
  const reopen = await call(`/api/rooms/${roomCode}/reopen`, {
    method: 'POST',
    body: { playerId: current.data.state.hostId },
  });
  assert.equal(reopen.status, 409);

  const guestLeave = await call(`/api/rooms/${roomCode}/leave`, {
    method: 'POST',
    body: { playerId: guestId },
  });
  assert.equal(guestLeave.status, 200);
  const afterGuest = await call(`/api/rooms/${roomCode}`);
  assert.equal(afterGuest.data.state.players.length, 1);
  assert.equal(afterGuest.data.state.seats.db[4], null);

  const hostLeave = await call(`/api/rooms/${roomCode}/leave`, {
    method: 'POST',
    body: { playerId: hostId },
  });
  assert.equal(hostLeave.status, 200);
  const gone = await call(`/api/rooms/${roomCode}`);
  assert.equal(gone.status, 404);
});

test('房间不存在时接口返回 404 与可读错误', async () => {
  const res = await call('/api/rooms/ZZZZ');
  assert.equal(res.status, 404);
  assert.match(res.data.error, /不存在|关闭/);
});

test('快速完整对局：超时自动代打直到结束，房主可重开并保留原班人马', async () => {
  // rng 固定成 0.9：AI 不频繁喝茶防守，对局结束得更快，测试更稳定
  const publicUrl = 'https://demo.example.com/?serveo-skip-browser-warning=true';
  const fast = createArenaServer({
    aiMs: 5,
    turnMs: 25,
    aiJitterMs: 0,
    rng: () => 0.9,
    publicUrl,
  });
  await new Promise((resolve) => fast.server.listen(0, '127.0.0.1', resolve));
  const fastBase = `http://127.0.0.1:${fast.server.address().port}`;
  const post = async (path, body) => {
    const res = await fetch(fastBase + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    const config = await fetch(`${fastBase}/api/config`).then((res) => res.json());
    assert.equal(config.publicUrl, publicUrl);

    const created = await post('/api/rooms', { name: '快嘴', side: 'gd' });
    assert.equal(created.status, 201);
    const code = created.data.state.code;
    const playerId = created.data.playerId;

    const started = await post(`/api/rooms/${code}/start`, { playerId });
    assert.equal(started.status, 200);
    assert.equal(started.data.state.status, 'battle');

    const ended = await waitFor(async () => {
      const res = await fetch(`${fastBase}/api/rooms/${code}`);
      const data = await res.json();
      return data.state.status === 'ended' ? data.state : null;
    }, 12000, 25);
    assert.equal(ended.battle.over, true);
    assert.ok(['gd', 'db'].includes(ended.battle.winner));
    assert.equal(ended.turnDeadline, null);
    assert.ok(ended.battle.turnCount > 5);

    const denied = await post(`/api/rooms/${code}/reopen`, { playerId: 'stranger' });
    assert.equal(denied.status, 403);

    const reopened = await post(`/api/rooms/${code}/reopen`, { playerId });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.data.state.status, 'lobby');
    assert.equal(reopened.data.state.battle, null);
    assert.equal(reopened.data.state.seats.gd[0].playerId, playerId);
    assert.equal(reopened.data.state.seats.gd[0].heroId, 'slipper');

    const restarted = await post(`/api/rooms/${code}/start`, { playerId });
    assert.equal(restarted.status, 200);
    assert.equal(restarted.data.state.status, 'battle');
    assert.equal(restarted.data.state.battle.turnCount, 0);
    assert.equal(restarted.data.state.battle.fighters['gd-0'].heroId, 'slipper');
  } finally {
    fast.close();
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
});
