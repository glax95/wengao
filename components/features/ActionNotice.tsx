type Props = {
  notice?: string | undefined;
  error?: string | undefined;
};

/** Server Action 通过 URL 回传的轻量反馈；成功与失败都要让用户看见。 */
export function ActionNotice({ notice, error }: Props) {
  const text = error || notice;
  if (!text) return null;
  return (
    <div className={`action-notice${error ? ' action-notice-error' : ''}`} role={error ? 'alert' : 'status'}>
      <span className="inst-k">{error ? 'FAILED' : 'SAVED'}</span>
      <span>{text}</span>
    </div>
  );
}
