import type { Metadata } from 'next';
import { PreferencesPanel } from '@/components/features/PreferencesPanel';
import { LlmSettingsPanel } from '@/components/features/LlmSettingsPanel';
import { ReminderSettingsPanel } from '@/components/features/ReminderSettingsPanel';
import { TimezonePanel } from '@/components/features/TimezonePanel';
import { SpeakButton } from '@/components/features/Speech';

export const metadata: Metadata = {
  title: '设置',
  description: '黑白双主题、字号调节、模型接入与用量，偏好存在本机浏览器。',
};

export default function SettingsPage() {
  return (
    <main className="instrument-page">
      <div className="inst-topbar">
        <span className="inst-topbar-id">WENGAO / SETTINGS</span>
        <span className="inst-topbar-status">DISPLAY · MODEL · USAGE</span>
      </div>

      <section className="inst-screen" aria-labelledby="settings-title">
        <aside className="inst-rail">
          <span className="inst-k">CONTROL ROOM</span>
          <strong className="inst-num">
            03<small>/项</small>
          </strong>
          <p className="inst-rail-note">
            主题
            <br />
            字号
            <br />
            模型
          </p>
          <div className="inst-meter" aria-hidden="true">
            <i />
          </div>
          <span className="inst-k">LOCAL · ENCRYPTED</span>
        </aside>

        <div className="inst-main">
          <div className="inst-head">
            <h1 id="settings-title">
              把工作台调成<em>你读得下去的样子。</em>
            </h1>
            <span className="inst-k">LIGHT / DARK / TYPE / MODEL</span>
          </div>
          <p className="small" style={{ marginTop: 10 }}>
            主题与字号存在本机浏览器，刷新后保留；自备 Key 存在服务端密文里，任何页面都不回显。
          </p>
          <div style={{ marginTop: 12 }}>
            <SpeakButton text="主题与字号存在本机浏览器，刷新后保留；自备 Key 存在服务端密文里。" label="朗读说明" />
          </div>
        </div>
      </section>

      <TimezonePanel />
      <PreferencesPanel />
      <LlmSettingsPanel />
      <ReminderSettingsPanel />
    </main>
  );
}
