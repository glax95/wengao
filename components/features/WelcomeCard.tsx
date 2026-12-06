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
    <section
      style={{
        border: '1px solid var(--line)',
        borderRadius: 12,
        padding: 20,
        margin: '24px 0',
      }}
    >
      <h2 style={{ marginTop: 0, fontSize: 18 }}>{title}</h2>
      <p style={{ color: 'var(--muted)' }}>{description}</p>
      <Link href={href}>{linkText}</Link>
    </section>
  );
}
