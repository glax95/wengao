'use client';

import { useEffect, useState } from 'react';
import {
  clearLlmKeyAction,
  loadSettings,
  saveLlmKeyAction,
  type SettingsResult,
} from '@/app/settings/actions';

/** 自备 Key 设置：密钥输入框只在提交时经 Server Action 上送，页面永不回显明文或密文。 */
export function LlmSettingsPanel() {
  const [view, setView] = useState({ baseUrl: '', model: '', hasKey: false, updatedAt: null as string | null });
  const [usage, setUsage] = useState('读取中…');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    loadSettings().then((data) => {
      if (!active) return;
      setView(data.view);
      setUsage(data.usage);
      setBaseUrl(data.view.baseUrl);
      setModel(data.view.model);
    }).catch(() => {
      if (active) setMessage('读取设置失败，请刷新重试');
    });
    return () => { active = false; };
  }, []);

  function apply(result: SettingsResult) {
    setView(result.view);
    setMessage(result.message);
    setUsage(result.view.hasKey ? '自备 Key · 不限额' : '读取中…');
    if (!result.view.hasKey) {
      loadSettings().then((data) => setUsage(data.usage)).catch(() => undefined);
    }
    setApiKey('');
  }

  async function save() {
    setMessage('保存中…');
    try {
      apply(await saveLlmKeyAction({ baseUrl, model, apiKey }));
    } catch {
      setMessage('保存失败，请重试');
    }
  }

  async function clear() {
    setMessage('清除中…');
    try {
      apply(await clearLlmKeyAction());
      setBaseUrl('');
      setModel('');
    } catch {
      setMessage('清除失败，请重试');
    }
  }

  return (
    <section className="inst-section" aria-labelledby="llm-title">
      <div className="inst-section-head">
        <span className="inst-k">SECTION 02 / MODEL</span>
        <h2 id="llm-title">模型接入</h2>
        <p>默认走免密钥通道，按作者每日限额；填自备 Key 后不限额，密钥服务端加密、页面不再显示。</p>
      </div>

      <div className="pref-row">
        <div className="pref-label">
          <strong>当前通道</strong>
          <span className="tiny muted">{view.hasKey ? '自备 Key · 不限额' : '免密钥 · 按日配额'}</span>
        </div>
        <span className="mono" style={{ fontSize: 13 }}>{usage}</span>
      </div>

      <div className="llm-form">
        <label className="field">
          <span>Base URL</span>
          <input
            className="input"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.example.com/v1"
            aria-label="模型 Base URL"
          />
        </label>
        <label className="field">
          <span>模型名</span>
          <input
            className="input"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="deepseek-v4-flash"
            aria-label="模型名"
          />
        </label>
        <label className="field">
          <span>{view.hasKey ? 'API Key（地址不变时留空可保留原密钥）' : 'API Key'}</span>
          <input
            className="input"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={view.hasKey ? '••••••••（留空保留）' : '粘贴你的密钥'}
            aria-label="API Key"
            autoComplete="off"
          />
        </label>
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <button type="button" className="btn" onClick={save} disabled={!baseUrl.trim()}>
          保存模型设置
        </button>
        {view.hasKey && (
          <button type="button" className="btn btn-danger" onClick={clear}>
            清除自备 Key
          </button>
        )}
      </div>
      {message && <p className="tiny muted" role="status" style={{ marginTop: 10 }}>{message}</p>}
    </section>
  );
}
