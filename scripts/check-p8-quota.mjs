/**
 * P8.1 配额原子占额与边界回归（真库 + 注入 fetch，不打真实网络）。
 * 关键：用注入 fetch 的调用计数验证「模型是否真实被调用」，不只断言 used 数字。
 * 覆盖：最后一格占额成功且调用模型、用尽拒调、并发不超发、DB 级退款幂等、
 *       跨 UTC 零点退原日、GC 超时退还、custom 不占额。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { applyP8Migrations } = await import('./p8-migrate.mjs');
const {
  consumeQuota, quotaStatus, refundReservation, commitReservation,
  expireStaleReservations, RESERVATION_TTL_MS, todayKey,
} = await import('../lib/llm/quota.ts');
const { invokeModel } = await import('../lib/llm/invoke.ts');
const { resolveConfig, DEFAULT_MODEL } = await import('../lib/llm/client.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();
const cleanOwners = new Set([owner]);

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body };
}

async function freshOwner() {
  const id = crypto.randomUUID();
  cleanOwners.add(id);
  await client.query('insert into users (id, created_at) values ($1, now())', [id]);
  return id;
}

try {
  await client.connect();
  await applyP8Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    `insert into projects (id, owner_id, title, created_at, updated_at) values ($1,$2,$3,now(),now())`,
    [project, owner, '配额测试'],
  );

  // keyless 配置：用注入 fetch 记录真实调用次数。
  const keyless = resolveConfig({
    env: { LLM_KEYLESS_ENDPOINT: 'https://gw.example/v1', LLM_KEYLESS_TOKEN: 't' },
  });
  assert(keyless?.provider === 'keyless', '测试需 keyless 配置');
  let fetchCount = 0;
  const countingFetch = async () => {
    fetchCount += 1;
    return jsonResponse({ choices: [{ message: { content: '一段真实返回的正文。' } }], usage: { total_tokens: 3 } });
  };
  const invoke = (o, cfg) => invokeModel({
    ownerId: o, projectId: project, purpose: 'quota-test', config: cfg,
    messages: [{ role: 'user', content: '写一段' }], fetchImpl: countingFetch, maxAttempts: 1,
  });

  // 1) 用量 limit-1：占额成功、模型真调用 1 次、最终 used=limit。
  {
    const o = await freshOwner();
    await client.query(
      `insert into llm_quotas (owner_id, day, used, daily_limit) values ($1,$2,49,50)`,
      [o, todayKey()],
    );
    fetchCount = 0;
    const res = await invoke(o, keyless);
    const s = await quotaStatus(o, 'keyless');
    assert(res.kind === 'success', `limit-1 应成功调用，实测 ${res.kind}`);
    assert(fetchCount === 1, `limit-1 模型应被调用 1 次，实测 ${fetchCount}`);
    assert(s.used === 50, `limit-1 占额后 used 应为 50，实测 ${s.used}`);
    ok('最后一格：占额成功 + 模型真被调用 1 次 + used=limit（旧 bug 已修）');
  }

  // 2) 用量 limit：占额失败、模型调用 0 次、used 不变。
  {
    const o = await freshOwner();
    await client.query(
      `insert into llm_quotas (owner_id, day, used, daily_limit) values ($1,$2,50,50)`,
      [o, todayKey()],
    );
    fetchCount = 0;
    const res = await invoke(o, keyless);
    const s = await quotaStatus(o, 'keyless');
    assert(res.kind === 'call_failed' && res.errorKind === 'rate', `用尽应 rate 失败，实测 ${res.kind}/${res.errorKind}`);
    assert(fetchCount === 0, `用尽时模型调用应为 0，实测 ${fetchCount}`);
    assert(s.used === 50, `用尽后 used 不应变化，实测 ${s.used}`);
    ok('额度用尽：占额失败 + 模型调用 0 次 + used 不变');
  }

  // 3) 并发 N 个请求争抢最后 1 个名额：恰好 1 个成功。
  {
    const o = await freshOwner();
    await client.query(
      `insert into llm_quotas (owner_id, day, used, daily_limit) values ($1,$2,49,50)`,
      [o, todayKey()],
    );
    const results = await Promise.all(Array.from({ length: 8 }, () => consumeQuota(o, 'keyless')));
    const accepted = results.filter((r) => r.accepted);
    assert(accepted.length === 1, `并发争抢最后 1 格应恰好 1 个成功，实测 ${accepted.length}`);
    const s = await quotaStatus(o, 'keyless');
    assert(s.used === 50, `并发后 used 应为 50，不超发，实测 ${s.used}`);
    ok('并发争抢：恰好 1 个占额成功，无超发');
  }

  // 4) 同一 reservation 重复退款：DB 只退一次。
  {
    const o = await freshOwner();
    const consume = await consumeQuota(o, 'keyless');
    assert(consume.accepted && consume.reservationId, '应占到额度且有 reservationId');
    const before = (await quotaStatus(o, 'keyless')).used;
    const r1 = await refundReservation(o, consume.reservationId);
    const mid = (await quotaStatus(o, 'keyless')).used;
    const r2 = await refundReservation(o, consume.reservationId);
    const after = (await quotaStatus(o, 'keyless')).used;
    assert(r1.ok === true && r2.ok === false, '首次退款成功，重复退款应不命中');
    assert(mid === before - 1 && after === mid, `重复退款不应二次扣回，before=${before} mid=${mid} after=${after}`);
    ok('退款 DB 级幂等：同一 reservation 只退一次');
  }

  // 5) 跨 UTC 零点：退款退到占额当日，不退到今天。
  {
    const o = await freshOwner();
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const day = todayKey(yesterday);
    // 手工构造「昨天占额」的预留与配额行，模拟跨零点后失败退款。
    await client.query(
      `insert into llm_quotas (owner_id, day, used, daily_limit) values ($1,$2,1,50) on conflict do nothing`,
      [o, day],
    );
    await client.query(
      `insert into llm_quotas (owner_id, day, used, daily_limit) values ($1,$2,0,50) on conflict do nothing`,
      [o, todayKey()],
    );
    const ins = await client.query(
      `insert into llm_quota_reservations (owner_id, day, kind, status) values ($1,$2,'keyless','reserved') returning id`,
      [o, day],
    );
    const rid = ins.rows[0].id;
    const res = await refundReservation(o, rid);
    const yRow = await client.query('select used from llm_quotas where owner_id=$1 and day=$2', [o, day]);
    const tRow = await client.query('select used from llm_quotas where owner_id=$1 and day=$2', [o, todayKey()]);
    assert(res.ok === true && res.day === day, '退款应返回原占额日期');
    assert(yRow.rows[0].used === 0, `应退还昨日额度，实测 ${yRow.rows[0].used}`);
    assert(tRow.rows[0].used === 0, `不应误退今日额度，实测 ${tRow.rows[0].used}`);
    ok('跨 UTC 零点：退款退到原占额日期');
  }

  // 6) 成功即 commit，GC 不误退；超时未结算才由 GC 退还一次。
  {
    const o = await freshOwner();
    const consume = await consumeQuota(o, 'keyless');
    await commitReservation(o, consume.reservationId);
    const before = (await quotaStatus(o, 'keyless')).used;
    await expireStaleReservations(new Date(Date.now() + RESERVATION_TTL_MS + 60_000));
    const after = (await quotaStatus(o, 'keyless')).used;
    assert(before === after, '已 commit 的预留不应被 GC 退还');

    const stale = await consumeQuota(o, 'keyless');
    const beforeStaleGc = (await quotaStatus(o, 'keyless')).used;
    await client.query(
      `update llm_quota_reservations set created_at = now() - ($2::bigint * interval '1 millisecond') where id=$1`,
      [stale.reservationId, RESERVATION_TTL_MS + 60_000],
    );
    const gc1 = await expireStaleReservations(new Date());
    const afterGc = (await quotaStatus(o, 'keyless')).used;
    const gc2 = await expireStaleReservations(new Date());
    const afterGc2 = (await quotaStatus(o, 'keyless')).used;
    assert(gc1.expired >= 1, '超时预留应被 GC 标记 expired');
    assert(afterGc === beforeStaleGc - 1, `GC 应退还一次，before=${beforeStaleGc} afterGc=${afterGc}`);
    assert(gc2.expired === 0 && afterGc2 === afterGc, '重复 GC 不应重复退还');
    ok('GC：已结算不误退，超时预留只退一次');
  }

  // 7) custom（自备 Key）不占额、不写 reservation。
  {
    const o = await freshOwner();
    const custom = resolveConfig({ baseUrl: 'https://my.example/v1', apiKey: 'sk-x', model: 'm1', env: {} });
    fetchCount = 0;
    const res = await invoke(o, custom);
    const quotaRows = await client.query('select count(*)::int as n from llm_quotas where owner_id=$1', [o]);
    const resRows = await client.query('select count(*)::int as n from llm_quota_reservations where owner_id=$1', [o]);
    assert(res.kind === 'success' && fetchCount === 1, 'custom 应正常调用模型');
    assert(quotaRows.rows[0].n === 0 && resRows.rows[0].n === 0, 'custom 不应写任何配额/预留记录');
    ok('自备 Key：模型正常调用且不产生 keyless 配额记录');
  }

  // 8) 未配置：不占额、不发请求、明确降级。
  {
    const o = await freshOwner();
    fetchCount = 0;
    const res = await invoke(o, null);
    assert(res.kind === 'unconfigured' && fetchCount === 0, '未配置应降级且不发请求');
    ok('未配置：诚实降级，不占额不伪造');
  }

  console.log('ALL PASS: P8.1 配额原子占额与边界回归通过');
} finally {
  for (const o of cleanOwners) {
    await client.query('delete from llm_calls where owner_id=$1', [o]);
    await client.query('delete from llm_quota_reservations where owner_id=$1', [o]);
    await client.query('delete from llm_quotas where owner_id=$1', [o]);
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
