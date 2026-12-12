/**
 * P11.1 分类体系回归（纯函数，不连库、不调模型）。
 * 覆盖：四形态/六目的/七渠道族、主次目的约束、research 专用、convert 约束。
 */
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
const taxonomy = await import('../lib/p11/taxonomy.ts');
const { parseWritingTaskProfile } = await import('../lib/p11/profile.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}
function rejects(profile, msg) {
  let threw = false;
  try { parseWritingTaskProfile(profile); } catch { threw = true; }
  assert(threw, msg);
}

const base = {
  contentForm: 'long_form',
  primaryPurpose: 'share',
  channelFamily: 'general',
  audience: { description: '中小企业老板' },
  constraints: {},
};

assert(taxonomy.CONTENT_FORMS.length === 4, '内容形态必须恰好四类');
assert(taxonomy.PURPOSES.length === 6, '写作目的必须恰好六类');
assert(taxonomy.CHANNEL_FAMILIES.length === 7, '渠道族必须恰好七类');
assert([...taxonomy.CONTENT_FORMS, ...taxonomy.PURPOSES, ...taxonomy.CHANNEL_FAMILIES].every((c) => c.label.length > 0), '每个分类都要有中文名');
ok('分类目录：4 形态 / 6 目的 / 7 渠道族，中文名齐全');

assert(taxonomy.validateClassification({ contentForm: 'long_form', primaryPurpose: 'share' }).ok, '基础分类合法');
assert(taxonomy.validateClassification({ contentForm: 'course', primaryPurpose: 'share', secondaryPurpose: 'teach' }).ok, 'course 主目的不强制 teach');
assert(!taxonomy.validateClassification({ contentForm: 'course', primaryPurpose: 'share', secondaryPurpose: 'share' }).ok, '主次目的不得相同');
assert(!taxonomy.validateClassification({ contentForm: 'long_form', primaryPurpose: 'research' }).ok, 'research 不得用于普通长文');
assert(!taxonomy.validateClassification({ contentForm: 'course', primaryPurpose: 'share', secondaryPurpose: 'research' }).ok, 'research 也不得作为次目的泛化');
assert(taxonomy.validateClassification({ contentForm: 'research_document', primaryPurpose: 'research' }).ok, '研究文稿允许 research');
assert(taxonomy.blockTypesFor('spoken_script').includes('beat') && taxonomy.blockTypesFor('course').includes('lesson'), '形态有各自块类型');
ok('分类约束：主次目的、research 专用、形态块类型');

assert(parseWritingTaskProfile({ ...base }).primaryPurpose === 'share', '合法 Profile 通过');
rejects({ ...base, contentForm: 'other_form' }, '未知形态被拒');
rejects({ ...base, primaryPurpose: 'research' }, '长文 + research 被拒');
rejects({ ...base, primaryPurpose: 'share', secondaryPurpose: 'share' }, '重复目的被拒');
rejects({ ...base, audience: { description: '' } }, '受众描述不能为空');
ok('Profile Zod：非法形态/目的/重复目的/空受众均不落库');

const convert = { ...base, primaryPurpose: 'convert' };
rejects(convert, 'convert 缺价值承诺与 CTA 被拒');
rejects({ ...convert, constraints: { valuePromise: '省两小时' } }, 'convert 缺 CTA 被拒');
const conversion = parseWritingTaskProfile({
  ...convert,
  constraints: { valuePromise: '省两小时', callToAction: '预约咨询' },
});
assert(conversion.constraints.callToAction === '预约咨询', 'convert 完整约束通过');
assert(parseWritingTaskProfile({ ...base, contentForm: 'course', primaryPurpose: 'share', secondaryPurpose: 'teach' }).primaryPurpose === 'share', 'course 允许非强制 teach');
ok('convert：受众 + 价值承诺 + CTA 三者齐全才通过');

console.log(`ALL PASS: P11.1 分类体系（PASS ${passed} / FAIL ${failed}）`);
if (failed > 0) process.exit(1);
