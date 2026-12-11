/**
 * P6-5 体验验收：真实签名会话走「起步→想法→追问→检索→框架→改观点→起草→审查→导出」。
 *
 * 前置：服务已在 TEST_BASE_URL（默认 3100）启动，.env.local 含数据库与签名密钥。
 * 只创建并清理自己的临时作者/项目；不碰任何既有作者数据。
 * 注意：模型凭证未配置时起草会走降级分支，这里只验流程连通，不宣称真实 AI 输出。
 */
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { Client } = require('pg');

const base = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3100';
const env = readFileSync(path.resolve('.env.local'), 'utf8');
const dbUrl = env.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
const secret = env.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!dbUrl || !secret) { console.error('FAIL: 缺 DATABASE_URL/SESSION_SECRET'); process.exit(1); }

let failed = 0;
function ok(msg) { console.log(`PASS: ${msg}`); }
function fail(msg) { console.error(`FAIL: ${msg}`); failed += 1; }
function assert(cond, msg) { if (cond) ok(msg); else fail(msg); }

const dir = mkdtempSync(path.join(tmpdir(), 'wg-p65-'));
const tokenFile = path.join(dir, 'token.mjs');
writeFileSync(tokenFile, ts.transpileModule(readFileSync('lib/auth/token.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText);

const owner = crypto.randomUUID();
const project = crypto.randomUUID();
const client = new Client({ connectionString: dbUrl });

function parseDone(body) {
  const match = body.match(/event: done\ndata: ([^\n]*)/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

// UX-7.4/7.5 后工作台标题改为自然中文，移动端三视图补齐 tabpanel；
// 这里验真实结构与当前文案，不再匹配已退役的仪器标签。
function hasWorkbenchThreeColumns(html) {
  return ['和主编聊聊', '想到了什么', 'id="mobile-panel-outline"', 'id="mobile-panel-chat"', 'id="mobile-panel-ideas"']
    .every((marker) => html.includes(marker));
}

async function chat(text) {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { cookie, origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project, text }),
  });
  const body = await res.text();
  return {
    status: res.status,
    body,
    messages: (body.match(/event: message/g) ?? []).length,
    done: body.includes('event: done'),
    error: body.includes('event: error'),
    data: parseDone(body),
  };
}

function assertTurn(label, turn, intent, agent) {
  assert(turn.status === 200 && turn.done && !turn.error && turn.messages >= 2, `${label} SSE 完整落盘`);
  assert(turn.data?.intent === intent, `${label} 意图识别为 ${intent}`);
  assert(turn.data?.agentRole === agent && turn.body.includes(agent), `${label} 由 ${agent} 接手`);
}

let cookie = '';
let draftDegraded = false;
try {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const token = await import(pathToFileURL(tokenFile).href);
  const value = await token.signOwnerId(owner, secret);
  process.env.NODE_ENV = previousEnv;
  cookie = `wg_author=${value}`;

  await client.connect();
  await client.query('insert into users (id,created_at) values ($1,now())', [owner]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P6-5 体验验收稿', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '条件'],
  );
  await client.query(
    'insert into chapters (id,project_id,idx,title,claim,body,gap,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [crypto.randomUUID(), project, 1, '第一章', '先确认再承诺', '我亲眼见过一家修理铺雨天午后只进来三个人。', '还缺什么'],
  );

  // 1) 新用户起步：首访发签名 cookie，极简开题页只收工作名
  const first = await fetch(base + '/', { redirect: 'manual' });
  assert(Boolean(first.headers.get('set-cookie')?.includes('wg_author=')), '新用户首访即签发作者 cookie');
  const newPage = await fetch(`${base}/studio/new`, { headers: { cookie }, redirect: 'manual' });
  const newHtml = await newPage.text();
  assert(newPage.status === 200 && newHtml.includes('你现在最想写什么') && newHtml.includes('不用想清楚'),
    '开题页只收一句作者原话、可直接进入');

  // 2) 零散想法 + 思想教练追问
  const capture = await chat('我亲眼见过杭州一家修理铺，雨天午后只进来三个人。');
  assertTurn('零散想法', capture, 'capture', 'thought-coach');
  const cards1 = await client.query('select count(*)::int n from idea_cards where project_id=$1', [project]);
  assert(cards1.rows[0].n >= 1, '观点卡真实落库');
  const coach = await chat('我的想法还不够清楚。');
  assertTurn('追问', coach, 'capture', 'thought-coach');
  assert(coach.body.includes('？'), '思想教练会追问而不是替作者补全');

  // 3) 检索：登记粘贴资料后让研究员带出处命中
  const pasted = await fetch(`${base}/api/knowledge`, {
    method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project, name: 'P65 资料', kind: 'paste', content: '修理铺把报修分成两类，先确认零件再决定能否当天完成。反证：雨季零件调拨延迟时承诺不成立。' }),
  });
  const pastedData = await pasted.json();
  assert(pasted.status === 200 && Boolean(pastedData.source), '个人知识源登记成功');
  const research = await chat('找素材：修理铺报修零件');
  assertTurn('检索', research, 'research', 'researcher');
  assert(research.body.includes('P65 资料') && research.body.includes('出处'), '研究员带出处命中知识源，不凭空引用');
  const cardsResearch = await client.query('select count(*)::int n from idea_cards where project_id=$1', [project]);
  assert(cardsResearch.rows[0].n > cards1.rows[0].n, '命中的素材落成带出处的卡');

  // 4) 框架 → 修改观点 → 起草 → 审查 → 恢复
  const outline = await chat('搭框架');
  assertTurn('框架', outline, 'outline', 'structure-editor');
  assert(outline.body.includes('思想对象') && outline.body.includes('这只是提议'),
    '框架只从已说过/确认的思想对象提议，确认前不建正式章');
  const revise = await chat('改一下：承诺要建立在零件已经确认上。');
  assertTurn('改观点', revise, 'capture', 'thought-coach');
  const cards2 = await client.query('select count(*)::int n from idea_cards where project_id=$1', [project]);
  assert(cards2.rows[0].n > cardsResearch.rows[0].n, '修改后的观点另起一张卡，不覆盖原话');

  const draft = await chat('起草正文');
  assertTurn('起草', draft, 'draft', 'writing-editor');
  draftDegraded = draft.data?.degraded === true;
  assert(!draftDegraded || typeof draft.data?.degradedReason === 'string', '起草降级时给出真实原因');
  const review = await chat('审查');
  assertTurn('审查', review, 'review', 'critical-editor');
  const resume = await chat('继续刚才的文章');
  assertTurn('恢复', resume, 'resume', 'editor-in-chief');
  assert(resume.body.includes('《P6-5 体验验收稿》') && resume.body.includes('阶段'), 'resume 恢复本书标题与阶段');

  // 5) 审校页与导出
  const audit = await fetch(`${base}/studio/${project}/audit`, { headers: { cookie }, redirect: 'manual' });
  assert(audit.status === 200 && (await audit.text()).includes('审校'), '审校页可达');
  const exported = await fetch(`${base}/api/export/${project}`, { headers: { cookie }, redirect: 'manual' });
  const md = await exported.text();
  assert(exported.status === 200 && md.includes('P6-5 体验验收稿') && md.includes('雨天午后只进来三个人'), '导出包含本稿标题与章节正文');

  // 6) 桌面与移动端入口
  const desktop = await fetch(`${base}/studio/${project}/workbench`, {
    headers: { cookie, 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120' },
  });
  const dHtml = await desktop.text();
  assert(desktop.status === 200 && hasWorkbenchThreeColumns(dHtml), '桌面工作台三栏渲染');
  const mobile = await fetch(`${base}/studio/${project}/workbench`, {
    headers: { cookie, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148' },
  });
  const mHtml = await mobile.text();
  assert(mobile.status === 200 && hasWorkbenchThreeColumns(mHtml), '移动端工作台三栏可达');
  const css = readFileSync('app/globals.css', 'utf8');
  assert(
    /\.nav\s*\{[^}]*width:\s*100%/.test(css) && /\.site-header-inner\s*\{[^}]*height:\s*auto/.test(css),
    '移动端主导航不隐藏、页头高度自适应',
  );

  if (failed > 0) {
    console.error(`check:p6-5 失败 ${failed} 项`);
    process.exitCode = 1;
  } else {
    const modelNote = draftDegraded
      ? `起草降级（${draft.data?.degradedReason ?? '未配置模型'}），不宣称真实 AI 通过`
      : '起草未降级';
    console.log(`check:p6-5 全部通过（${modelNote}；桌面/移动端为 UA+CSS 验收，非真机）`);
  }
} finally {
  if (client) {
    // 单表清理失败不能中断其余表，也不能盖掉场景断言的原始失败。
    const safeDelete = async (table, column, id) => {
      try {
        const res = await client.query(`delete from ${table} where ${column}=$1`, [id]);
        if (res.rowCount) console.log(`cleanup: ${table} ${res.rowCount} 行`);
      } catch (error) {
        console.warn(`cleanup 警告：${table} 清理失败：${error instanceof Error ? error.message : error}`);
      }
    };
    try {
      const projectTables = [
        'llm_calls', 'agent_handoffs', 'writing_context_snapshots', 'messages', 'agent_tasks',
        'idea_cards', 'knowledge_sources', 'project_revisions', 'chapters', 'project_rules',
        'rule_judgments', 'rule_preferences', 'audits', 'interviews', 'works',
        'ablation_provenance', 'ablation_conclusions', 'ablation_evaluations', 'ablation_versions', 'ablation_experiments',
      ];
      for (const table of projectTables) await safeDelete(table, 'project_id', project);
      const ownerTables = [
        'rules', 'rule_meta', 'style_profiles', 'growth_experiments', 'llm_quotas', 'llm_settings', 'work_metrics',
      ];
      for (const table of ownerTables) await safeDelete(table, 'owner_id', owner);
      await safeDelete('projects', 'id', project);
      await safeDelete('users', 'id', owner);
    } finally {
      await client.end().catch(() => undefined);
    }
  }
  rmSync(dir, { recursive: true, force: true });
}
