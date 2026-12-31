// 端到端验证：首页 → 单机点将/对战 → 好友房双人 → 手机端
// 运行前请先启动服务：npm start；然后另开终端 npm run e2e
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const base = process.env.BASE_URL || 'http://127.0.0.1:4173';
const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);
const executablePath = candidates.find((p) => fs.existsSync(p));
if (!executablePath) throw new Error('没找到 Chrome/Edge，可用 CHROME_PATH 指定浏览器路径');

fs.mkdirSync('screenshots', { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const pageErrors = [];
const logs = [];

function watch(page, label) {
  page.on('pageerror', (err) => pageErrors.push(`[${label}] pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`[${label}] console: ${msg.text()}`);
  });
  page.on('dialog', async (dialog) => {
    await dialog.accept().catch(() => {});
  });
}

function step(message) {
  logs.push(message);
  console.log(`✓ ${message}`);
}

async function noHorizontalOverflow(page, label) {
  const info = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: innerWidth,
  }));
  assert.ok(info.sw <= info.iw, `${label} 出现横向滚动：${JSON.stringify(info)}`);
}

try {
  /* ── 1. 桌面首页 + 规则弹窗 ───────────────────────────── */
  const homeCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const host = await homeCtx.newPage();
  watch(host, 'host');

  await host.goto(base + '/play', { waitUntil: 'networkidle' });
  assert.equal(await host.title(), '南北对线局 · 5V5 嘴替联赛');
  assert.equal(await host.locator('.hero-title').count(), 1);
  await noHorizontalOverflow(host, '单文件 /play 入口');
  await host.goto(base + '/', { waitUntil: 'networkidle' });
  assert.equal(await host.title(), '南北对线局 · 5V5 嘴替联赛');
  assert.equal(await host.locator('[data-action="choose-side"]').count(), 2);
  await noHorizontalOverflow(host, '首页桌面端');
  await host.screenshot({ path: 'screenshots/home.png' });
  step('桌面首页加载正常，无横向溢出');

  await host.click('.topbar [data-action="open-rules"]');
  await host.waitForSelector('.modal');
  assert.match(await host.locator('#rulesTitle').innerText(), /5V5/);
  await host.keyboard.press('Escape');
  assert.equal(await host.locator('.modal').count(), 0);
  step('玩法弹窗可打开，Esc 可关闭');

  /* ── 2. 单机：点将 → 对战 → 自填台词 → 键盘 ───────────── */
  await host.click('[data-action="choose-side"][data-side="gd"]');
  await host.waitForSelector('.draft-page');
  await host.waitForSelector('.draft-page .team-song-btn.playing', { timeout: 5000 });
  assert.match(await host.locator('.draft-page .team-song-btn .song-label').innerText(), /广东队歌/);
  assert.equal(await host.locator('.hero-card').count(), 8);
  assert.equal(await host.locator('.hero-card.selected').count(), 5);
  await host.screenshot({ path: 'screenshots/draft.png' });

  await host.click('.hero-card[data-hero="slipper"]');
  assert.equal(await host.locator('.hero-card.selected').count(), 4);
  assert.equal(await host.locator('[data-action="start-single"]').isDisabled(), true);
  await host.click('[data-action="auto-lineup"]');
  assert.equal(await host.locator('.hero-card.selected').count(), 5);
  await host.click('[data-action="start-single"]');
  await host.waitForSelector('.battle-page');
  await host.waitForTimeout(250);
  await host.waitForSelector('.battle-page .stage-song-btn.playing', { timeout: 5000 });
  assert.equal(await host.locator('.fighter').count(), 10);
  assert.equal(await host.locator('.fighter-column.ally .fighter.active .f-name').innerText(), '拖鞋战神阿坚');
  step('点将台可选 5 人、可下阵、可自动配队，开局生成 5V5');

  await host.click('.action-btn[data-act="yin"]');
  assert.match(await host.locator('#targetLine').innerText(), /当前目标/);
  await host.fill('#customLine', '后生仔，呢个月房租交咗未啊？');
  await host.click('#btnFire');
  await host.waitForTimeout(900);
  const quote = await host.locator('#quoteArea').innerText();
  assert.match(quote, /后生仔，呢个月房租交咗未啊/);
  assert.match(quote, /回嘴/);
  assert.match(await host.locator('#actionStatus').innerText(), /对面/);
  await host.screenshot({ path: 'screenshots/battle.png' });

  await host.waitForFunction(
    () => document.querySelector('#actionStatus')?.classList.contains('ready'),
    null,
    { timeout: 6000 },
  );
  assert.match(await host.locator('#quoteArea').innerText(), /东北/);
  await host.keyboard.press('3');
  assert.equal(await host.locator('.action-btn[data-act="guard"]').getAttribute('aria-pressed'), 'true');
  await host.keyboard.press('Enter');
  await host.waitForTimeout(180);
  await host.waitForFunction(
    () => document.querySelector('#actionStatus')?.classList.contains('ready'),
    null,
    { timeout: 6000 },
  );
  step('单机对战：阴阳怪气、自填台词、对手回嘴与 AI 回合都正常；键盘 3/Enter 可用');

  await host.click('.battle-page [data-action="exit-single"]');
  await host.waitForSelector('.home-page');

  /* ── 3. 好友房：建房 → 邀请加入 → 换将 → 对战 → 帮腔 → 刷新续玩 ── */
  await host.click('[data-action="set-mode"][data-mode="room"]');
  assert.match(await host.locator('.mode-help').innerText(), /好友开房/);
  await host.click('[data-action="create-room"][data-side="gd"]');
  await host.waitForSelector('#nameForm');
  await host.fill('#nameInput', '阿广');
  await host.click('#nameForm button[type="submit"]');
  await host.waitForSelector('.lobby-page');
  const code = (await host.locator('.room-pill b').innerText()).trim();
  assert.match(code, /^[A-Z]{4}$/);
  await noHorizontalOverflow(host, '好友房大厅');
  const configuredPublicUrl = await host.evaluate(async () => {
    const res = await fetch('/api/config');
    return (await res.json()).publicUrl;
  });
  if (configuredPublicUrl) {
    await host.waitForSelector('.invite-note.good', { timeout: 3000 });
    const inviteNote = await host.locator('.invite-note.good').innerText();
    assert.match(inviteNote, new RegExp(`room=${code}`));
    assert.match(inviteNote, new RegExp(configuredPublicUrl.split('?')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  step(`房主创建好友房 ${code}，自动入座广东 0 号位`);

  const guestCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const guest = await guestCtx.newPage();
  watch(guest, 'guest');
  await guest.goto(`${base}/?room=${code}`, { waitUntil: 'domcontentloaded' });
  await guest.waitForSelector('#joinForm');
  assert.equal(await guest.inputValue('#joinCode'), code);
  await guest.fill('#joinName', '翠花');
  await guest.click('#joinSubmit');
  await guest.waitForSelector('.lobby-page');
  await host.waitForFunction(
    () => document.querySelectorAll('.seat-row:not(.empty)').length === 2,
    null,
    { timeout: 5000 },
  );
  assert.match(await guest.locator('.seat-row.me .seat-name').innerText(), /翠花/);
  step('邀请链接打开后自动带出房号，好友加入并实时同步到房主');

  await guest.selectOption('select[data-hero-select]', 'cuihua');
  await guest.waitForFunction(
    () => document.querySelector('.seat-row.me .seat-sub')?.textContent.includes('大花袄翠花'),
    null,
    { timeout: 4000 },
  );
  await host.waitForFunction(
    () => [...document.querySelectorAll('.seat-sub')].some((n) => n.textContent.includes('大花袄翠花')),
    null,
    { timeout: 4000 },
  );
  await host.screenshot({ path: 'screenshots/lobby.png' });
  step('好友可在座位上更换嘴替，房主端同步看到');

  await host.click('[data-action="room-start"]');
  await host.waitForSelector('.battle-page');
  await guest.waitForSelector('.battle-page');
  await host.waitForTimeout(350);
  assert.match(await host.locator('#actionStatus').innerText(), /轮到你/);
  assert.match(await guest.locator('#actionStatus').innerText(), /对面/);
  assert.ok(await host.locator('#countdown').isVisible());

  await host.click('#btnFire');
  await guest.waitForFunction(
    () => document.querySelector('#actionStatus')?.classList.contains('ready'),
    null,
    { timeout: 6000 },
  );
  await host.waitForSelector('.cheer-btn');
  await host.click('.cheer-btn[data-text="整挺好"]');
  await guest.waitForSelector('.cheer-toast');
  assert.match(await guest.locator('.cheer-toast').innerText(), /帮腔：整挺好/);

  await guest.click('.action-btn[data-act="yin"]');
  await guest.fill('#customLine', '你瞅啥？瞅你咋地！');
  await guest.click('#btnFire');
  await host.waitForFunction(
    () => document.querySelector('#actionStatus')?.classList.contains('ready'),
    null,
    { timeout: 6000 },
  );
  await host.waitForFunction(
    () => document.querySelector('#quoteArea')?.textContent.includes('你瞅啥？瞅你咋地！'),
    null,
    { timeout: 5000 },
  );
  step('好友房 5V5 开局：双人轮流开麦、自填台词同步、帮腔弹幕正常');

  await guest.reload({ waitUntil: 'domcontentloaded' });
  await guest.waitForSelector('.battle-page', { timeout: 6000 });
  await guest.waitForTimeout(350);
  assert.equal((await guest.locator('.room-pill b').innerText()).trim(), code);
  assert.equal(
    (await guest.locator('.fighter-column.ally .fighter.active .f-name').innerText()).trim(),
    '大花袄翠花',
  );
  await guest.screenshot({ path: 'screenshots/friend-room.png' });
  await host.waitForFunction(
    () => document.querySelector('#actionStatus')?.classList.contains('ready'),
    null,
    { timeout: 6000 },
  );
  step('对局中刷新好友页面，自动凭会话令牌回到原座位并续玩');

  /* ── 4. 手机端 390×844 ───────────────────────────────── */
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  });
  const mobile = await mobileCtx.newPage();
  watch(mobile, 'mobile');
  await mobile.goto(base + '/', { waitUntil: 'networkidle' });
  await noHorizontalOverflow(mobile, '手机首页');
  await mobile.screenshot({ path: 'screenshots/mobile-home.png' });

  await mobile.click('[data-action="choose-side"][data-side="db"]');
  await mobile.waitForSelector('.draft-page');
  await mobile.waitForTimeout(180);
  await mobile.waitForSelector('.draft-page .team-song-btn.playing', { timeout: 5000 });
  assert.match(await mobile.locator('.draft-page .team-song-btn .song-label').innerText(), /东北队歌/);
  assert.equal(await mobile.evaluate(() => Math.round(window.scrollY)), 0, '进入点将台后应回到页面顶部');
  await noHorizontalOverflow(mobile, '手机点将台');
  const nameClip = await mobile.evaluate(() => {
    const el = document.querySelector('.lineup-slot.filled .slot-info b');
    return { sw: el.scrollWidth, cw: el.clientWidth };
  });
  assert.ok(nameClip.sw <= nameClip.cw + 1, `手机点将台首发名字被截断：${JSON.stringify(nameClip)}`);
  await mobile.screenshot({ path: 'screenshots/mobile-draft.png' });

  await mobile.click('[data-action="start-single"]');
  await mobile.waitForSelector('.battle-page');
  await mobile.waitForTimeout(350);
  await noHorizontalOverflow(mobile, '手机对战页');
  assert.equal(await mobile.locator('.fighter').count(), 10);
  await mobile.screenshot({ path: 'screenshots/mobile-battle.png' });
  step('手机 390×844：首页、点将台、对战页均无横向溢出，首发名字不截断');

  assert.deepEqual(pageErrors, [], '浏览器控制台不应有错误');
  step('全流程浏览器控制台零报错');
  console.log(`\nE2E 通过：${logs.length} 项检查，截图已更新到 screenshots/`);
} finally {
  await browser.close();
}
