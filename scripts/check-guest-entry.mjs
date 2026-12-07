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

console.log('PASS: 新访客 cookie 已下发，/studio/new 可直接进入');
