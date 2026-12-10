import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="shell" style={{ paddingTop: 72, paddingBottom: 96 }}>
      <div className="inst-topbar">
        <span className="inst-topbar-id">WENGAO / NOT FOUND</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          404
        </span>
      </div>
      <section className="card" style={{ padding: 28, maxWidth: 640 }}>
        <span className="inst-k">ROUTE / 404</span>
        <h1 className="display-sm" style={{ fontSize: 28, margin: '12px 0 10px' }}>
          这本稿子不在这里
        </h1>
        <p className="small muted" style={{ lineHeight: 1.8 }}>
          可能是地址写错了，也可能是这篇稿子属于另一个浏览器身份。问稿没有账号体系，
          不同浏览器的稿子互相不可见。回到「我的稿子」继续写作即可。
        </p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 20 }}>
          <Link href="/studio" className="btn btn-primary">
            回到我的稿子
          </Link>
          <Link href="/" className="btn btn-quiet">
            回首页
          </Link>
        </div>
      </section>
    </main>
  );
}
