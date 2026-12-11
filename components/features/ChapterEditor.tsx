'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { saveChapterAction, adoptDraftAction } from '@/app/studio/actions';
import { checkChapter, gateSummary } from '@/lib/standard/gates';
import { buildBrief, type CoachProject } from '@/lib/coach/engine';
import type { EditorialRule } from '@/lib/standard/rules';
import type { ViewMessage } from '@/components/features/workbench-view';
import { type SaveView, reduceSave, saveLabel, needsLeaveWarning } from '@/lib/editor-save';
import { useDrawerFocus } from '@/lib/use-drawer-focus';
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
  /** UX-4/UX-7.3 本章草稿（按 target_chapter_id 过滤）；作者主动采纳才追加，绝不覆盖 */
  drafts?: ViewMessage[];
  /** 未分配章节的历史草稿：必须作者显式指派到本章才可采纳，不自动绑定 */
  unassignedDrafts?: ViewMessage[];
  /** 服务端已采纳的草稿 id，刷新后仍禁用采纳入口 */
  adoptedIds?: string[];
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
  unassignedDrafts = [],
  adoptedIds: initialAdoptedIds = [],
}: Props) {
  const [title, setTitle] = useState(chapter.title);
  const [claim, setClaim] = useState(chapter.claim);
  const [body, setBody] = useState(chapter.body);
  const [save, setSave] = useState<SaveView>({ state: 'dirty', savedAt: '', error: '' });
  const [focusMode, setFocusMode] = useState(false);
  const [adoptedIds, setAdoptedIds] = useState<string[]>(initialAdoptedIds);
  // UX-6：移动端侧栏抽屉，默认收起；进入专注时自动关闭，二者互斥。
  const [mobileAside, setMobileAside] = useState<EditorAside>('none');
  const chaptersPanelRef = useRef<HTMLElement | null>(null);
  const coachingPanelRef = useRef<HTMLElement | null>(null);
  const closeAside = useCallback(() => setMobileAside('none'), []);
  // UX-7.5：抽屉打开时焦点进入、Tab 限制在内、Escape 关闭、焦点返回、滚动恢复。
  // 两个抽屉互斥，把 hook 挂到当前打开的面板 ref 上（面板未打开时 ref.current 为 null）。
  useDrawerFocus(
    mobileAside !== 'none',
    mobileAside === 'chapters' ? chaptersPanelRef : coachingPanelRef,
    closeAside,
  );
  const dirty = useRef(false);
  // 保存版本号：编辑会让在途回执过期，避免用旧内容的结果把新内容误标为 saved。
  const saveVersion = useRef(0);
  const contentRef = useRef({ title: chapter.title, claim: chapter.claim, body: chapter.body });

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

  // UX-7.3：自动保存与 Ctrl+S 走同一入口，同一套四态状态机。
  // 内容快照用 ref 读取最新值，避免闭包捕获过期内容；版本号丢弃编辑前的过期回执。
  const persist = useCallback(async () => {
    const version = ++saveVersion.current;
    const snapshot = { ...contentRef.current };
    dirty.current = false;
    setSave((v) => reduceSave(v, { type: 'save-start' }));
    try {
      const result = await saveChapterAction(chapter.id, snapshot);
      if (version !== saveVersion.current) return; // 期间又编辑了，回执作废
      if (!result.ok) {
        dirty.current = true;
        setSave((v) => reduceSave(v, { type: 'save-fail', reason: result.message }));
        return;
      }
      setSave((v) => reduceSave(v, {
        type: 'save-ok',
        at: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      }));
    } catch (err) {
      if (version !== saveVersion.current) return;
      dirty.current = true;
      setSave((v) => reduceSave(v, {
        type: 'save-fail',
        reason: err instanceof Error ? err.message : '网络错误',
      }));
    }
  }, [chapter.id]);

  useEffect(() => {
    if (!dirty.current) return;
    const timer = setTimeout(() => { void persist(); }, 900);
    return () => clearTimeout(timer);
  }, [title, claim, body, persist]);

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
        void persist();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [persist]); // persist 用 ref 读最新内容，只随 chapter.id 稳定

  // UX-7.3：未保存内容离开页面前提醒，避免无提示丢失。
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!needsLeaveWarning(save.state)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [save.state]);

  /** 任何正文编辑：同步内容 ref、置脏、进入 dirty（旧的 saved 立即失效）。 */
  function mark(patch: Partial<{ title: string; claim: string; body: string }>) {
    Object.assign(contentRef.current, patch);
    saveVersion.current += 1; // 让任何在途回执作废
    dirty.current = true;
    setSave((v) => reduceSave(v, { type: 'edit' }));
  }

  /**
   * UX-7.3：服务端幂等采纳草稿。正文更新与采纳记录在服务端同事务完成，
   * 客户端只在服务端确认后同步最新正文并标记已采纳，防重复追加。
   */
  async function adoptDraft(draft: ViewMessage) {
    if (adoptedIds.includes(draft.id)) return;
    const result = await adoptDraftAction(projectId, chapter.id, draft.id);
    if (!result.ok) {
      setSave((v) => reduceSave(v, { type: 'save-fail', reason: result.message }));
      return;
    }
    if (typeof result.body === 'string') {
      mark({ body: result.body });
      setBody(result.body);
    }
    if (!result.already) setAdoptedIds((ids) => [...ids, draft.id]);
    else setAdoptedIds((ids) => (ids.includes(draft.id) ? ids : [...ids, draft.id]));
    // 采纳已由服务端落库并同步正文，不需要再走一次「保存正文」的自动保存。
    saveVersion.current += 1;
    dirty.current = false;
    setSave((v) => reduceSave(v, {
      type: 'save-ok',
      at: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    }));
  }

  /** 草稿卡片：本章草稿直接采纳；未分配草稿显式「指派到本章并采纳」。 */
  function renderDraft(draft: ViewMessage, unassigned: boolean) {
    const adopted = adoptedIds.includes(draft.id);
    return (
      <details key={draft.id} className="card card-tight" style={{ padding: 10 }}>
        <summary style={{ cursor: 'pointer', fontSize: 13 }}>
          草稿 · 依据 {draft.trace.length} 条{unassigned ? ' · 未分配章节' : ''}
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
          onClick={() => void adoptDraft(draft)}
          disabled={adopted}
          style={{ marginTop: 8, padding: '3px 10px', fontSize: 12 }}
        >
          {adopted ? '已追加到正文' : unassigned ? '指派到本章并采纳' : '采纳到正文末尾'}
        </button>
      </details>
    );
  }

  const prev = siblings.find((s) => s.idx === chapter.idx - 1);
  const next = siblings.find((s) => s.idx === chapter.idx + 1);

  return (
    <div
      className={`${focusMode ? 'workspace workspace-focus' : 'workspace'} editor-mobile-root`}
      data-aside={mobileAside}
    >
      {!focusMode && (
      <aside
        ref={chaptersPanelRef}
        className={`workspace-side editor-mobile-aside${mobileAside === 'chapters' ? ' is-open' : ''}`}
        id="editor-aside-chapters"
        aria-label="章节列表"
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
                mark({ title: event.target.value });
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
            <span
              className="tiny muted"
              aria-live="polite"
              data-save-state={save.state}
              style={save.state === 'error' ? { color: 'var(--inst-coral)' } : undefined}
            >
              {saveLabel(save)}
            </span>
            {save.state === 'error' && (
              <button type="button" className="btn btn-quiet" onClick={() => void persist()}>
                重试保存
              </button>
            )}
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
              mark({ claim: event.target.value });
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
              mark({ body: event.target.value });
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
        ref={coachingPanelRef}
        className={`workspace-side editor-mobile-aside${mobileAside === 'coaching' ? ' is-open' : ''}`}
        id="editor-aside-coaching"
        aria-label="朱批与教练意见"
        style={{ display: 'grid', gap: 20 }}
      >
        {drafts.length > 0 && (
          <section className="card card-tight" style={{ padding: 12 }}>
            <span className="inst-k">本章草稿 · AI 生成</span>
            <p className="tiny muted" style={{ marginTop: 6 }}>
              带依据、且属于本章的草稿。采纳只追加到正文末尾，不覆盖你已经写的内容；
              服务端会记住采纳状态，刷新和重复点击都不会重复插入。
            </p>
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              {drafts.map((draft) => renderDraft(draft, false))}
            </div>
          </section>
        )}
        {unassignedDrafts.length > 0 && (
          <section className="card card-tight" style={{ padding: 12 }}>
            <span className="inst-k">未分配章节的历史草稿 · {unassignedDrafts.length} 条</span>
            <p className="tiny muted" style={{ marginTop: 6 }}>
              这些草稿生成时没有指定章节，按纪律不会自动绑定到本章。
              确认要放进本章，再点下面的「指派到本章并采纳」。
            </p>
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              {unassignedDrafts.map((draft) => renderDraft(draft, true))}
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
