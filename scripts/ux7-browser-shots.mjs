/**
 * UX-7.6 真实浏览器走查：通过 Chrome CDP（Node 22 内置 WebSocket，无新依赖）
 * 带签名会话打开工作台/编辑器等页面，在 4 个 viewport × Light/Dark 下截图，
 * 并抓取 DOM 关键断言（横向溢出、当前阶段唯一、标题唯一、保存状态可见）。
 * 需要：seed 输出的 cookie/projectId（参数或 SEED_JSON 环境变量）；Chrome 已在 9222 调试端口运行。
 */
import { writeFileSync, mkdirSync } from 'node:fs';

const seed = JSON.parse(process.env.SEED_JSON ?? '{}');
if (!seed.cookie || !seed.projectId || !seed.chapterId) {
  console.error('FAIL: 缺 SEED_JSON（cookie/projectId/chapterId）');
  process.exit(1);
}
const OUT = process.env.SHOT_DIR ?? '/tmp/ux7-shots';
mkdirSync(OUT, { recursive: true });

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const cookieDomain = 'localhost';

async function cdpTargets() {
  const res = await fetch('http://localhost:9222/json/list');
  return res.json();
}

/** 极简 CDP 客户端：id 递增、按 id 匹配响应。 */
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let seq = 0;
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  function send(method, params = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  return { ws, ready, send };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWPORTS = [
  { name: 'mobile', w: 390, h: 844 },
  { name: 'tablet', w: 768, h: 1024 },
  { name: 'laptop', w: 1024, h: 768 },
  { name: 'desktop', w: 1440, h: 900 },
];
const PAGES = [
  { name: 'workbench', path: `/studio/${seed.projectId}/workbench`, check: 'workbench' },
  { name: 'editor', path: `/studio/${seed.projectId}/chapter/${seed.chapterId}`, check: 'editor' },
  { name: 'outline', path: `/studio/${seed.projectId}/outline`, check: 'generic' },
  { name: 'audit', path: `/studio/${seed.projectId}/audit`, check: 'generic' },
];

const results = [];
try {
  for (const theme of ['light', 'dark']) {
    for (const vp of VIEWPORTS) {
      const targets = await cdpTargets();
      const page = targets.find((t) => t.type === 'page');
      const { ws, ready, send } = connect(page.webSocketDebuggerUrl);
      await ready;
      await send('Page.enable');
      await send('Runtime.enable');
      await send('Network.enable');
      await send('Emulation.setDeviceMetricsOverride', {
        width: vp.w, height: vp.h, deviceScaleFactor: 1, mobile: vp.w < 500,
      });
      // 主题通过 localStorage 预设（偏好引导脚本首屏读取，防闪烁）。
      await send('Network.setCookie', {
        name: 'wg_author', value: seed.cookie, domain: cookieDomain, path: '/', httpOnly: false,
      });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      await send('Page.navigate', { url: `${BASE}/` });
      await sleep(700);
      await send('Runtime.evaluate', {
        expression: `localStorage.setItem('wg-theme', '${theme}'); location.href='${BASE}/studio/${seed.projectId}/workbench'`,
      });
      await sleep(1200);

      for (const pg of PAGES) {
        await send('Page.navigate', { url: BASE + pg.path });
        await sleep(1100);
        // 截图前回到页面顶部，避免上一个页面的滚动位置残留遮挡顶部导航。
        await send('Runtime.evaluate', { expression: 'window.scrollTo(0, 0);' });
        await sleep(200);
        const probe = await send('Runtime.evaluate', {
          expression: `JSON.stringify({
            url: location.pathname,
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
            scrollW: document.documentElement.scrollWidth,
            clientW: document.documentElement.clientWidth,
            h1: document.querySelectorAll('h1').length,
            activeStages: document.querySelectorAll('.stage-item[data-active="true"]').length,
            saveState: document.querySelector('[data-save-state]')?.getAttribute('data-save-state') || null,
            bodyLen: document.body.innerText.length
          })`,
          returnByValue: true,
        });
        const info = JSON.parse(probe.result.value);
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        const file = `${OUT}/${theme}-${vp.name}-${pg.name}.png`;
        writeFileSync(file, Buffer.from(shot.data, 'base64'));
        results.push({ theme, viewport: vp.name, page: pg.name, ...info, shot: file });
      }
      ws.close();
    }
  }
  writeFileSync(`${OUT}/walkthrough.json`, JSON.stringify(results, null, 2));
  console.log(`截图完成：${results.length} 张，明细 ${OUT}/walkthrough.json`);
  for (const r of results) {
    console.log(`${r.theme}/${r.viewport}/${r.page}: overflow=${r.overflow} h1=${r.h1} active=${r.activeStages} save=${r.saveState} body=${r.bodyLen}`);
  }
} catch (err) {
  console.error('走查失败：', err);
  process.exit(1);
}
