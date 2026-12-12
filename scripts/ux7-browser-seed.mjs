/**
 * UX-7.6 浏览器走查的临时数据准备：建一个作者 + 带章节/观点/对话的稿子，
 * 首轮状态设为 completed，输出签名 cookie 与项目 id 供截图脚本使用。
 * 只写本地库（拒绝生产连接串），数据由走查脚本结束后清理。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!dbUrl || !secret) { console.error('FAIL: 缺 DATABASE_URL/SESSION_SECRET'); process.exit(1); }
if (/neon\.tech|neon\.build/.test(dbUrl)) { console.error('FAIL: 拒绝在生产连接串上造走查数据'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { createProject, addChapter, updateChapter } = await import('../lib/repo/writing.ts');
const { appendMessage, addIdeaCard, ensureProjectRevision } = await import('../lib/repo/conversation.ts');
const { ensureFirstRun } = await import('../lib/repo/first-run.ts');
const { signOwnerId } = await import('../lib/auth/token.ts');

const owner = crypto.randomUUID();
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
try {
  const project = await createProject(owner, {
    title: '第一次带团队做发布，为什么失控',
    premise: '用一个真实的复盘现场，说清发布失控不是运气问题，而是确认环节缺位。',
    reader: '第一次带项目的 Tech Lead',
    promise: '把「为什么失控」拆成可核对的几步',
    modelType: '方法',
    frameworkName: '恢复术',
    frameworkParts: ['分类', '确认', '交付'],
    boundary: '零件没到就不能许诺当天交付',
  });
  const ch1 = await addChapter(owner, project.id, '发布前一小时的两次确认');
  await updateChapter(owner, ch1.id, {
    claim: '把报修分成「能当天完成」和「需要等零件」两类，等待就变得可预期。',
    body: '## 现场\n雨天午后，师傅先用十二分钟完成检查，再决定能否当天交付。',
    gap: '缺一个具体的等待时间读数',
  });
  const ch2 = await addChapter(owner, project.id, '为什么确认环节总被跳过');
  await updateChapter(owner, ch2.id, {
    claim: '确认被当成多余的手续，直到返工才被发现。',
    gap: '需要一个反例',
  });
  await appendMessage({
    ownerId: owner, projectId: project.id, role: 'user', source: 'user',
    content: '我想写的是：第一次带团队做发布，事情为什么会失控。',
  });
  await appendMessage({
    ownerId: owner, projectId: project.id, role: 'agent', source: 'ai',
    agentRole: 'editor-in-chief', content: '你提到的那次发布，最先是在哪一个确认环节开始失控的？',
  });
  await addIdeaCard({
    ownerId: owner, projectId: project.id, tag: 'scene',
    content: '雨天午后，师傅用十二分钟完成检查，先确认零件再决定能否当天完成。',
    source: 'user', sourceRef: '', supports: '', counter: '',
    objectType: 'experience', status: 'confirmed',
  });
  await addIdeaCard({
    ownerId: owner, projectId: project.id, tag: 'mechanism',
    content: '把报修分为两类，等待时间因此可以预期。',
    source: 'confirmed', sourceRef: '', supports: '', counter: '',
    objectType: 'claim', status: 'confirmed',
  });
  await ensureFirstRun({ ownerId: owner, projectId: project.id, openingText: '我想写的是：第一次带团队做发布，事情为什么会失控。' });
  await client.query(
    "update project_first_runs set status='completed', error='' where project_id=$1",
    [project.id],
  );
  await ensureProjectRevision(owner, project.id);
  const cookie = await signOwnerId(owner, secret);
  console.log(JSON.stringify({
    owner, projectId: project.id, chapterId: ch1.id, cookie,
  }));
} finally {
  await client.end();
}
