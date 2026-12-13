import { getOwnerId } from '@/lib/auth/session';
import { getHomeSnapshot } from '@/lib/repo/home';
import { LandingHome } from '@/components/features/LandingHome';
import { WorkspaceHome } from '@/components/features/WorkspaceHome';

/**
 * 首页分流：新用户看落地页，老用户看工作台。
 *
 * 「新 / 老」只看当前 owner 名下是否有真实数据（项目 / 写作任务 / 记录 / 选题），
 * 不看 cookie——middleware 会给每个首次访问的浏览器签发匿名 owner。
 * middleware 已把新 cookie 写进本次请求，所以这里读到的是同一个 owner。
 *
 * 数据归属始终围绕 ownerId；将来接入用户系统只需把 getOwnerId 换成登录态解析，
 * 本页与工作台展示都不用改。
 */
export default async function HomePage() {
  const ownerId = await getOwnerId();
  if (!ownerId) return <LandingHome />;

  const snapshot = await getHomeSnapshot(ownerId);
  if (snapshot.audience === 'returning') return <WorkspaceHome snapshot={snapshot} />;
  return <LandingHome />;
}
