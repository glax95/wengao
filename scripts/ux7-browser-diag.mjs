/** UX-7.6 诊断：抓浏览器 console/pageerror，定位客户端异常。 */
const seed = JSON.parse(process.env.SEED_JSON ?? '{}');
const targets = await (await fetch('http://localhost:9222/json/list')).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
const ready = new Promise((r) => ws.addEventListener('open', r, { once: true }));
await ready;
let seq = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
  if (m.method === 'Runtime.consoleAPICalled') {
    console.log('CONSOLE', m.params.type, m.params.args.map((a) => a.value ?? a.description).join(' '));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    console.log('EXCEPTION', m.params.exceptionDetails.text, m.params.exceptionDetails.exception?.description ?? '');
  }
};
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
});
await send('Runtime.enable');
await send('Page.enable');
await send('Network.setCookie', { name: 'wg_author', value: seed.cookie, domain: 'localhost', path: '/' });
const base = process.env.BASE_URL ?? 'http://localhost:3000';
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await send('Page.navigate', { url: `${base}/studio/${seed.projectId}/workbench` });
await new Promise((r) => setTimeout(r, 3000));
await send('Page.navigate', { url: `${base}/studio/${seed.projectId}/audit` });
await new Promise((r) => setTimeout(r, 1500));
const probe = await send('Runtime.evaluate', {
  expression: `JSON.stringify({
    h1s: Array.from(document.querySelectorAll('h1')).map((e) => e.textContent.trim().slice(0, 40)),
    title: document.title
  })`,
  returnByValue: true,
});
console.log('PROBE', probe.result.value);
ws.close();
