// 南北对线局 · 前端应用（无框架、无构建、原生 ES Modules）
import {
  SIDES,
  HEROES,
  ACTIONS,
  ACTION_MAP,
  ROLE_INFO,
  CHEERS,
  rosterFor,
  getHero,
  otherSide,
} from './data.js';
import {
  createBattle,
  applyAction,
  chooseAiAction,
  activeUid,
  aliveUids,
  getActiveFighter,
  getMvp,
  totalDamage,
} from './engine.js';

const app = document.getElementById('app');
const modalRoot = document.getElementById('modalRoot');
const toastRoot = document.getElementById('toastRoot');
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const STAT_ROWS = [
  ['speed', '嘴速'],
  ['aura', '气场'],
  ['wit', '接梗'],
];
const NAME_IDEAS = {
  gd: ['肠粉守护者', '拖鞋战神', '早茶观察员', '凉茶续命人', '包租公预备役', '得闲饮茶', '靓仔本仔', '回南天受害者'],
  db: ['烧烤摊编外', '大花袄代言人', '冻梨刺客', '铁锅炖爱好者', '屯里嘴替', '澡堂常驻嘉宾', '整挺好', '老铁没毛病'],
};
const CONFETTI_COLORS = ['#0f766e', '#dd482d', '#ffd447', '#ff8fa3', '#45a98f', '#fffaf0'];
const ROOM_LEAVE_TEXT = '退出后你的位置会交给 AI 代打，确定退出房间？';

const state = {
  screen: 'home',
  context: 'solo',
  mode: localStorage.getItem('nb_mode') === 'room' ? 'room' : 'solo',
  sound: localStorage.getItem('nb_sound') !== 'off',
  publicUrl: '',
  teamMusic: {
    audio: null,
    side: null,
    blockedNotified: false,
  },
  modal: null,
  creating: false,
  single: {
    side: null,
    lineup: [],
    lineups: null,
    battle: null,
    aiTimer: null,
  },
  room: {
    code: null,
    playerId: null,
    room: null,
    es: null,
    connected: false,
    errors: 0,
    checking: false,
    lastEventId: 0,
    resultAnnounced: false,
    pending: false,
    leaving: false,
    startedByMe: null,
  },
  ui: {
    actionId: 'normal',
    targetUid: null,
    line: '',
    busy: false,
    lastTurnKey: '',
    lastAnimatedEvent: 0,
  },
};

/* ───────────────────────── 小工具 ───────────────────────── */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESC[ch]);
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function cleanName(value) {
  return Array.from(String(value ?? '').replace(/\s+/g, ' ').trim()).slice(0, 12).join('');
}

function cleanCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}

function storedName() {
  return cleanName(localStorage.getItem('nb_name') || '');
}

function suggestedName(side = 'gd') {
  return storedName() || pick(NAME_IDEAS[side] || NAME_IDEAS.gd);
}

function roomTokenKey(code) {
  return `nb_room_${code}`;
}

function roleLabel(role) {
  return ROLE_INFO[role]?.label || role;
}

function roleDesc(role) {
  return ROLE_INFO[role]?.desc || '';
}

function inviteURL(code) {
  const base = publicBase();
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}room=${encodeURIComponent(code)}`;
}

function publicBase() {
  return state.publicUrl || location.origin;
}

function isLocalOrigin() {
  const host = location.hostname;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host)
  );
}

function toast(text, kind = '') {
  const node = document.createElement('div');
  node.className = `toast${kind ? ` ${kind}` : ''}`;
  node.textContent = text;
  toastRoot.appendChild(node);
  while (toastRoot.children.length > 3) toastRoot.firstElementChild.remove();
  setTimeout(() => node.remove(), 2800);
}

function scrollToTop() {
  // CSS 里 html 设了 scroll-behavior: smooth；换屏时用 behavior:'instant' 跳过动画。
  // 手机浏览器还会在 innerHTML 替换后做滚动锚定，下一帧和 60ms 后再各校准一次。
  const jump = () => {
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    } catch {
      /* 很老的浏览器不认识 instant，下面直接改 scrollTop 兜底 */
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  };
  jump();
  requestAnimationFrame(() => {
    jump();
    setTimeout(jump, 60);
  });
}

/* ───────────────────────── 音效（WebAudio 即时合成） ───────────────────────── */

let audioCtx = null;

function tone(ctx, freq, start, dur, type = 'sine', gain = 0.03) {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.exponentialRampToValueAtTime(gain, start + 0.012);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + dur + 0.03);
}

function playSound(kind) {
  if (!state.sound) return;
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime + 0.012;
    const seq = (notes, step, dur, type, gain) =>
      notes.forEach((freq, i) => tone(audioCtx, freq, t + i * step, dur, type, gain));

    switch (kind) {
      case 'tick':
        tone(audioCtx, 620, t, 0.045, 'triangle', 0.018);
        break;
      case 'click':
        tone(audioCtx, 380, t, 0.055, 'triangle', 0.024);
        break;
      case 'hit':
        tone(audioCtx, 170, t, 0.09, 'square', 0.028);
        tone(audioCtx, 110, t + 0.025, 0.11, 'sawtooth', 0.02);
        break;
      case 'heavy':
        tone(audioCtx, 130, t, 0.16, 'sine', 0.045);
        tone(audioCtx, 240, t + 0.02, 0.09, 'square', 0.02);
        break;
      case 'ult':
        seq([330, 440, 554, 660, 880], 0.065, 0.12, 'triangle', 0.035);
        tone(audioCtx, 110, t + 0.02, 0.22, 'sine', 0.045);
        break;
      case 'heal':
        seq([520, 660, 784], 0.085, 0.13, 'sine', 0.03);
        break;
      case 'start':
        seq([392, 523, 659], 0.08, 0.12, 'triangle', 0.03);
        break;
      case 'win':
        seq([523, 659, 784, 1046, 1318], 0.1, 0.18, 'triangle', 0.04);
        break;
      case 'lose':
        seq([392, 330, 277, 220], 0.15, 0.22, 'sine', 0.035);
        break;
      case 'cheer':
        tone(audioCtx, 784, t, 0.06, 'triangle', 0.02);
        tone(audioCtx, 1046, t + 0.06, 0.08, 'triangle', 0.018);
        break;
      default:
        break;
    }
  } catch {
    /* 音效失败就静音，不影响任何流程 */
  }
}

function eventSound(ev) {
  if (!ev) return 'click';
  if (ev.actionId === 'ult') return 'ult';
  if (ev.actionId === 'guard') return 'heal';
  if (ev.crit || ev.killed) return 'heavy';
  return 'hit';
}

function reflectSoundButtons() {
  for (const btn of $$('[data-action="toggle-sound"]', app)) {
    btn.setAttribute('aria-pressed', String(state.sound));
    btn.textContent = state.sound ? '♪ 音效 开' : '♪ 音效 关';
  }
}

function toggleSound() {
  state.sound = !state.sound;
  localStorage.setItem('nb_sound', state.sound ? 'on' : 'off');
  reflectSoundButtons();
  if (!state.sound) {
    stopTeamSong();
  } else {
    updateTeamSongButtons();
  }
  if (state.sound) playSound('click');
}

/* ───────────────────────── 队歌（入场 BGM） ───────────────────────── */

const TEAM_SONG_SRC = { gd: '/audio/gd-team.mp3', db: '/audio/db-team.mp3' };

function getTeamAudio() {
  if (!state.teamMusic.audio) {
    const audio = new Audio();
    audio.preload = 'auto';
    audio.loop = false;
    audio.volume = 0.62;
    const sync = () => updateTeamSongButtons();
    audio.addEventListener('play', sync);
    audio.addEventListener('pause', sync);
    audio.addEventListener('ended', sync);
    state.teamMusic.audio = audio;
  }
  return state.teamMusic.audio;
}

function currentTeamSide() {
  if (state.context === 'room') {
    if (state.screen !== 'lobby' && state.screen !== 'battle') return null;
    const me = state.room.room?.players?.find((p) => p.id === state.room.playerId);
    return me?.side === 'gd' || me?.side === 'db' ? me.side : null;
  }
  if (state.screen === 'draft' || state.screen === 'battle') {
    return state.single.side === 'gd' || state.single.side === 'db' ? state.single.side : null;
  }
  return null;
}

function ensureTeamSongSource(side) {
  const audio = getTeamAudio();
  const wanted = new URL(TEAM_SONG_SRC[side], location.href).href;
  if (audio.src !== wanted) {
    audio.pause();
    audio.src = TEAM_SONG_SRC[side];
    audio.load();
    state.teamMusic.side = side;
    state.teamMusic.blockedNotified = false;
  }
  return audio;
}

function playTeamSong(side, { restart = true, notify = true } = {}) {
  if (side !== 'gd' && side !== 'db') return;
  if (!state.sound) return;
  const audio = ensureTeamSongSource(side);
  if (restart) {
    try {
      audio.currentTime = 0;
    } catch {
      /* 音频还没加载出时长时忽略 */
    }
  }
  let promise;
  try {
    promise = audio.play();
  } catch {
    promise = null;
  }
  if (promise && typeof promise.catch === 'function') {
    promise.catch((err) => {
      updateTeamSongButtons();
      if (!notify || state.teamMusic.blockedNotified) return;
      state.teamMusic.blockedNotified = true;
      if (err && err.name === 'NotAllowedError') {
        toast('浏览器拦了一下自动播放，点一下场上的“队歌”按钮就能听。', 'info');
      } else {
        toast('队歌没加载出来，点一下“队歌”按钮再试一次。', 'error');
      }
    });
  }
  updateTeamSongButtons();
}

function stopTeamSong() {
  const audio = state.teamMusic.audio;
  if (!audio) return;
  audio.pause();
  try {
    audio.currentTime = 0;
  } catch {
    /* ignore */
  }
  updateTeamSongButtons();
}

function toggleTeamSong() {
  const side = currentTeamSide();
  if (!side) return;
  if (!state.sound) {
    state.sound = true;
    localStorage.setItem('nb_sound', 'on');
    reflectSoundButtons();
    playSound('click');
  }
  const audio = ensureTeamSongSource(side);
  if (!audio.paused) {
    audio.pause();
    updateTeamSongButtons();
    return;
  }
  const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
  if (audio.ended || (dur > 0 && audio.currentTime >= dur - 0.05)) {
    try {
      audio.currentTime = 0;
    } catch {
      /* ignore */
    }
  }
  let promise;
  try {
    promise = audio.play();
  } catch {
    promise = null;
  }
  if (promise && typeof promise.catch === 'function') {
    promise.catch(() => {
      toast('队歌没加载出来，检查一下网络再点一次。', 'error');
      updateTeamSongButtons();
    });
  }
  updateTeamSongButtons();
}

function updateTeamSongButtons() {
  const side = currentTeamSide();
  const audio = state.teamMusic.audio;
  const playing = Boolean(side && audio && !audio.paused && !audio.ended && state.teamMusic.side === side);
  const teamName = side ? SIDES[side].name : '';
  for (const btn of $$('.team-song-btn', app)) {
    btn.classList.toggle('playing', playing);
    btn.setAttribute('aria-pressed', String(playing));
    if (side) {
      btn.setAttribute('aria-label', playing ? `暂停${teamName}队歌` : `播放${teamName}队歌`);
      btn.title = playing ? '暂停队歌' : `播放${teamName}队歌`;
      const label = btn.querySelector('.song-label');
      if (label) label.textContent = `${teamName}队歌`;
    }
  }
}

function teamSongButtonHTML(side, extraClass = 'chip-btn') {
  if (side !== 'gd' && side !== 'db') return '';
  const teamName = SIDES[side].name;
  return `<button class="team-song-btn ${extraClass}" type="button" data-action="toggle-team-song" aria-label="播放${teamName}队歌" aria-pressed="false" title="播放${teamName}队歌"><span class="song-note" aria-hidden="true">♪</span> <span class="song-label">${teamName}队歌</span></button>`;
}

/* ───────────────────────── 通用组件：品牌、顶栏、弹窗 ───────────────────────── */

function brandInner() {
  return `<span class="brand-mark" aria-hidden="true">南北</span><span class="brand-text"><span>南北对线局</span><small>5V5 嘴替联赛</small></span>`;
}

function topbarHTML({ brandAction = null, extra = '' } = {}) {
  const brand = brandAction
    ? `<button class="brand" type="button" data-action="${brandAction}" aria-label="回到首页">${brandInner()}</button>`
    : `<div class="brand">${brandInner()}</div>`;
  return `<header class="topbar">
    ${brand}
    <div class="top-actions">
      ${extra}
      <button class="chip-btn" type="button" data-action="open-rules">玩法</button>
      <button class="chip-btn" type="button" data-action="toggle-sound" aria-pressed="${state.sound}">${state.sound ? '♪ 音效 开' : '♪ 音效 关'}</button>
    </div>
  </header>`;
}

function showModalShell(inner) {
  modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>${inner}</div>`;
  document.body.classList.add('modal-open');
}

function finishModal(value = null) {
  const modal = state.modal;
  state.modal = null;
  modalRoot.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (modal?.resolve) modal.resolve(value);
}

function openRulesModal() {
  state.modal = { type: 'rules', resolve: null };
  showModalShell(`<div class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="rulesTitle">
    <span class="modal-kicker">开麦说明书</span>
    <h2 id="rulesTitle">5V5 怎么唠？</h2>
    <p class="modal-desc">两队各 5 位嘴替，按 1～5 号位依次上场。把对面五个人的“气势”打到 0，就拿下这一局。</p>
    <div class="rules-list">
      ${ACTIONS.map((a) => `<div class="rule-item"><span class="rule-icon" aria-hidden="true">${a.icon}</span><div class="rule-text"><b>${a.name}</b><span>${a.desc}</span></div></div>`).join('')}
    </div>
    <p class="rules-note"><b>友情提示：</b>只玩地域文化梗，不搞地域黑，不上升真人。开麦可以脑洞大开，但别真往心里去——输了就饮茶，赢了就整烧烤。好友房里还可以给队友“帮腔”，每人每 0.8 秒限一句。<br /><br /><b>入场队歌：</b>广东队——《广东仔集合啰》原声片段（抖音 @鑫楷吖【涨粉中 求关注】）；东北队——《半生半醉半愚昧（废废已废废）》片段（抖音 @九道门·DJ鬼鬼于航）。进入阵营 / 开局时会自动播放一次，点场上的“队歌”按钮可以重播或暂停。</p>
    <div class="modal-actions"><button class="btn-primary" type="button" data-action="close-modal">知道了，开麦去</button></div>
  </div>`);
  requestAnimationFrame(() => $('[data-action="close-modal"]', modalRoot)?.focus());
}

function openNameModal({ title, desc, initial, confirmLabel, side }) {
  return new Promise((resolve) => {
    state.modal = { type: 'name', resolve };
    showModalShell(`<form class="modal" id="nameForm" novalidate role="dialog" aria-modal="true" aria-labelledby="nameTitle">
      <span class="modal-kicker">${side === 'db' ? '关东大花队' : '岭南拖鞋军'} · 房主</span>
      <h2 id="nameTitle">${esc(title)}</h2>
      <p class="modal-desc">${esc(desc)}</p>
      <label class="field" for="nameInput">
        <span class="field-label">你的嘴替名号 <small>最多 12 个字</small></span>
        <input class="text-input" id="nameInput" name="name" type="text" maxlength="12" autocomplete="nickname" placeholder="比如：得闲饮茶" value="${esc(initial)}" />
      </label>
      <div class="modal-actions">
        <button class="btn-ghost" type="button" data-action="close-modal">再想想</button>
        <button class="btn-primary" type="submit">${esc(confirmLabel)}</button>
      </div>
    </form>`);
    const input = $('#nameInput', modalRoot);
    const form = $('#nameForm', modalRoot);
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = cleanName(input.value) || suggestedName(side);
      localStorage.setItem('nb_name', name);
      finishModal(name);
    });
  });
}

function openJoinModal(prefillCode = '') {
  return new Promise((resolve) => {
    state.modal = { type: 'join', resolve };
    const initialCode = cleanCode(prefillCode);
    const initialName = storedName() || suggestedName(Math.random() < 0.5 ? 'gd' : 'db');
    showModalShell(`<form class="modal" id="joinForm" novalidate role="dialog" aria-modal="true" aria-labelledby="joinTitle">
      <span class="modal-kicker">好友房 · 插队上车</span>
      <h2 id="joinTitle">进房开麦</h2>
      <p class="modal-desc">输入朋友甩给你的 4 位房号；开局前有空位会自动入座，已开局就先坐观战席，下一局再下场。</p>
      <label class="field" for="joinCode">
        <span class="field-label">房间口令 <small>4 位字母</small></span>
        <input class="text-input code-input" id="joinCode" name="code" type="text" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" placeholder="例如 KPLM" value="${esc(initialCode)}" />
      </label>
      <label class="field" for="joinName">
        <span class="field-label">你的名号 <small>最多 12 个字</small></span>
        <input class="text-input" id="joinName" name="name" type="text" maxlength="12" autocomplete="nickname" placeholder="比如：烧烤摊编外" value="${esc(initialName)}" />
      </label>
      <p class="form-error" id="joinError" role="alert"></p>
      <div class="modal-actions">
        <button class="btn-ghost" type="button" data-action="close-modal">先不加入</button>
        <button class="btn-primary" id="joinSubmit" type="submit">进房开麦</button>
      </div>
    </form>`);
    const codeInput = $('#joinCode', modalRoot);
    const nameInput = $('#joinName', modalRoot);
    const errorEl = $('#joinError', modalRoot);
    const form = $('#joinForm', modalRoot);

    codeInput.addEventListener('input', () => {
      const next = cleanCode(codeInput.value);
      if (codeInput.value !== next) codeInput.value = next;
    });

    requestAnimationFrame(() => {
      if (initialCode) {
        nameInput.focus();
        nameInput.select();
      } else {
        codeInput.focus();
      }
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const code = cleanCode(codeInput.value);
      const name = cleanName(nameInput.value) || '匿名嘴替';
      if (code.length !== 4) {
        errorEl.textContent = '房号是 4 位字母，再核对一下？';
        codeInput.focus();
        return;
      }
      const submit = $('#joinSubmit', modalRoot);
      errorEl.textContent = '';
      if (submit) {
        submit.disabled = true;
        submit.textContent = '正在进房…';
      }
      try {
        localStorage.setItem('nb_name', name);
        await joinRoom(code, name);
        finishModal(true);
      } catch (err) {
        if (submit) {
          submit.disabled = false;
          submit.textContent = '进房开麦';
        }
        if (errorEl) errorEl.textContent = err.message || '进房失败，再试一次';
      }
    });
  });
}

/* ───────────────────────── 首页 ───────────────────────── */

function tickerHTML() {
  const bits = ['只动嘴，不动手', '输了请饮茶', '赢了整烧烤', '广东 VS 东北', '5V5 嘴替联赛', '得闲饮茶', '整两句就完了'];
  const group = `<div class="ticker-group">${bits.map((b) => `<span>${b}</span>`).join('<b>✦</b>')}</div>`;
  return `<div class="ticker" aria-hidden="true"><div class="ticker-track">${group}${group}</div></div>`;
}

function sideCardHTML(side) {
  const info = SIDES[side];
  const starters = rosterFor(side).slice(0, 5);
  const isRoom = state.mode === 'room';
  return `<article class="side-card side-${side}">
    <span class="side-ghost" aria-hidden="true">${info.ghost}</span>
    <div class="side-top">
      <span class="side-label">${info.name}阵营</span>
      <span class="side-eng">${info.english}</span>
    </div>
    <h2>${info.teamName}</h2>
    <p class="side-slogan">“${info.slogan}”</p>
    <div class="side-roster" aria-label="${info.teamName}推荐首发">
      ${starters.map((h) => `<span class="mini-avatar" title="${esc(h.name)} · ${roleLabel(h.role)}">${h.emoji}</span>`).join('')}
      <span class="roster-more">+3 替补</span>
    </div>
    <p class="side-blurb">${info.blurb}</p>
    <div class="side-stats">
      ${STAT_ROWS.map(([key, label]) => `<span class="stat-chip">${label} <b>${info.avg[key]}</b></span>`).join('')}
      <span class="stat-chip">${info.style}</span>
    </div>
    <div class="side-bottom">
      <div class="side-power"><span>平均嘴速</span><b>${info.avg.speed}</b></div>
      <button class="btn-side" type="button" data-action="${isRoom ? 'create-room' : 'choose-side'}" data-side="${side}">
        ${isRoom ? `开${info.name}好友房` : `代表${info.name}出战`}<span class="arrow" aria-hidden="true">→</span>
      </button>
    </div>
  </article>`;
}

function howHTML() {
  return `<section class="how" aria-labelledby="howTitle">
    <div class="how-head">
      <h2 id="howTitle">三步开麦，五五开唠</h2>
      <span>不拼手速拼嘴替 · 一局约 3 分钟</span>
    </div>
    <div class="how-grid">
      <div class="how-card">
        <span class="how-num">01</span>
        <h3>选边站队</h3>
        <p>领岭南拖鞋军还是关东大花队？选完还能在好友房里换边、换座、换嘴替。</p>
      </div>
      <div class="how-card">
        <span class="how-num">02</span>
        <h3>点将五人</h3>
        <p>从 8 位嘴替里挑 5 位首发。输出、坦克、续航、控场、刺客，阵容搭配有讲究。</p>
      </div>
      <div class="how-card">
        <span class="how-num">03</span>
        <h3>轮流开麦</h3>
        <p>贴脸开大、阴阳怪气、接梗回血、攒满能量放嘴替必杀。也能自己写一句台词，系统帮你打分出招。</p>
      </div>
    </div>
    <div class="fairness">
      <span aria-hidden="true">🤝</span>
      <div><b>先说好：</b>这里只玩凉茶、收租、烧烤、澡堂这类地域文化梗，不搞地域黑，不上升真人。对线归对线，下线还是老铁；输了请饮茶，赢了整烧烤。</div>
    </div>
  </section>`;
}

function homePageHTML() {
  const roomMode = state.mode === 'room';
  return `<div class="page home-page">
    ${topbarHTML({ extra: '<button class="chip-btn accent" type="button" data-action="open-join">加入好友房</button>' })}
    ${tickerHTML()}
    <main class="home">
      <section class="hero-head">
        <div class="eyebrow">5V5 嘴替联赛 <span>·</span> 只动嘴，不动手</div>
        <h1 class="hero-title"><span class="title-nan">南北</span><span class="title-dui">对线</span><span class="title-ju">局</span></h1>
        <p class="hero-sub">广东人 VS 东北人，各带五张<b>嘴替</b>。不用真吵，选好阵容轮流开麦，看谁先把对方聊到<b>“收声”</b>。</p>
      </section>

      <section class="mode-wrap" aria-label="开麦方式">
        <div class="mode-switch" role="group" aria-label="选择开麦方式">
          <button class="mode-btn${roomMode ? '' : ' active'}" type="button" data-action="set-mode" data-mode="solo" aria-pressed="${!roomMode}">单机开麦</button>
          <button class="mode-btn${roomMode ? ' active' : ''}" type="button" data-action="set-mode" data-mode="room" aria-pressed="${roomMode}"><span class="dot" aria-hidden="true"></span>好友房 5V5</button>
        </div>
        <p class="mode-help">${roomMode ? '好友开房 · 把链接甩给朋友，最多 10 人真 5V5，空位 AI 自动补。' : '单机开麦 · 你控全队，AI 对手秒接招；适合先练练嘴。'}</p>
      </section>

      <section class="versus" aria-label="选择阵营">
        ${sideCardHTML('gd')}
        <div class="vs-badge" aria-hidden="true"><b>VS</b><small>5 V 5</small></div>
        ${sideCardHTML('db')}
      </section>

      <p class="microcopy">
        <span><i></i>无需注册</span>
        <span><i></i>${roomMode ? '好友房链接即开' : '3 分钟一局'}</span>
        <span><i></i>手机也能玩</span>
        <span><i></i>输了不真急眼</span>
      </p>
    </main>
    ${howHTML()}
    <footer class="site-foot">
      <span><b>南北对线局</b> · 5V5 嘴替联赛</span>
      <span>纯属娱乐 · 虚构角色 · 只玩文化梗，不地域黑</span>
    </footer>
  </div>`;
}

function renderHome() {
  state.screen = 'home';
  state.context = 'solo';
  stopTeamSong();
  document.title = '南北对线局 · 5V5 嘴替联赛';
  app.innerHTML = homePageHTML();
}

/* ───────────────────────── 点将台 ───────────────────────── */

function createSoloBattle() {
  const side = state.single.side;
  if (side !== 'gd' && side !== 'db') return null;
  if (state.single.lineup.length !== 5) return null;
  const enemy = otherSide(side);
  if (!state.single.lineups) {
    const enemyIds = shuffle(rosterFor(enemy).slice(0, 5).map((h) => h.id));
    const lineups = {};
    lineups[side] = [...state.single.lineup];
    lineups[enemy] = enemyIds;
    state.single.lineups = lineups;
  }
  return createBattle(state.single.lineups);
}

function startDraft(side) {
  clearTimeout(state.single.aiTimer);
  state.single.aiTimer = null;
  state.single.battle = null;
  state.single.lineups = null;
  state.single.side = side;
  state.single.lineup = rosterFor(side).slice(0, 5).map((h) => h.id);
  state.context = 'solo';
  state.screen = 'draft';
  renderDraft();
  scrollToTop();
  playTeamSong(side);
}

function lineupSlotsHTML(side) {
  const lineup = state.single.lineup;
  const slots = [];
  for (let i = 0; i < 5; i += 1) {
    const heroId = lineup[i];
    const hero = heroId ? getHero(heroId) : null;
    if (hero) {
      slots.push(`<div class="lineup-slot filled">
        <span class="slot-order">${i + 1}</span>
        <span class="slot-emoji" aria-hidden="true">${hero.emoji}</span>
        <span class="slot-info"><b>${esc(hero.name)}</b><small>${roleLabel(hero.role)} · 嘴速 ${hero.stats.speed}</small></span>
        <button class="slot-remove" type="button" data-action="toggle-hero" data-hero="${hero.id}" aria-label="让 ${esc(hero.name)} 下阵">×</button>
      </div>`);
    } else {
      slots.push(`<div class="lineup-slot empty">
        <span class="slot-order">${i + 1}</span>
        <span class="slot-empty-text">第 ${i + 1} 位 · 虚位以待，右边点一位嘴替</span>
      </div>`);
    }
  }
  return slots.join('');
}

function heroCardHTML(hero, order) {
  const selected = order > 0;
  return `<button class="hero-card side-${hero.side}${selected ? ' selected' : ''}" type="button" data-action="toggle-hero" data-hero="${hero.id}" aria-pressed="${selected}" aria-label="${esc(hero.name)}，${roleLabel(hero.role)}，${selected ? `已选为第 ${order} 位` : '点击上阵'}">
    <span class="pick-badge" aria-hidden="true">${selected ? order : '+'}</span>
    <span class="hero-top">
      <span class="hero-emoji" aria-hidden="true">${hero.emoji}</span>
      <span class="hero-name"><span class="hero-name-title">${esc(hero.name)}</span><span class="hero-subline">${esc(hero.epithet)} · <span class="role">${roleLabel(hero.role)}</span></span></span>
    </span>
    <span class="stat-bars">
      ${STAT_ROWS.map(([key, label]) => `<span class="stat-row"><span>${label}</span><span class="bar"><i style="width:${hero.stats[key]}%"></i></span><span class="stat-num">${hero.stats[key]}</span></span>`).join('')}
    </span>
    <span class="hero-note">${roleDesc(hero.role)}</span>
    <span class="hero-line">“${esc(hero.lines.attack[0])}”</span>
  </button>`;
}

function draftPageHTML() {
  const side = state.single.side;
  const info = SIDES[side];
  const enemy = SIDES[otherSide(side)];
  const roster = rosterFor(side);
  const count = state.single.lineup.length;
  const ready = count === 5;
  return `<div class="page draft-page">
    ${topbarHTML({ brandAction: 'back-home', extra: `<button class="chip-btn" type="button" data-action="back-home">← 重选阵营</button>${teamSongButtonHTML(side, 'chip-btn')}` })}
    <main class="draft">
      <aside class="lineup-panel side-${side}">
        <div class="overline">STEP 02 · 点将</div>
        <h1>${info.teamName}</h1>
        <p class="lineup-desc">从 8 位嘴替里挑 5 位首发。点选顺序就是 1～5 号位，1 号位先开麦；有人“收声”后，下一位自动顶上。</p>
        <div class="lineup-slots" aria-label="首发五人">${lineupSlotsHTML(side)}</div>
        <div class="draft-actions">
          <button class="btn-soft" type="button" data-action="auto-lineup">自动配队</button>
          <button class="btn-soft" type="button" data-action="clear-lineup">清空重选</button>
        </div>
        <button class="btn-primary btn-wide" type="button" data-action="start-single" ${ready ? '' : 'disabled'}>
          ${ready ? '就这五个，开麦！' : `还差 ${5 - count} 位嘴替`}
          <small>对手：${enemy.teamName} · AI 自动接招</small>
        </button>
      </aside>
      <section class="roster-panel" aria-labelledby="rosterTitle">
        <div class="roster-head">
          <div class="roster-title"><h2 id="rosterTitle">点将台</h2><span>${info.name}阵营 · 共 8 位，选 5 位</span></div>
          <p class="roster-hint">已选 <b>${count}/5</b> · 再点一次已选卡片可下阵</p>
        </div>
        <div class="roster-grid">
          ${roster.map((hero) => heroCardHTML(hero, state.single.lineup.indexOf(hero.id) + 1)).join('')}
        </div>
      </section>
    </main>
  </div>`;
}

function renderDraft() {
  if (!state.single.side) {
    renderHome();
    return;
  }
  state.screen = 'draft';
  document.title = `${SIDES[state.single.side].teamName} · 点将台`;
  app.innerHTML = draftPageHTML();
  updateTeamSongButtons();
}

function toggleLineup(heroId) {
  const lineup = state.single.lineup;
  const index = lineup.indexOf(heroId);
  if (index >= 0) {
    state.single.lineup = lineup.filter((id) => id !== heroId);
  } else if (lineup.length >= 5) {
    toast('首发已经满 5 人啦，先点掉一位再换。', 'info');
    return;
  } else {
    state.single.lineup = [...lineup, heroId];
  }
  playSound('tick');
  renderDraft();
}

/* ───────────────────────── 战斗上下文与 UI 状态 ───────────────────────── */

function makeBattleContext({ battle, allySide, mode, room = null, me = null }) {
  const enemySide = otherSide(allySide);
  let canAct = false;
  if (mode === 'room') {
    const active = getActiveFighter(battle, battle.turn);
    const entry = active ? room?.seats?.[battle.turn]?.[active.seat] : null;
    canAct = Boolean(
      !battle.over &&
        me &&
        me.side === battle.turn &&
        active &&
        me.seat === active.seat &&
        entry?.playerId === me.id,
    );
  } else {
    canAct = !battle.over && battle.turn === allySide;
  }
  return { battle, allySide, enemySide, mode, room, me, canAct };
}

function getBattleContext() {
  if (state.context === 'room') {
    const room = state.room.room;
    if (!room?.battle) return null;
    const me = room.players.find((p) => p.id === state.room.playerId) || null;
    const allySide = me?.side === 'gd' || me?.side === 'db' ? me.side : 'gd';
    return makeBattleContext({ battle: room.battle, allySide, mode: 'room', room, me });
  }
  if (state.single.battle && state.single.side) {
    return makeBattleContext({
      battle: state.single.battle,
      allySide: state.single.side,
      mode: 'solo',
    });
  }
  return null;
}

function defaultTargetUid(battle, enemySide) {
  const active = activeUid(battle, enemySide);
  if (active) return active;
  return aliveUids(battle, enemySide)[0] || null;
}

function ensureUiTarget(ctx) {
  const target = ctx.battle.fighters[state.ui.targetUid];
  if (!target || !target.alive || target.side !== ctx.enemySide) {
    state.ui.targetUid = defaultTargetUid(ctx.battle, ctx.enemySide);
  }
}

function prepareBattleUi() {
  const ctx = getBattleContext();
  if (!ctx) return;
  const battle = ctx.battle;
  const turnKey = `${battle.turnCount}|${battle.turn}|${battle.over ? 'end' : 'live'}`;
  if (state.ui.lastTurnKey !== turnKey) {
    state.ui.lastTurnKey = turnKey;
    state.ui.actionId = 'normal';
    state.ui.line = '';
    state.ui.busy = false;
    state.ui.targetUid = null;
  }
  if (!ACTION_MAP[state.ui.actionId]) state.ui.actionId = 'normal';
  ensureUiTarget(ctx);
}

function defaultLineFor(fighter, actionId) {
  if (!fighter) return '';
  const hero = getHero(fighter.heroId);
  if (!hero) return '';
  if (actionId === 'ult') return hero.lines.ult;
  if (actionId === 'guard') return hero.lines.guard[0];
  if (actionId === 'yin') return hero.lines.yin[0];
  return hero.lines.attack[0];
}

function battleSig(room) {
  if (!room?.battle) return `${room?.status || ''}|null`;
  const b = room.battle;
  return `${room.status}|${room.hostId}|${b.turnCount}|${b.turn}|${b.over ? 1 : 0}|${b.winner || ''}|${room.turnDeadline || ''}`;
}

function statusText(ctx) {
  const battle = ctx.battle;
  if (battle.over) return '本局结束，后台结算中…';
  const active = getActiveFighter(battle, battle.turn);
  if (ctx.canAct) {
    return state.ui.busy ? '正在开麦，稍等半秒…' : '轮到你开麦了，选一招';
  }
  if (ctx.mode === 'solo') {
    return `对面 ${active?.name || 'AI'} 正在组织语言…`;
  }
  const entry = active ? ctx.room?.seats?.[battle.turn]?.[active.seat] : null;
  const owner = entry?.playerId ? ctx.room?.players?.find((p) => p.id === entry.playerId) : null;
  if (!owner) return `AI 正在替 ${active?.name || '空位'} 想词…`;
  const sameSide = owner.side === ctx.allySide;
  if (!owner.online) return `${owner.name} 掉线了，AI 正在代打…`;
  return sameTeamWaiting(ctx, active, owner, sameSide);
}

function sameTeamWaiting(ctx, active, owner, sameSide) {
  if (sameSide) {
    if (ctx.me && ctx.me.side === null) return `观战中 · ${owner.name} 正在想词…`;
    return `队友 ${owner.name} 正在想词，你可以帮腔`;
  }
  return `对面 ${owner.name} 正在想词…`;
}

/* ───────────────────────── 战斗界面构建 ───────────────────────── */

function fighterHTML(fighter, ctx, ev, isNewEvent) {
  const battle = ctx.battle;
  const active = activeUid(battle, fighter.side);
  const isActive = fighter.alive && active === fighter.uid;
  const speaking = isActive && battle.turn === fighter.side && !battle.over;
  const hit = Boolean(isNewEvent && ev && ev.target?.uid === fighter.uid && ev.damage > 0);
  const hpPct = Math.max(0, Math.min(100, (fighter.hp / fighter.maxHp) * 100));
  const energyPct = Math.max(0, Math.min(100, fighter.energy));
  const statuses = [];
  if (fighter.alive && fighter.tilt > 0) {
    statuses.push(`<span class="status-pill">上头 ×${fighter.tilt}</span>`);
  }
  if (fighter.alive && fighter.buff) statuses.push('<span class="status-pill buff">下一击 +30%</span>');
  const isAlly = fighter.side === ctx.allySide;
  const aria = `${isAlly ? '我方' : '对方'} ${fighter.name}，${roleLabel(fighter.role)}，气势 ${fighter.hp}/${fighter.maxHp}，能量 ${fighter.energy}${speaking ? '，正在开麦' : isActive ? '，当前首发' : ''}${fighter.alive ? '' : '，已收声'}`;
  return `<button class="fighter${isActive ? ' active' : ''}${fighter.alive ? '' : ' dead'}${hit ? ' hit-anim' : ''}" type="button" data-action="pick-target" data-uid="${fighter.uid}" data-side="${fighter.side}" disabled aria-label="${esc(aria)}">
    <span class="f-avatar" aria-hidden="true">${fighter.emoji}</span>
    <span class="f-info">
      <span class="f-name-row"><span class="f-name">${esc(fighter.name)}</span><span class="f-role">${roleLabel(fighter.role)}</span></span>
      <span class="f-bars">
        <span class="f-bar hp"><i style="width:${hpPct}%"></i></span>
        <span class="f-bar en"><i style="width:${energyPct}%"></i></span>
      </span>
      <span class="f-meta"><span>气势 ${fighter.hp}/${fighter.maxHp}</span><span>${fighter.energy}/100 能量</span></span>
      ${statuses.length ? `<span class="f-statuses">${statuses.join('')}</span>` : ''}
    </span>
    ${speaking ? '<span class="f-badges"><span class="f-badge">开麦中</span></span>' : ''}
    ${fighter.alive ? '' : '<span class="ko-stamp">收声</span>'}
  </button>`;
}

function fighterColumnHTML(ctx, side, ev, isNewEvent) {
  const team = SIDES[side];
  const isAlly = side === ctx.allySide;
  const list = ctx.battle.order[side] || [];
  return `<section class="fighter-column ${isAlly ? 'ally' : 'enemy'}" style="--team-color:${team.color};--team-soft:${team.soft};--team-deep:${team.deep}" aria-label="${team.teamName}">
    <div class="col-head">
      <span class="col-title"><i aria-hidden="true"></i>${team.teamName}</span>
      <span class="col-tag">${isAlly ? '我方' : '对方'}</span>
    </div>
    <div class="fighter-list">
      ${list.map((uid) => fighterHTML(ctx.battle.fighters[uid], ctx, ev, isNewEvent)).join('')}
    </div>
  </section>`;
}

function quoteAreaHTML(ctx, ev) {
  const battle = ctx.battle;
  if (!ev) {
    const actor = getActiveFighter(battle, battle.turn);
    if (!actor) {
      return `<div class="duel-placeholder"><b>VS</b><span>开麦区准备中…</span></div>`;
    }
    const info = SIDES[actor.side];
    return `<div class="quote-row ${actor.side}">
      <div class="q-avatar" aria-hidden="true">${actor.emoji}</div>
      <div class="q-body">
        <div class="q-meta"><b>${esc(actor.name)}</b><span>${info.name} · ${roleLabel(actor.role)}</span><span class="q-tag gold">开场</span></div>
        <div class="q-bubble">${esc(info.start[0])}</div>
      </div>
    </div>`;
  }

  const deltas = [];
  if (ev.damage > 0) deltas.push(`<span class="delta dmg">气势 -${ev.damage}</span>`);
  if (ev.heal > 0) deltas.push(`<span class="delta heal">气势 +${ev.heal}</span>`);
  if (ev.crit) deltas.push('<span class="delta crit">金句暴击</span>');
  if (ev.tiltApplied) deltas.push('<span class="delta tilt">上头一回合</span>');
  if (ev.buffed) deltas.push('<span class="delta buff">下一击 +30%</span>');
  if (ev.killed && ev.target) deltas.push(`<span class="delta kill">${esc(ev.target.name)} 收声</span>`);

  const reply = ev.reply && ev.target
    ? `<div class="quote-row reply ${ev.target.side}">
        <div class="q-avatar" aria-hidden="true">${ev.target.emoji}</div>
        <div class="q-body">
          <div class="q-meta"><b>${esc(ev.target.name)}</b><span>${SIDES[ev.target.side].name} · ${ev.killed ? '收声' : '回嘴'}</span></div>
          <div class="q-bubble">${esc(ev.reply)}</div>
        </div>
      </div>`
    : '';

  return `<div class="quote-row ${ev.actor.side}">
      <div class="q-avatar" aria-hidden="true">${ev.actor.emoji}</div>
      <div class="q-body">
        <div class="q-meta">
          <b>${esc(ev.actor.name)}</b><span>${SIDES[ev.actor.side].name} · ${roleLabel(ev.actor.role)}</span>
          <span class="q-tag gold">${ev.icon} ${esc(ev.actionName)}</span>
          ${ev.custom ? '<span class="q-tag custom">自由开麦</span>' : ''}
        </div>
        <div class="q-bubble">${esc(ev.text)}</div>
        ${deltas.length ? `<div class="quote-delta">${deltas.join('')}</div>` : ''}
      </div>
    </div>
    ${reply}`;
}

function actionPanelHTML(ctx) {
  const battle = ctx.battle;
  const myActive = battle.fighters[activeUid(battle, ctx.allySide)] || null;
  const enabled = ctx.canAct && !state.ui.busy && !battle.over;
  const placeholder = myActive ? `留空用系统嘴替：${defaultLineFor(myActive, state.ui.actionId)}` : '等待开麦…';
  const status = statusText(ctx);
  const buttons = ACTIONS.map((action, index) => `<button class="action-btn${state.ui.actionId === action.id ? ' selected' : ''}" type="button" data-action="pick-action" data-act="${action.id}" aria-pressed="${state.ui.actionId === action.id}" disabled>
      <span class="a-icon" aria-hidden="true">${action.icon}</span>
      <span class="a-text"><b>${action.name}</b><small>${action.short}</small></span>
      <kbd aria-hidden="true">${index + 1}</kbd>
    </button>`).join('');
  const cheer = ctx.mode === 'room' && !ctx.canAct && !battle.over
    ? `<div class="cheer-row" aria-label="给场上的嘴替帮腔"><span class="cheer-label">帮腔：</span>${CHEERS.map((text) => `<button class="cheer-btn" type="button" data-action="cheer" data-text="${esc(text)}">${esc(text)}</button>`).join('')}</div>`
    : '';

  return `<div class="action-panel" id="actionPanel">
    <div class="action-head">
      <div class="turn-state${enabled ? ' ready' : ''}" id="actionStatus"><i aria-hidden="true"></i><span>${esc(status)}</span></div>
      <span class="action-head-note">键盘 1-4 选招 · Enter 开麦</span>
    </div>
    <div class="action-grid" role="group" aria-label="选择招式">${buttons}</div>
    <p class="target-hint" id="targetLine"></p>
    <div class="reply-row">
      <input class="line-input" id="customLine" type="text" maxlength="60" autocomplete="off" placeholder="${esc(placeholder)}" value="${esc(state.ui.line)}" aria-label="自己写一句嘴替台词，可留空" ${enabled ? '' : 'disabled'} />
      <button class="btn-fire" id="btnFire" type="button" data-action="fire" disabled>开麦！</button>
    </div>
    ${cheer}
  </div>`;
}

function stageHTML(ctx, ev, isNewEvent) {
  const battle = ctx.battle;
  const actor = getActiveFighter(battle, battle.turn);
  const turnInfo = SIDES[battle.turn];
  const turnText = battle.over ? '本局收工' : `${turnInfo.name} · ${actor ? actor.name : '…'} 开麦`;
  const waiting = battle.over || !ctx.canAct;
  const noWait = ctx.mode === 'room' && !battle.over && ctx.canAct;
  const musicSide = ctx.mode === 'room' ? (ctx.me?.side === 'gd' || ctx.me?.side === 'db' ? ctx.me.side : null) : ctx.allySide;
  const songButton = musicSide ? teamSongButtonHTML(musicSide, 'stage-song-btn') : '';

  let countdown = '<span class="countdown hidden" id="countdown"></span>';
  if (ctx.mode === 'room' && !battle.over && ctx.room?.turnDeadline) {
    const seconds = Math.max(0, Math.ceil((ctx.room.turnDeadline - Date.now()) / 1000));
    countdown = `<span class="countdown" id="countdown">自动接梗 ${seconds}s</span>`;
  }

  const isUlt = Boolean(isNewEvent && ev?.actionId === 'ult');
  return `<main class="stage-panel${isUlt ? ' ult-flash' : ''}" id="stagePanel" aria-label="开麦舞台">
    ${isUlt ? `<div class="ult-banner">⚡ 嘴替必杀 · ${esc(ev.actor.name)}</div>` : ''}
    <div class="stage-head">
      <span class="turn-pill${waiting ? ' waiting' : ''}" id="turnPill"><i aria-hidden="true"></i><span id="turnPillText">${esc(turnText)}</span></span>
      ${songButton}
      ${countdown}
    </div>
    <div class="quote-area" id="quoteArea" aria-live="polite">${quoteAreaHTML(ctx, ev)}</div>
    ${actionPanelHTML(ctx)}
  </main>`;
}

function resultOverlayHTML(ctx) {
  const battle = ctx.battle;
  const allyTeam = SIDES[ctx.allySide];
  const enemyTeam = SIDES[ctx.enemySide];
  const winnerSide = battle.winner || 'gd';
  const winnerTeam = SIDES[winnerSide];
  const spectator = ctx.mode === 'room' && Boolean(ctx.me) && ctx.me.side === null;

  let win = true;
  let kicker = '';
  let title = '';
  let desc = '';
  if (ctx.mode === 'solo') {
    win = winnerSide === ctx.allySide;
    kicker = win ? '🎉 拿捏了' : '🍵 这局认了';
    title = win ? `${allyTeam.teamName} 拿下这局！` : `${enemyTeam.teamName} 这局更会唠`;
    desc = win
      ? '嘴替在线，接梗满分。下一局对面要开始研究你的语录了。'
      : '胜败乃兵家常事。饮啖茶，换个阵容，下一局唠回来。';
  } else if (spectator) {
    win = true;
    kicker = '👀 对线结束';
    title = `${winnerTeam.teamName} 拿下这局`;
    desc = '观战席表示：这波接梗很精彩。下次记得点个空位，亲自下场开麦。';
  } else {
    win = winnerSide === ctx.allySide;
    kicker = win ? '🎉 拿捏了' : '🍵 这局认了';
    title = win ? `${allyTeam.teamName} 拿下这局！` : `${enemyTeam.teamName} 这局更会唠`;
    desc = win
      ? '原班人马默契在线，这波接梗很漂亮。'
      : '没关系，回房间调一下嘴替，下一局唠回来。';
  }

  const mvp = getMvp(battle);
  const allyDamage = totalDamage(battle, ctx.allySide);
  const enemyDamage = totalDamage(battle, ctx.enemySide);
  const confetti = win
    ? `<div class="confetti-layer" aria-hidden="true">${Array.from({ length: 20 }, () => {
        const left = 4 + Math.random() * 92;
        const delay = (Math.random() * 0.7).toFixed(2);
        const duration = (2.3 + Math.random() * 1.2).toFixed(2);
        const color = pick(CONFETTI_COLORS);
        const width = 5 + Math.floor(Math.random() * 6);
        return `<span class="confetti" style="left:${left.toFixed(1)}%;width:${width}px;height:${width + 7}px;background:${color};animation-delay:${delay}s;animation-duration:${duration}s"></span>`;
      }).join('')}</div>`
    : '';

  let actions = '';
  let note = '';
  if (ctx.mode === 'solo') {
    actions = `<button class="btn-primary" type="button" data-action="rematch">原班人马再来一局</button>
      <button class="btn-ghost" type="button" data-action="redraft">换套阵容</button>
      <button class="btn-ghost" type="button" data-action="copy-result">复制战绩</button>
      <button class="btn-ghost" type="button" data-action="go-home">回首页</button>`;
    note = '换个阵容再战，或者把战绩甩给朋友，拉人来对线。';
  } else if (ctx.me?.isHost) {
    actions = `<button class="btn-primary" type="button" data-action="room-reopen">再来一局</button>
      <button class="btn-ghost" type="button" data-action="copy-result">复制战绩</button>
      <button class="btn-ghost" type="button" data-action="room-leave">离开房间</button>`;
    note = '重开后大家回到房间，原班人马和座位都会保留；再点一次“开始对线”就发牌。';
  } else {
    actions = `<button class="btn-primary" type="button" disabled>等房主重开一局</button>
      <button class="btn-ghost" type="button" data-action="copy-result">复制战绩</button>
      <button class="btn-ghost" type="button" data-action="room-leave">离开房间</button>`;
    note = '房主点“再来一局”后，大家会一起回房间；掉线空位由 AI 自动补齐。';
  }

  return `<div class="result-overlay" role="dialog" aria-modal="true" aria-labelledby="resultTitle">
    <div class="result-card ${win ? 'win' : 'lose'}">
      ${confetti}
      <span class="result-kicker">${kicker}</span>
      <h2 id="resultTitle">${esc(title)}</h2>
      <p class="result-desc">${esc(desc)}</p>
      <div class="result-score" aria-label="双方总输出">
        <div class="rs-team"><small>${allyTeam.teamName}</small><b>${allyDamage}</b><span>总输出</span></div>
        <span class="rs-vs" aria-hidden="true">VS</span>
        <div class="rs-team right"><small>${enemyTeam.teamName}</small><b>${enemyDamage}</b><span>总输出</span></div>
      </div>
      ${mvp ? `<div class="result-mvp">
        <span class="mvp-avatar" aria-hidden="true">${mvp.emoji}</span>
        <div class="mvp-info"><small>本局嘴替 MVP · ${SIDES[mvp.side].teamName}</small><b>${esc(mvp.name)}</b><span>输出 ${Math.round(mvp.damageDealt)} · 收声 ${mvp.kills} 人 · 回血 ${Math.round(mvp.healingDone)}</span></div>
      </div>` : ''}
      <div class="result-actions">${actions}</div>
      <p class="result-note">${esc(note)}</p>
    </div>
  </div>`;
}

function battlePageHTML(ctx) {
  const battle = ctx.battle;
  const room = ctx.room;
  const ev = battle.lastEvent;
  const isNewEvent = Boolean(ev && ev.id !== state.ui.lastAnimatedEvent);
  const round = Math.floor(battle.turnCount / 2) + 1;
  const allyTeam = SIDES[ctx.allySide];
  const enemyTeam = SIDES[ctx.enemySide];
  const allyAlive = aliveUids(battle, ctx.allySide).length;
  const enemyAlive = aliveUids(battle, ctx.enemySide).length;

  let extra = '';
  if (ctx.mode === 'room') {
    extra = `<span class="room-pill">房间 <b>${esc(room.code)}</b></span><span class="conn-pill" id="connPill"><i></i><span>连接中…</span></span><button class="chip-btn" type="button" data-action="room-leave">退出</button>`;
  } else {
    extra = '<span class="mode-pill">单机开麦</span><button class="chip-btn" type="button" data-action="exit-single">退出对局</button>';
  }

  const topbar = topbarHTML({
    brandAction: ctx.mode === 'solo' ? 'exit-single' : null,
    extra,
  });

  return `<div class="page battle-page side-${ctx.allySide}">
    ${topbar}
    <div class="battle-shell">
      <div class="battle-score" aria-label="对局比分">
        <div class="score-team"><span class="score-dot" style="background:${allyTeam.color}" aria-hidden="true"></span><span>${allyTeam.teamName}</span><span class="score-alive">存活 ${allyAlive}/5</span></div>
        <div class="score-round">第 ${String(round).padStart(2, '0')} 回合</div>
        <div class="score-team enemy"><span class="score-alive">存活 ${enemyAlive}/5</span><span>${enemyTeam.teamName}</span><span class="score-dot" style="background:${enemyTeam.color}" aria-hidden="true"></span></div>
      </div>
      <div class="battle-grid">
        ${fighterColumnHTML(ctx, ctx.allySide, ev, isNewEvent)}
        ${stageHTML(ctx, ev, isNewEvent)}
        ${fighterColumnHTML(ctx, ctx.enemySide, ev, isNewEvent)}
      </div>
    </div>
    <div class="cheer-layer" id="cheerLayer" aria-live="polite"></div>
    ${battle.over ? resultOverlayHTML(ctx) : ''}
  </div>`;
}

function updateConnPill() {
  const pill = $('#connPill', app);
  if (!pill) return;
  const connected = state.room.connected;
  pill.classList.toggle('on', connected);
  pill.classList.toggle('off', !connected && state.room.errors > 1);
  const label = pill.querySelector('span');
  if (label) label.textContent = connected ? '已同步' : state.room.errors > 0 ? '重连中…' : '连接中…';
}

function refreshBattleSelection() {
  const ctx = getBattleContext();
  if (!ctx) return;
  const battle = ctx.battle;
  const myActive = battle.fighters[activeUid(battle, ctx.allySide)] || null;
  const enabled = ctx.canAct && !state.ui.busy && !battle.over;
  const action = ACTION_MAP[state.ui.actionId] || ACTION_MAP.normal;

  for (const btn of $$('.action-btn', app)) {
    const item = ACTION_MAP[btn.dataset.act];
    if (!item) continue;
    const available = item.id === 'ult' ? Boolean(myActive && myActive.energy >= 100) : Boolean(myActive);
    btn.disabled = !enabled || !available;
    const selected = item.id === action.id;
    btn.classList.toggle('selected', selected);
    btn.setAttribute('aria-pressed', String(selected));
  }

  for (const btn of $$('.fighter[data-uid]', app)) {
    const fighter = battle.fighters[btn.dataset.uid];
    if (!fighter) continue;
    const targetable = enabled && action.target === 'enemy' && fighter.alive && fighter.side !== ctx.allySide;
    btn.disabled = !targetable;
    btn.classList.toggle('targetable', targetable);
    btn.classList.toggle('selected-target', targetable && fighter.uid === state.ui.targetUid);
  }

  const input = $('#customLine', app);
  if (input) {
    input.disabled = !enabled;
    input.placeholder = myActive ? `留空用系统嘴替：${defaultLineFor(myActive, action.id)}` : '等待开麦…';
    if (input.value !== state.ui.line) input.value = state.ui.line;
  }

  const targetLine = $('#targetLine', app);
  if (targetLine) {
    if (battle.over) {
      targetLine.textContent = '本局已经收工，结算卡见。';
    } else if (action.id === 'guard') {
      targetLine.textContent = '这一手不挑目标，先给自己回口气。';
    } else {
      const target = battle.fighters[state.ui.targetUid];
      if (target && target.alive && target.side !== ctx.allySide) {
        targetLine.innerHTML = enabled
          ? `当前目标：<b>${esc(target.emoji)} ${esc(target.name)}</b>（点对手卡片可换）`
          : `目标锁定：<b>${esc(target.emoji)} ${esc(target.name)}</b>`;
      } else {
        targetLine.textContent = '等对手站好再选目标。';
      }
    }
  }

  const statusEl = $('#actionStatus', app);
  if (statusEl) {
    statusEl.classList.toggle('ready', enabled);
    statusEl.innerHTML = `<i aria-hidden="true"></i><span>${esc(statusText(ctx))}</span>`;
  }

  const fire = $('#btnFire', app);
  if (fire) {
    fire.disabled = !enabled;
    fire.textContent = !ctx.canAct ? '等待中' : state.ui.busy ? '出招中…' : '开麦！';
  }
}

function renderBattle() {
  const ctxBefore = getBattleContext();
  if (!ctxBefore) {
    renderHome();
    return;
  }
  state.screen = 'battle';
  prepareBattleUi();
  const ctx = getBattleContext();
  const ev = ctx.battle.lastEvent;
  const isNewEvent = Boolean(ev && ev.id !== state.ui.lastAnimatedEvent);
  const title = ctx.battle.over
    ? `本局结算 · ${SIDES[ctx.battle.winner || 'gd'].teamName}`
    : `第 ${Math.floor(ctx.battle.turnCount / 2) + 1} 回合 · ${SIDES[ctx.battle.turn].name}开麦`;
  document.title = `${title} · 南北对线局`;
  app.innerHTML = battlePageHTML(ctx);
  if (ev) state.ui.lastAnimatedEvent = ev.id;
  refreshBattleSelection();
  updateConnPill();
  updateTeamSongButtons();
  if (isNewEvent) {
    const card = $('.result-actions .btn-primary:not(:disabled)', app);
    if (ctx.battle.over && card) requestAnimationFrame(() => card.focus({ preventScroll: true }));
  }
}

/* ───────────────────────── 单机流程 ───────────────────────── */

function handleSoloAdvance(ev) {
  clearTimeout(state.single.aiTimer);
  state.single.aiTimer = null;
  state.ui.busy = false;
  renderBattle();
  const battle = state.single.battle;
  if (!battle) return;
  if (battle.over) {
    playSound(battle.winner === state.single.side ? 'win' : 'lose');
  } else {
    playSound(eventSound(ev));
    if (battle.turn !== state.single.side) scheduleSoloAi(1500);
  }
}

function scheduleSoloAi(delay = 1500) {
  clearTimeout(state.single.aiTimer);
  state.single.aiTimer = null;
  const battle = state.single.battle;
  if (!battle || battle.over || battle.turn === state.single.side) return;
  state.single.aiTimer = setTimeout(() => {
    state.single.aiTimer = null;
    const live = state.single.battle;
    if (!live || live.over || live.turn === state.single.side) return;
    const choice = chooseAiAction(live, live.turn);
    if (!choice) return;
    const res = applyAction(live, { side: live.turn, ...choice }, Math.random);
    if (!res.ok) {
      console.error('[solo ai]', res.error);
      return;
    }
    handleSoloAdvance(res.event);
  }, delay);
}

function startSingleBattle() {
  if (state.single.lineup.length !== 5) return;
  clearTimeout(state.single.aiTimer);
  state.single.aiTimer = null;
  state.single.lineups = null;
  const battle = createSoloBattle();
  if (!battle) return;
  state.single.battle = battle;
  state.context = 'solo';
  state.ui.busy = false;
  state.ui.line = '';
  state.ui.actionId = 'normal';
  state.ui.targetUid = null;
  state.ui.lastTurnKey = '';
  state.ui.lastAnimatedEvent = 0;
  scrollToTop();
  playSound('start');
  renderBattle();
  playTeamSong(state.single.side);
  if (battle.turn !== state.single.side) scheduleSoloAi(1100);
}

function rematchSolo() {
  clearTimeout(state.single.aiTimer);
  state.single.aiTimer = null;
  if (!state.single.lineups) {
    state.single.lineups = null;
    startSingleBattle();
    return;
  }
  const battle = createBattle(state.single.lineups);
  state.single.battle = battle;
  state.ui.busy = false;
  state.ui.line = '';
  state.ui.actionId = 'normal';
  state.ui.targetUid = null;
  state.ui.lastTurnKey = '';
  state.ui.lastAnimatedEvent = 0;
  scrollToTop();
  playSound('start');
  renderBattle();
  playTeamSong(state.single.side);
  if (battle.turn !== state.single.side) scheduleSoloAi(1100);
}

function redraftSolo() {
  clearTimeout(state.single.aiTimer);
  state.single.aiTimer = null;
  state.single.battle = null;
  state.single.lineups = null;
  state.ui.line = '';
  state.ui.busy = false;
  state.ui.lastTurnKey = '';
  state.ui.lastAnimatedEvent = 0;
  renderDraft();
  scrollToTop();
  playTeamSong(state.single.side);
}

function exitSingle() {
  clearTimeout(state.single.aiTimer);
  state.single.aiTimer = null;
  state.single.battle = null;
  state.single.lineups = null;
  state.ui.busy = false;
  state.ui.line = '';
  state.ui.lastTurnKey = '';
  state.ui.lastAnimatedEvent = 0;
  renderHome();
  scrollToTop();
}

function pickAction(actId) {
  const ctx = getBattleContext();
  if (!ctx || !ctx.canAct || state.ui.busy || ctx.battle.over) return;
  const action = ACTION_MAP[actId];
  if (!action) return;
  const myActive = ctx.battle.fighters[activeUid(ctx.battle, ctx.allySide)];
  if (action.id === 'ult' && (!myActive || myActive.energy < 100)) {
    toast('能量还没攒满 100，先用别的招攒一攒。', 'info');
    return;
  }
  state.ui.actionId = action.id;
  if (action.target === 'enemy') ensureUiTarget(ctx);
  playSound('tick');
  refreshBattleSelection();
}

function pickTarget(uid) {
  const ctx = getBattleContext();
  if (!ctx || !ctx.canAct || state.ui.busy || ctx.battle.over) return;
  const fighter = ctx.battle.fighters[uid];
  if (!fighter || fighter.side === ctx.allySide || !fighter.alive) return;
  state.ui.targetUid = uid;
  if ((ACTION_MAP[state.ui.actionId] || ACTION_MAP.normal).target === 'guard') {
    state.ui.actionId = 'normal';
  }
  playSound('tick');
  refreshBattleSelection();
}

async function fireAction() {
  const ctx = getBattleContext();
  if (!ctx) return;
  if (!ctx.canAct) {
    toast(statusText(ctx), 'info');
    return;
  }
  if (state.ui.busy || ctx.battle.over) return;

  const battle = ctx.battle;
  const action = ACTION_MAP[state.ui.actionId] || ACTION_MAP.normal;
  const myActive = battle.fighters[activeUid(battle, ctx.allySide)];
  if (action.id === 'ult' && (!myActive || myActive.energy < 100)) {
    toast('能量还没攒满 100，先别急着放必杀。', 'info');
    return;
  }

  let targetUid = null;
  if (action.target === 'enemy') {
    ensureUiTarget(ctx);
    targetUid = state.ui.targetUid;
    const target = battle.fighters[targetUid];
    if (!target || !target.alive || target.side === ctx.allySide) {
      toast('先点一位还站着的对手当目标。', 'info');
      return;
    }
  }

  const line = state.ui.line;

  if (ctx.mode === 'solo') {
    state.ui.busy = true;
    const res = applyAction(battle, { side: ctx.allySide, actionId: action.id, targetUid, line }, Math.random);
    state.ui.busy = false;
    if (!res.ok) {
      toast(res.error, 'error');
      refreshBattleSelection();
      return;
    }
    handleSoloAdvance(res.event);
    return;
  }

  if (state.ui.busy) return;
  state.ui.busy = true;
  refreshBattleSelection();
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(state.room.code)}/action`, {
      method: 'POST',
      body: {
        playerId: state.room.playerId,
        actionId: action.id,
        targetUid,
        line,
      },
    });
    state.ui.busy = false;
    handleRoomUpdate(res.state);
  } catch (err) {
    state.ui.busy = false;
    toast(err.message || '出招失败，再试一次。', 'error');
    refreshBattleSelection();
    if (err.status === 409 || err.status === 400) {
      // 可能刚好超时被 AI 代打，拉一次最新状态
      try {
        const latest = await api(`/api/rooms/${encodeURIComponent(state.room.code)}`);
        handleRoomUpdate(latest.state);
      } catch {
        /* 忽略：SSE 会继续推 */
      }
    }
  }
}

/* ───────────────────────── HTTP 与好友房 ───────────────────────── */

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    cache: 'no-store',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error || `请求失败（${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function resetRoomState() {
  closeRoomStream();
  state.room.code = null;
  state.room.playerId = null;
  state.room.room = null;
  state.room.connected = false;
  state.room.errors = 0;
  state.room.checking = false;
  state.room.lastEventId = 0;
  state.room.resultAnnounced = false;
  state.room.pending = false;
  state.room.leaving = false;
}

function closeRoomStream() {
  const es = state.room.es;
  if (es) {
    es.onopen = null;
    es.onerror = null;
    es.close();
  }
  state.room.es = null;
  state.room.connected = false;
}

function enterRoom(playerId, room, { autoMusic = true } = {}) {
  closeRoomStream();
  state.context = 'room';
  state.mode = 'room';
  localStorage.setItem('nb_mode', 'room');
  state.room.code = room.code;
  state.room.playerId = playerId;
  state.room.room = room;
  state.room.connected = false;
  state.room.errors = 0;
  state.room.checking = false;
  state.room.lastEventId = room.battle?.lastEvent?.id || 0;
  state.room.resultAnnounced = room.status === 'ended';
  state.room.pending = false;
  state.room.leaving = false;
  state.room.startedByMe = null;
  sessionStorage.setItem(roomTokenKey(room.code), playerId);

  state.ui.busy = false;
  state.ui.line = '';
  state.ui.actionId = 'normal';
  state.ui.targetUid = null;
  state.ui.lastTurnKey = '';
  state.ui.lastAnimatedEvent = 0;

  history.replaceState({}, '', `${location.pathname}?room=${encodeURIComponent(room.code)}`);
  connectRoomStream();

  if (room.status === 'lobby') {
    renderLobby();
  } else {
    state.screen = 'battle';
    renderBattle();
  }
  scrollToTop();
  if (autoMusic) {
    const me = room.players.find((p) => p.id === playerId);
    if (me?.side === 'gd' || me?.side === 'db') playTeamSong(me.side);
  }
}

async function createRoom(side, name) {
  if (state.creating) return;
  state.creating = true;
  try {
    const data = await api('/api/rooms', { method: 'POST', body: { name, side } });
    enterRoom(data.playerId, data.state);
  } catch (err) {
    toast(err.message || '开房失败，再试一次。', 'error');
  } finally {
    state.creating = false;
  }
}

async function joinRoom(code, name) {
  const saved = sessionStorage.getItem(roomTokenKey(code));
  const payload = { name, preferredSide: undefined };
  if (saved) payload.playerId = saved;
  if (!storedName()) payload.preferredSide = Math.random() < 0.5 ? 'gd' : 'db';
  else payload.preferredSide = undefined;
  const data = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    body: payload,
  });
  enterRoom(data.playerId, data.state);
}

function leaveRoomLocal(message = '') {
  const code = state.room.code;
  closeRoomStream();
  if (code) sessionStorage.removeItem(roomTokenKey(code));
  resetRoomState();
  state.context = 'solo';
  state.ui.busy = false;
  state.ui.line = '';
  state.ui.lastTurnKey = '';
  state.ui.lastAnimatedEvent = 0;
  history.replaceState({}, '', location.pathname);
  renderHome();
  scrollToTop();
  if (message) toast(message, 'info');
}

async function roomLeave() {
  if (state.room.leaving) return;
  const room = state.room.room;
  const inBattle = room?.status === 'battle' && !room.battle?.over;
  if (!window.confirm(inBattle ? ROOM_LEAVE_TEXT : '确定离开这个房间？')) return;
  state.room.leaving = true;
  state.room.pending = false;
  try {
    await api(`/api/rooms/${encodeURIComponent(state.room.code)}/leave`, {
      method: 'POST',
      body: { playerId: state.room.playerId },
    });
  } catch (err) {
    if (err.status !== 404) toast(err.message || '离开房间时出了点小状况。', 'error');
  }
  leaveRoomLocal('已退出房间。');
}

function connectRoomStream() {
  closeRoomStream();
  const code = state.room.code;
  const playerId = state.room.playerId;
  if (!code || !playerId) return;
  state.room.connected = false;
  state.room.errors = 0;
  const es = new EventSource(
    `/api/rooms/${encodeURIComponent(code)}/events?playerId=${encodeURIComponent(playerId)}`,
  );
  state.room.es = es;

  es.onopen = () => {
    if (state.room.es !== es) return;
    state.room.connected = true;
    state.room.errors = 0;
    updateConnPill();
  };

  es.onerror = () => {
    if (state.room.es !== es) return;
    state.room.connected = false;
    state.room.errors += 1;
    updateConnPill();
    if (state.room.errors === 4 && !state.room.checking) {
      state.room.checking = true;
      fetch(`/api/rooms/${encodeURIComponent(code)}`, { cache: 'no-store' })
        .then((res) => {
          state.room.checking = false;
          if (res.status === 404) {
            leaveRoomLocal('房间不存在或已经关闭。');
          }
        })
        .catch(() => {
          state.room.checking = false;
        });
    }
  };

  es.addEventListener('room', (event) => {
    if (state.room.es !== es) return;
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    handleRoomUpdate(data);
  });

  es.addEventListener('cheer', (event) => {
    if (state.room.es !== es) return;
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    showCheerToast(payload);
    playSound('cheer');
  });

  es.addEventListener('room_closed', () => {
    if (state.room.es !== es) return;
    if (state.room.leaving) return;
    leaveRoomLocal('房间已经关闭。');
  });
}

function handleRoomUpdate(room) {
  if (!room || room.code !== state.room.code) return;
  const prev = state.room.room;
  state.room.room = room;

  if (room.status === 'lobby') {
    if (prev?.status !== 'lobby') {
      state.room.resultAnnounced = false;
      state.room.lastEventId = 0;
      state.ui.busy = false;
      state.ui.line = '';
      state.ui.lastTurnKey = '';
      state.ui.lastAnimatedEvent = 0;
      stopTeamSong();
    }
    state.screen = 'lobby';
    renderLobby();
    return;
  }

  if (!room.battle) return;

  const prevSig = prev && prev.battle ? battleSig(prev) : '';
  const nextSig = battleSig(room);
  const enteringFromLobby = prev?.status === 'lobby';
  const enteringBattle = !prev || prev.status === 'lobby' || !prev.battle;
  const changed = state.screen !== 'battle' || prevSig !== nextSig || enteringBattle;
  const lastEv = room.battle.lastEvent;
  const isNewEvent = Boolean(
    lastEv && prev?.battle && lastEv.id !== state.room.lastEventId && !enteringBattle,
  );

  if (enteringBattle) {
    state.room.resultAnnounced = false;
    state.ui.busy = false;
    state.ui.line = '';
    state.ui.lastTurnKey = '';
    state.ui.lastAnimatedEvent = 0;
  }
  if (lastEv) state.room.lastEventId = lastEv.id;
  if (!changed) return;

  renderBattle();

  if (enteringFromLobby) {
    const me = room.players.find((p) => p.id === state.room.playerId);
    if (me?.side === 'gd' || me?.side === 'db') {
      if (state.room.startedByMe === me.side) {
        state.room.startedByMe = null;
      } else {
        playTeamSong(me.side);
      }
    } else {
      state.room.startedByMe = null;
    }
  }

  if (room.status === 'ended') {
    if (!state.room.resultAnnounced) {
      state.room.resultAnnounced = true;
      requestAnimationFrame(() => announceRoomResult());
    }
  } else if (isNewEvent) {
    playSound(eventSound(lastEv));
  }
}

function announceRoomResult() {
  const ctx = getBattleContext();
  if (!ctx?.battle?.over) return;
  const spectator = Boolean(ctx.me) && ctx.me.side === null;
  const won = spectator || ctx.battle.winner === ctx.allySide;
  playSound(won ? 'win' : 'lose');
}

function showCheerToast(payload) {
  const layer = $('#cheerLayer', app);
  if (!layer || !payload?.text) return;
  const node = document.createElement('div');
  node.className = `cheer-toast ${payload.side === 'gd' || payload.side === 'db' ? payload.side : ''}`;
  node.innerHTML = `<b>${esc(payload.name || '观众')}</b> 帮腔：${esc(payload.text)}`;
  layer.appendChild(node);
  while (layer.children.length > 3) layer.firstElementChild.remove();
  setTimeout(() => node.remove(), 2100);
}

function renderLobby() {
  const room = state.room.room;
  if (!room || room.status !== 'lobby') return;
  state.screen = 'lobby';
  document.title = `好友房 ${room.code} · 南北对线局`;
  app.innerHTML = lobbyPageHTML(room);
  updateConnPill();
  updateTeamSongButtons();
}

function takenHeroIds(room, side, exceptPlayerId) {
  const used = new Set();
  for (const entry of room.seats[side]) {
    if (entry?.playerId && entry.playerId !== exceptPlayerId) used.add(entry.heroId);
  }
  return used;
}

function seatRowHTML(room, side, seat, me) {
  const entry = room.seats[side][seat];
  const player = entry?.playerId ? room.players.find((p) => p.id === entry.playerId) : null;
  const hero = getHero(entry?.heroId);
  if (!player) {
    return `<div class="seat-row empty">
      <span class="seat-no">${seat + 1}</span>
      <span class="seat-avatar" aria-hidden="true">＋</span>
      <div class="seat-info"><div class="seat-name">空位 · AI 补位</div><div class="seat-sub">真人优先，点右边入座</div></div>
      <div class="seat-action"><button class="btn-sit" type="button" data-action="sit" data-side="${side}" data-seat="${seat}">入座</button></div>
    </div>`;
  }

  const mine = me && player.id === me.id;
  const taken = takenHeroIds(room, side, player.id);
  const heroSelect = mine
    ? `<select class="hero-select" data-hero-select data-side="${side}" data-seat="${seat}" aria-label="更换我的嘴替">${rosterFor(side).map((h) => `<option value="${h.id}" ${h.id === entry.heroId ? 'selected' : ''} ${taken.has(h.id) ? 'disabled' : ''}>${h.emoji} ${h.name}</option>`).join('')}</select>`
    : '';

  return `<div class="seat-row${mine ? ' me' : ''}">
    <span class="seat-no">${seat + 1}</span>
    <span class="seat-avatar" aria-hidden="true">${hero ? hero.emoji : '🎭'}</span>
    <div class="seat-info">
      <div class="seat-name">
        <span class="online-dot${player.online ? ' on' : ''}" title="${player.online ? '在线' : '离线'}"></span>
        <span>${esc(player.name)}</span>
        ${player.isHost ? '<span class="mini-badge host">房主</span>' : ''}
        ${mine ? '<span class="mini-badge">你</span>' : ''}
      </div>
      <div class="seat-sub">${hero ? `${esc(hero.name)} · ${roleLabel(hero.role)}` : '还没选嘴替'}</div>
    </div>
    <div class="seat-action">${heroSelect}</div>
  </div>`;
}

function lobbyPageHTML(room) {
  const me = room.players.find((p) => p.id === state.room.playerId) || null;
  const host = room.players.find((p) => p.id === room.hostId) || null;
  const spectators = room.players.filter((p) => p.side === null);
  const totalSeated = room.players.filter((p) => p.side === 'gd' || p.side === 'db').length;
  const isHost = Boolean(me?.isHost);

  const panel = (side) => {
    const info = SIDES[side];
    const seated = room.players.filter((p) => p.side === side).length;
    return `<section class="team-panel side-${side}" style="--side:${info.color};--side-deep:${info.deep};--side-soft:${info.soft};--side-lighter:${info.lighter}" aria-label="${info.teamName}座位">
      <div class="team-panel-head">
        <div><h2>${info.teamName}</h2><small>${info.name}阵营 · ${info.english}</small></div>
        <span class="team-count">${seated} / 5 真人</span>
      </div>
      <div class="seat-list">${[0, 1, 2, 3, 4].map((seat) => seatRowHTML(room, side, seat, me)).join('')}</div>
    </section>`;
  };

  const extra = `<span class="room-pill">房间 <b>${esc(room.code)}</b></span><span class="conn-pill" id="connPill"><i></i><span>连接中…</span></span><button class="chip-btn accent" type="button" data-action="copy-invite">复制邀请</button><button class="chip-btn" type="button" data-action="room-leave">退出</button>`;
  const startDisabled = !isHost || state.room.pending;

  return `<div class="page lobby-page">
    ${topbarHTML({ extra })}
    <main class="lobby">
      <section class="lobby-head">
        <div class="eyebrow">好友房 · 5V5 <span>·</span> 人不够，AI 凑</div>
        <h1 class="lobby-title">拉人入座，齐人就开麦</h1>
        <p class="lobby-desc">把邀请链接甩给朋友，点开就能入座；挑个空位，再换一位顺眼的嘴替。人没齐也能开，空位由 AI 自动补上。</p>
        <div class="invite-box">
          <code class="invite-code"><small>房号</small>${esc(room.code)}</code>
          <button class="btn-ghost" type="button" data-action="copy-invite">复制邀请链接</button>
          <button class="btn-ghost" type="button" data-action="copy-code">只复制房号</button>
          ${me?.side === 'gd' || me?.side === 'db' ? teamSongButtonHTML(me.side, 'btn-ghost') : ''}
        </div>
        ${inviteNoteHTML(room)}
      </section>

      <div class="lobby-teams">${panel('gd')}${panel('db')}</div>

      <div class="lobby-side">
        <section class="spectator-panel" aria-label="观战席">
          <div class="panel-label">👀 观战席 <span>满员后加入的朋友会坐这里</span></div>
          <div class="player-chips">
            ${spectators.length
              ? spectators.map((p) => `<span class="player-chip${p.id === me?.id ? ' me' : ''}"><span class="online-dot${p.online ? ' on' : ''}"></span>${esc(p.name)}${p.id === me?.id ? ' · 你' : ''}</span>`).join('')
              : '<p class="muted-line">暂时没人观战。位置满了再来的朋友，会自动坐到这里。</p>'}
          </div>
        </section>
        <section class="lobby-tip" aria-label="房间提示">
          <div class="panel-label">🗣️ 开麦须知</div>
          <ul>
            <li>每位真人操作自己当前开麦的角色；角色“收声”后，下一位自动顶上。</li>
            <li>掉线或超过 45 秒没出招，AI 会临时接管这一手；重新连上就能拿回操作权。</li>
            <li>房主才有“开始对线”按钮；房主掉线时，会自动转给在线的队友。</li>
          </ul>
        </section>
      </div>

      <div class="lobby-cta">
        ${isHost
          ? `<button class="start-btn" type="button" data-action="room-start" ${startDisabled ? 'disabled' : ''}><span class="start-label">${state.room.pending ? '正在发牌…' : '开始对线'}</span><small>${totalSeated ? `已入座 ${totalSeated}/10 · 空位 AI 自动补位` : '还没人入座？AI 会替你凑齐 5V5'}</small></button>`
          : `<div class="waiting-host">等房主 <b>${host ? esc(host.name) : '…'}</b> 点“开始对线”<span aria-hidden="true">…</span></div>`}
        <p class="lobby-cta-note">${me && me.side === null ? '你正在观战，点任意空位就能入座开麦。' : isHost ? '随时可以开局；人没到齐就让 AI 先顶上。' : '可以先挑好嘴替，等房主发牌。'}</p>
      </div>
    </main>
  </div>`;
}

function inviteNoteHTML(room) {
  if (state.publicUrl) {
    return `<p class="invite-note good">外网邀请入口：<code>${esc(inviteURL(room.code))}</code></p>`;
  }
  if (isLocalOrigin()) {
    return `<p class="invite-note warn">当前是本机 / 内网地址，复制出的链接只在本机或同网段有效。外网好友请先配置公网入口（README 里搜“PUBLIC_URL”）。</p>`;
  }
  return '';
}

async function roomStart() {
  if (state.room.pending) return;
  const room = state.room.room;
  const me = room?.players.find((p) => p.id === state.room.playerId);
  if (!room || room.status !== 'lobby' || !me?.isHost) return;
  state.room.pending = true;
  state.room.startedByMe = me.side === 'gd' || me.side === 'db' ? me.side : null;
  if (state.room.startedByMe) playTeamSong(state.room.startedByMe);
  const btn = $('[data-action="room-start"]', app);
  if (btn) {
    btn.disabled = true;
    const label = btn.querySelector('.start-label');
    if (label) label.textContent = '正在发牌…';
  }
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(state.room.code)}/start`, {
      method: 'POST',
      body: { playerId: state.room.playerId },
    });
    state.room.pending = false;
    handleRoomUpdate(res.state);
  } catch (err) {
    state.room.pending = false;
    state.room.startedByMe = null;
    toast(err.message || '开局失败，再试一次。', 'error');
    if (state.room.room?.status === 'lobby') renderLobby();
  }
}

async function roomReopen() {
  if (state.room.pending) return;
  const room = state.room.room;
  const me = room?.players.find((p) => p.id === state.room.playerId);
  if (!room || room.status !== 'ended' || !me?.isHost) return;
  state.room.pending = true;
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(state.room.code)}/reopen`, {
      method: 'POST',
      body: { playerId: state.room.playerId },
    });
    state.room.pending = false;
    handleRoomUpdate(res.state);
  } catch (err) {
    state.room.pending = false;
    toast(err.message || '重开失败，再试一次。', 'error');
  }
}

async function sitAt(side, seat) {
  if (state.room.pending) return;
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(state.room.code)}/seat`, {
      method: 'POST',
      body: { playerId: state.room.playerId, side, seat },
    });
    handleRoomUpdate(res.state);
    if (side === 'gd' || side === 'db') playTeamSong(side);
  } catch (err) {
    toast(err.message || '入座失败，再试一次。', 'error');
  }
}

async function changeHero(side, seat, heroId) {
  if (state.room.pending) return;
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(state.room.code)}/seat`, {
      method: 'POST',
      body: { playerId: state.room.playerId, side, seat, heroId },
    });
    handleRoomUpdate(res.state);
  } catch (err) {
    toast(err.message || '换将失败，再试一次。', 'error');
    if (state.room.room?.status === 'lobby') renderLobby();
  }
}

async function sendCheer(text) {
  if (state.context !== 'room' || !state.room.code) return;
  try {
    await api(`/api/rooms/${encodeURIComponent(state.room.code)}/cheer`, {
      method: 'POST',
      body: { playerId: state.room.playerId, text },
    });
  } catch (err) {
    if (err.status === 429) return;
    toast(err.message || '帮腔没送出去。', 'error');
  }
}

/* ───────────────────────── 复制 / 战绩 ───────────────────────── */

async function copyText(text, okMessage = '已复制。') {
  let success = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      success = true;
    }
  } catch {
    success = false;
  }
  if (!success) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      success = document.execCommand('copy');
      ta.remove();
    } catch {
      success = false;
    }
  }
  toast(success ? okMessage : '复制没成功，手动选中复制一下吧。', success ? 'good' : 'error');
}

function resultShareText() {
  const ctx = getBattleContext();
  if (!ctx?.battle?.over) return '';
  const battle = ctx.battle;
  const mvp = getMvp(battle);
  const winner = SIDES[battle.winner || 'gd'];
  const shareBase = publicBase();
  if (ctx.mode === 'room') {
    return `《南北对线局》好友房 ${state.room.code}：${winner.teamName} 拿下这局，MVP 是${mvp?.name || '全场嘴替'}。来战：${shareBase}`;
  }
  const ally = SIDES[ctx.allySide];
  const enemy = SIDES[ctx.enemySide];
  const headline = battle.winner === ctx.allySide
    ? `我在《南北对线局》用${ally.teamName} 5V5 唠赢了${enemy.teamName}`
    : `我在《南北对线局》被${enemy.teamName} 5V5 唠赢了，不服来替我出气`;
  return `${headline}，MVP 是${mvp?.name || '全场嘴替'}。来战：${shareBase}`;
}

async function copyResult() {
  const text = resultShareText();
  if (!text) return;
  await copyText(text, '战绩已复制，去喊人来对线。');
}

/* ───────────────────────── URL 恢复 / 初始化 ───────────────────────── */

async function resumeFromUrl(code) {
  const saved = sessionStorage.getItem(roomTokenKey(code));
  if (saved) {
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
        method: 'POST',
        body: { playerId: saved, name: storedName() },
      });
      enterRoom(data.playerId, data.state, { autoMusic: false });
      return;
    } catch (err) {
      sessionStorage.removeItem(roomTokenKey(code));
      if (err.status === 404) {
        history.replaceState({}, '', location.pathname);
        toast('房间不存在或已经关闭。', 'error');
        return;
      }
    }
  }
  const joined = await openJoinModal(code);
  if (!joined && state.context !== 'room') {
    history.replaceState({}, '', location.pathname);
  }
}

/* ───────────────────────── 事件绑定 ───────────────────────── */

function handleAction(action, ds, element) {
  switch (action) {
    case 'set-mode': {
      state.mode = ds.mode === 'room' ? 'room' : 'solo';
      localStorage.setItem('nb_mode', state.mode);
      playSound('click');
      renderHome();
      break;
    }
    case 'choose-side': {
      playSound('click');
      startDraft(ds.side === 'db' ? 'db' : 'gd');
      break;
    }
    case 'create-room': {
      if (state.creating) break;
      const side = ds.side === 'db' ? 'db' : 'gd';
      playSound('click');
      openNameModal({
        title: `开个${SIDES[side].name}好友房`,
        desc: '房间开好后，把邀请链接甩给朋友；他们点开就能入座。人没齐也能开，空位由 AI 补上。',
        initial: suggestedName(side),
        confirmLabel: '开房，走起',
        side,
      }).then((name) => {
        if (name) createRoom(side, name);
      });
      break;
    }
    case 'open-join': {
      playSound('click');
      openJoinModal();
      break;
    }
    case 'open-rules': {
      playSound('click');
      openRulesModal();
      break;
    }
    case 'close-modal': {
      finishModal(null);
      break;
    }
    case 'toggle-sound': {
      toggleSound();
      break;
    }
    case 'toggle-team-song': {
      toggleTeamSong();
      break;
    }
    case 'back-home': {
      playSound('click');
      state.ui.lastTurnKey = '';
      renderHome();
      scrollToTop();
      break;
    }
    case 'toggle-hero': {
      toggleLineup(ds.hero);
      break;
    }
    case 'auto-lineup': {
      if (!state.single.side) break;
      state.single.lineup = rosterFor(state.single.side).slice(0, 5).map((h) => h.id);
      playSound('click');
      renderDraft();
      break;
    }
    case 'clear-lineup': {
      state.single.lineup = [];
      playSound('click');
      renderDraft();
      break;
    }
    case 'start-single': {
      if (state.single.lineup.length !== 5) break;
      startSingleBattle();
      break;
    }
    case 'pick-action': {
      pickAction(ds.act);
      break;
    }
    case 'pick-target': {
      pickTarget(ds.uid);
      break;
    }
    case 'fire': {
      fireAction();
      break;
    }
    case 'rematch': {
      playSound('click');
      rematchSolo();
      break;
    }
    case 'redraft': {
      playSound('click');
      redraftSolo();
      break;
    }
    case 'go-home': {
      playSound('click');
      exitSingle();
      break;
    }
    case 'exit-single': {
      playSound('click');
      exitSingle();
      toast('已退出对局，点将阵容还给你留着。', 'info');
      break;
    }
    case 'copy-result': {
      copyResult();
      break;
    }
    case 'copy-invite': {
      copyText(inviteURL(state.room.code), '邀请链接已复制，甩给朋友吧。');
      break;
    }
    case 'copy-code': {
      copyText(state.room.code || '', '房号已复制。');
      break;
    }
    case 'sit': {
      sitAt(ds.side === 'db' ? 'db' : 'gd', Number(ds.seat));
      break;
    }
    case 'room-start': {
      roomStart();
      break;
    }
    case 'room-reopen': {
      roomReopen();
      break;
    }
    case 'room-leave': {
      roomLeave();
      break;
    }
    case 'cheer': {
      sendCheer(ds.text || '');
      break;
    }
    default:
      break;
  }
  return element;
}

app.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  if (!target || !app.contains(target) || target.disabled) return;
  handleAction(target.dataset.action, target.dataset, target);
});

modalRoot.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.matches('[data-modal-backdrop]')) {
    finishModal(null);
    return;
  }
  const closer = target.closest('[data-action="close-modal"]');
  if (closer && modalRoot.contains(closer)) finishModal(null);
});

app.addEventListener('input', (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.id === 'customLine') {
    state.ui.line = target.value;
  }
});

app.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  if (target.matches('select[data-hero-select]')) {
    changeHero(target.dataset.side, Number(target.dataset.seat), target.value);
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.modal) {
    event.preventDefault();
    finishModal(null);
    return;
  }
  if (state.modal) return;
  if (event.isComposing || event.keyCode === 229) return;
  if (!['1', '2', '3', '4', 'Enter'].includes(event.key)) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  const target = event.target;
  const tagName = target instanceof Element ? target.tagName : '';
  const isTyping = tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT' || (target instanceof HTMLElement && target.isContentEditable);
  if (isTyping) {
    if (target instanceof HTMLInputElement && target.id === 'customLine' && event.key === 'Enter') {
      event.preventDefault();
      fireAction();
    }
    return;
  }

  const ctx = getBattleContext();
  if (!ctx) return;
  if (ctx.battle.over) return;
  if (!ctx.canAct || state.ui.busy) return;
  if (event.key === 'Enter') {
    // 焦点在顶栏 / 对手卡片等互动控件上时，把 Enter 留给控件自己（打开玩法、选目标等）；
    // 焦点在招式面板或页面空白处时，Enter 才是“开麦”。
    const active = document.activeElement;
    const isInteractive =
      active instanceof Element &&
      active.matches('button, a[href], input, select, textarea, [role="button"]');
    const inActionPanel = active instanceof Element && Boolean(active.closest('#actionPanel'));
    if (isInteractive && !inActionPanel) return;
    event.preventDefault();
    fireAction();
  } else {
    const action = ACTIONS[Number(event.key) - 1];
    if (action) {
      event.preventDefault();
      pickAction(action.id);
    }
  }
});

/* 好友房倒计时（只改文字，不重绘界面，避免打断输入） */
setInterval(() => {
  if (state.context !== 'room' || state.screen !== 'battle') return;
  const room = state.room.room;
  const el = $('#countdown', app);
  if (!el || !room || room.status !== 'battle' || !room.battle || room.battle.over) return;
  if (!room.turnDeadline) return;
  const ms = Math.max(0, room.turnDeadline - Date.now());
  el.textContent = ms > 0 ? `自动接梗 ${Math.ceil(ms / 1000)}s` : '正在结算…';
}, 250);

/* 启动 */
function init() {
  renderHome();
  // 公网入口配置（可选）：让本机打开的页面在“复制邀请”时也给出公网链接
  api('/api/config')
    .then((data) => {
      if (typeof data?.publicUrl === 'string' && data.publicUrl) {
        state.publicUrl = data.publicUrl;
        if (state.screen === 'lobby' && state.room.room?.status === 'lobby') renderLobby();
      }
    })
    .catch(() => {});
  const params = new URLSearchParams(location.search);
  const raw = params.get('room');
  const code = cleanCode(raw || '');
  if (code.length === 4) {
    resumeFromUrl(code);
  } else if (raw) {
    history.replaceState({}, '', location.pathname);
  }
}

init();
