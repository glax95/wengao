/** 回归：新访客第一次打开首页必须拿到会话 cookie，随后能直接进入 /studio/new。 */
const base = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000';

const home = await fetch(`${base}/`, { redirect: 'manual' });
const setCookie = home.headers.get('set-cookie') ?? '';
const match = setCookie.match(/(?:^|,)\s*(wg_author=[^;,]+)/);

if (!match) {
  console.error('FAIL: 首页没有下发 wg_author cookie');
  console.error(`set-cookie: ${setCookie || '(empty)'}`);
  process.exit(1);
}

const studio = await fetch(`${base}/studio/new`, {
  redirect: 'manual',
  headers: { cookie: match[1] },
});
const location = studio.headers.get('location') ?? '';

if (studio.status !== 200) {
  console.error(`FAIL: 带会话访问 /studio/new 返回 ${studio.status}，location=${location}`);
  process.exit(1);
}

const html = await studio.text();
const form = html.match(/<form[\s\S]*?<\/form>/)?.[0] ?? '';
// UX-2：表单有一个隐藏 title（服务端留空后派生工作名），唯一可见字段是作者原话 opening。
const visibleNames = [...form.matchAll(/<(?:input|textarea|select)\b([^>]*)>/g)]
  .filter((m) => !/\btype=["']hidden["']/.test(m[1]))
  .map((m) => m[1].match(/\bname=["']([^"']+)["']/)?.[1])
  .filter((name) => name && !name.startsWith('$ACTION_ID_'));

if (!html.includes('你现在最想写什么') || !html.includes('不用想清楚')) {
  console.error('FAIL: 开题页没有改成 UX-2「一句话开局」文案');
  process.exit(1);
}
if (visibleNames.length !== 1 || visibleNames[0] !== 'opening') {
  console.error(`FAIL: 开题页可见字段不是唯一一句原话 opening：${visibleNames.join(', ') || '(empty)'}`);
  process.exit(1);
}
if (/SETUP · 07 FIELDS|>命题<|>读者<|>承诺<|>模型类型<|>边界</.test(html)) {
  console.error('FAIL: 开题页又出现了立项时的七项地基字段');
  process.exit(1);
}

console.log('PASS: 新访客 cookie 已下发，/studio/new 可直接进入');
console.log('PASS: 开题页只收一句作者原话，工作名由服务端派生，地基字段留到立项页再补');
