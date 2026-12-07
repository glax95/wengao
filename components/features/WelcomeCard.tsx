import Link from 'next/link';

export interface WelcomeCardProps {
  title: string;
  description: string;
  href: string;
  linkText: string;
}

/** 首页引导卡片：只放真实存在的内部路径，不造功能入口。 */
export function WelcomeCard({ title, description, href, linkText }: WelcomeCardProps) {
  return (
    <section className="card card-tight">
      <p className="eyebrow">WENGAO / ENTRY</p>
      <h2 style={{ marginTop: 8, fontSize: 18 }}>{title}</h2>
      <p className="small" style={{ marginTop: 8, color: 'var(--inst-dim)' }}>
        {description}
      </p>
      <Link className="btn btn-ghost" href={href} style={{ marginTop: 14 }}>
        {linkText} →
      </Link>
    </section>
  );
}
