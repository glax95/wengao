'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { saveChapterAction } from '@/app/studio/actions';
import { checkChapter, gateSummary } from '@/lib/standard/gates';
import { buildBrief, type CoachProject } from '@/lib/coach/engine';
import type { EditorialRule } from '@/lib/standard/rules';
import type { ViewMessage } from '@/components/features/workbench-view';
import { appendDraftToBody } from '@/lib/editor-draft';
import type { EditorAside } from '@/lib/mobile-view';

type Sibling = { id: string; idx: number; title: string; ready: boolean };

type Props = {
  projectId: string;
  coachProject: CoachProject;
  chapter: {
    id: string;
    idx: number;
    title: string;
    claim: string;
    body: string;
    gap: string;
  };
  siblings: Sibling[];
  isFirstChapter: boolean;
  /** 这本书当前启用的规则：客户端即时判定与服务端保存必须用同一份 */
  rules: EditorialRule[];
  /** P5 条件触发的实验提示：服务端确定性判定后传入，不常驻、不弹窗；L0 不传 */
  ablationOffer?: { ruleId: string; reason: string } | undefined;
  /** UX-4 带 trace 的 AI 草稿建议；作者主动采纳才追加进正文，绝不覆盖 */
  drafts?: ViewMessage[];
};

/**
 * 章节编辑器。
 *
 * 左边是章，中间是稿纸，右边是朱批。
 * 所有判定都在浏览器里即时算（同一份纯函数），保存时服务端再算一遍，
 * 所以「看到的」和「存下的」不会打架。
 */
export function ChapterEditor({
  projectId,
  coachProject,
  chapter,
  siblings,
  isFirstChapter,
  rules,
  ablationOffer,
  drafts = [],
}: Props) {
  const [title, setTitle] = useState(chapter.title);
  const [claim, setClaim] = useState(chapter.claim);
  const [body, setBody] = useState(chapter.body);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [focusMode, setFocusMode] = useState(false);
  const [adoptedIds, setAdoptedIds] = useState<string[]>([]);
  // UX-6：移动端侧栏抽屉，默认收起；进入专注时自动关闭，二者互斥。
  const [mobileAside, setMobileAside] = useState<EditorAside>('none');
  const dirty = useRef(false);

  const report = useMemo(
    () =>
      checkChapter({
        claim,
        body,
        isFirstChapter,
        frameworkName: coachProject.frameworkName,
      },
      rules,
    ),
    [claim, body, isFirstChapter, coachProject.frameworkName, rules],
  );

  const brief = useMemo(
    () =>
      buildBrief({
        project: coachProject,
        chapter: { idx: chapter.idx, title, claim, body, gap: chapter.gap },
        report,
        chapterCount: siblings.length,
        rules,
      }),
    [coachProject, chapter.idx, chapter.gap, title, claim, body, report, siblings.length, rules],
  );

  useEffect(() => {
    if (!dirty.current) return;
    const timer = setTimeout(async () => {
      setSaving(true);
      const result = await saveChapterAction(chapter.id, { title, claim, body });
      setSaving(false);
      if (result.ok) {
        setError('');
        setSavedAt(
          new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
        );
      } else {
        setError(result.message);
      }
    }, 900);
    return () => clearTimeout(timer);
  }, [title, claim, body, chapter.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setMobileAside('none');
        setFocusMode((v) => !v);
        return;
      }
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveChapterAction(chapter.id, { title, claim, body }).then((result) => {
          setSavedAt(
            new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
          );
          if (!result.ok) setError(result.message);
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chapter.id, title, claim, body]);

  /** UX-4：采纳草稿只追加到正文末尾，不覆盖作者已写内容；mark 触发自动保存。 */
  function adoptDraft(draft: ViewMessage) {
    if (adoptedIds.includes(draft.id)) return;
    setBody((prev) => appendDraftToBody(prev, draft.content));
    setAdoptedIds((ids) => [...ids, draft.id]);
    mark();
  }

  const mark = () => {
    dirty.current = true;
  };

  const prev = siblings.find((s) => s.idx === chapter.idx - 1);
  const next = siblings.find((s) => s.idx === chapter.idx + 1);

  return (
    <div
      className={`${focusMode ? 'workspace workspace-focus' : 'workspace'} editor-mobile-root`}
      data-aside={mobileAside}
    >
      {!focusMode && (
      <aside
        className={`workspace-side editor-mobile-aside${mobileAside === 'chapters' ? ' is-open' : ''}`}
        id="editor-aside-chapters"
      >
        <p className="eyebrow" style={{ marginBottom: 10 }}>
          章节
        </p>
        <nav className="rail" aria-label="章节列表">
          {siblings.map((item) => (
            <Link
              key={item.id}
              href={`/studio/${projectId}/chapter/${item.id}`}
              className="rail-item"
              data-active={item.id === chapter.id}
            >
              <span className="rail-dot" data-state={item.ready ? 'pass' : 'fail'} />
              <span className="rail-idx">{String(item.idx).padStart(2, '0')}</span>
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {item.title || '未命名'}
              </span>
            </Link>
          ))}
        </nav>
        <Link
          className="btn btn-quiet"
          href={`/studio/${projectId}/outline`}
          style={{ marginTop: 10, paddingLeft: 10 }}
        >
          + 章纲
        </Link>
      </aside>
      )}

      <div style={{ minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            gap: 12,
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flex: 1, minWidth: 240 }}>
            <span className="mono tiny muted" style={{ whiteSpace: 'nowrap' }}>
              第 {chapter.idx} 章
            </span>
            <input
              className="input"
              value={title}
              onChange={(event) => {
                mark();
                setTitle(event.target.value);
              }}
              placeholder="章标题：给结论，不提问"
              maxLength={60}
              aria-label="章标题"
              style={{
                fontFamily: 'var(--font-sans)',
                fontSize: 17,
                border: '1px solid transparent',
                background: 'transparent',
                padding: '4px 6px',
              }}
            />
          </div>
          <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <span className="tiny muted" aria-live="polite">
              {saving ? '保存中…' : savedAt ? `已保存 ${savedAt}` : '自动保存'}
              {error ? ` · ${error}` : ''}
            </span>
            <button
              type="button"
              className="btn btn-quiet editor-mobile-toggle"
              aria-expanded={mobileAside === 'chapters'}
              aria-controls="editor-aside-chapters"
              onClick={() => setMobileAside((v) => (v === 'chapters' ? 'none' : 'chapters'))}
            >
              章节
            </button>
            <button
              type="button"
              className="btn btn-quiet editor-mobile-toggle"
              aria-expanded={mobileAside === 'coaching'}
              aria-controls="editor-aside-coaching"
              onClick={() => setMobileAside((v) => (v === 'coaching' ? 'none' : 'coaching'))}
            >
              朱批
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setMobileAside('none');
                setFocusMode((v) => !v);
              }}
              aria-pressed={focusMode}
              title="专注模式：收起左右栏，只留正文（Ctrl/Cmd + Shift + F）"
              style={{ padding: '3px 10px', fontSize: 12 }}
            >
              {focusMode ? '退出专注' : '专注模式'}
            </button>
          </span>
        </div>

        <div className="field" style={{ marginBottom: 14 }}>
          <span className="label">
            本章要点
            <span className="label-note">30–60 字，第一行就要给结论</span>
            <span
              className="counter"
              data-state={report.claimHan === 0 ? undefined : report.claimHan >= 30 && report.claimHan <= 60 ? 'good' : 'bad'}
              style={{ marginLeft: 'auto' }}
            >
              {report.claimHan} 字
            </span>
          </span>
          <textarea
            className="textarea"
            value={claim}
            onChange={(event) => {
              mark();
              setClaim(event.target.value);
            }}
            placeholder="一句话说清这一章给读者什么。写成一个能被反驳的判断。"
            maxLength={300}
            rows={2}
            style={{ fontFamily: 'var(--font-sans)', fontSize: 15.5, minHeight: 68 }}
          />
        </div>

        <div className="manuscript">
          <textarea
            value={body}
            onChange={(event) => {
              mark();
              setBody(event.target.value);
            }}
            placeholder={
              '从这里开始写你的正文。\n\n## 小节标题（至少 3 个，最后一个写成「## 本章小结」）\n\n先写一个具体场景：时间、地点、在场的人、发生了什么。然后回答：为什么会这样。'
            }
            spellCheck={false}
            aria-label="正文"
          />
        </div>

        <div
          style={{
            display: 'flex',
            gap: 14,
            alignItems: 'center',
            marginTop: 10,
            flexWrap: 'wrap',
          }}
        >
          <span className="mono tiny muted">
            {report.hanCount} 字 · {report.headings.length} 个小节
          </span>
          <span className="tiny muted">{gateSummary(report)}</span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {prev ? (
              <Link className="btn btn-quiet" href={`/studio/${projectId}/chapter/${prev.id}`}>
                ← 上一章
              </Link>
            ) : null}
            {next ? (
              <Link className="btn btn-quiet" href={`/studio/${projectId}/chapter/${next.id}`}>
                下一章 →
              </Link>
            ) : null}
          </span>
        </div>

        {report.aiClang.length > 0 ? (
          <div
            className="card card-tight"
            style={{ marginTop: 14, background: 'var(--inst-panel-2)', borderColor: 'var(--inst-coral)' }}
          >
            <p className="tiny" style={{ color: 'var(--inst-coral)', letterSpacing: '0.08em' }}>
              AI 腔命中 {report.aiClang.length} 处
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
              {report.aiClang.slice(0, 6).map((hit, index) => (
                <span
                  key={`${hit.kind}-${index}`}
                  className="badge badge-fail"
                  title={`${hit.kind} · 第 ${hit.index} 字`}
                >
                  {hit.text.length > 14 ? `${hit.text.slice(0, 14)}…` : hit.text}
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {/* UX-6：移动端抽屉遮罩，点击收起；桌面隐藏 */}
      <button
        type="button"
        className="editor-mobile-scrim"
        aria-label="关闭侧栏"
        tabIndex={mobileAside === 'none' ? -1 : 0}
        onClick={() => setMobileAside('none')}
      />

      {!focusMode && (
      <aside
        className={`workspace-side editor-mobile-aside${mobileAside === 'coaching' ? ' is-open' : ''}`}
        id="editor-aside-coaching"
        style={{ display: 'grid', gap: 20 }}
      >
        {drafts.length > 0 && (
          <section className="card card-tight" style={{ padding: 12 }}>
            <span className="inst-k">草稿建议 · AI 生成</span>
            <p className="tiny muted" style={{ marginTop: 6 }}>
              下面是带依据的草稿。采纳只会追加到正文末尾，不覆盖你已经写的内容。
            </p>
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              {drafts.map((draft) => {
                const adopted = adoptedIds.includes(draft.id);
                return (
                  <details key={draft.id} className="card card-tight" style={{ padding: 10 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 13 }}>
                      草稿 · 依据 {draft.trace.length} 条
                      {adopted ? ' · 已采纳' : ''}
                    </summary>
                    <p className="small" style={{ marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.75 }}>
                      {draft.content}
                    </p>
                    <p className="tiny muted" style={{ marginTop: 6 }}>
                      来源：{draft.trace.slice(0, 4).join(' / ') || '未标注'}
                    </p>
                    <button
                      type="button"
                      className="btn btn-quiet"
                      onClick={() => adoptDraft(draft)}
                      disabled={adopted}
                      style={{ marginTop: 8, padding: '3px 10px', fontSize: 12 }}
                    >
                      {adopted ? '已追加到正文' : '采纳到正文末尾'}
                    </button>
                  </details>
                );
              })}
            </div>
          </section>
        )}
        {ablationOffer && (
          <section className="card ablation-offer">
            <p className="inst-k">ABLATION / 实验机会</p>
            <p className="small" style={{ marginTop: 6 }}>{ablationOffer.reason}</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <Link href={`/studio/${projectId}/ablation`} className="btn btn-quiet">开始对照实验</Link>
            </div>
          </section>
        )}
        <section className="coach">
          <p className="coach-title">
            <span aria-hidden="true">教练追问</span>
            <span className="tiny muted" style={{ letterSpacing: 0, fontFamily: 'var(--font-sans)' }}>
              {brief.verdict}
            </span>
          </p>

          {brief.marks.length === 0 ? (
            <p className="small muted" style={{ marginTop: 12 }}>
              这一章暂时挑不出硬伤。往下写，或者去审校页做一次独立判定。
            </p>
          ) : (
            brief.marks.map((item, index) => (
              <div className="coach-mark" key={`${item.ruleId}-${index}`}>
                <p className="coach-quote">{item.quote}</p>
                <p className="coach-issue">{item.issue}</p>
                <p className="coach-question">{item.question}</p>
              </div>
            ))
          )}

          <div className="coach-next">
            <strong>下一步：</strong>
            {brief.next}
          </div>
        </section>

        <section>
          <details>
            <summary
              style={{
                cursor: 'pointer',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                gap: 8,
              }}
            >
              <span className="eyebrow">门禁</span>
              <span className="tiny muted">
                {report.passCount} 过 / {report.failCount} 未过
              </span>
            </summary>
            <div className="gate-list" style={{ marginTop: 8 }}>
              {report.items.map((item) => (
                <div className="gate-item" key={item.key} data-level={item.level}>
                  <span className="gate-mark">
                    {item.level === 'pass' ? '✓' : item.level === 'warn' ? '!' : '×'}
                  </span>
                  <span className="gate-label">{item.label}</span>
                  <span className="gate-detail">{item.detail}</span>
                  {item.level !== 'pass' && item.hint ? (
                    <span className="gate-hint">{item.hint}</span>
                  ) : null}
                </div>
              ))}
            </div>
          </details>
        </section>

        <section>
          <p className="eyebrow" style={{ marginBottom: 8 }}>
            追问
          </p>
          <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 10 }}>
            {brief.questions.map((question) => (
              <li key={question} className="small" style={{ color: 'var(--inst-dim)', lineHeight: 1.75 }}>
                {question}
              </li>
            ))}
          </ol>
          <Link
            className="btn btn-ghost"
            href={`/studio/${projectId}/interview`}
            style={{ marginTop: 12, width: '100%' }}
          >
            带着这些问题去访谈
          </Link>
        </section>
      </aside>
      )}
    </div>
  );
}
