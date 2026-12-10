'use client';

import { useEffect, useRef, useState } from 'react';
import {
  isNeuralVoice,
  normalizeTranscript,
  pickNeuralVoice,
  speechFallbackText,
  type NeuralVoice,
} from '@/lib/speech';

/** 朗读按钮：只念神经音色，挑不到就把文字留在页面上，不拿机械音凑数。 */
export function SpeakButton({ text, label = '朗读' }: { text: string; label?: string }) {
  const [hint, setHint] = useState('');
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  function toggleSpeak() {
    // 朗读中点按钮是「停止」，不是 cancel 后立刻重播（深审 Should Fix）。
    if (speaking && typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    setHint('');
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setHint(speechFallbackText('unsupported'));
      return;
    }
    const synth = window.speechSynthesis;
    const voices = synth.getVoices() as SpeechSynthesisVoice[];
    if (voices.length === 0) {
      // 部分引擎首次异步装载音色列表，提示重试即可，不伪装成已读。
      setHint('音色列表尚未就绪，请稍后再点一次；文字已完整保留。');
      return;
    }
    const neural = pickNeuralVoice(
      voices.map((v) => ({ name: v.name, lang: v.lang, localService: v.localService })),
    );
    if (!neural) {
      setHint(speechFallbackText('no-neural'));
      return;
    }
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const matched = voices.find(
      (v) => v.name === neural.name && v.lang === neural.lang && isNeuralVoice(neural as NeuralVoice),
    );
    if (matched) utterance.voice = matched;
    utterance.lang = neural.lang;
    utterance.rate = 1;
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => {
      setSpeaking(false);
      setHint(speechFallbackText('error'));
    };
    setSpeaking(true);
    synth.speak(utterance);
  }

  return (
    <span className="speech-control">
      <button type="button" className="btn btn-quiet" onClick={toggleSpeak} aria-label={`${label}这段文字`}>
        {speaking ? '停止朗读' : label}
      </button>
      {hint && <span className="tiny muted" role="status">{hint}</span>}
    </span>
  );
}

type RecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function recognitionCtor(): (new () => RecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    SpeechRecognition?: new () => RecognitionLike;
    webkitSpeechRecognition?: new () => RecognitionLike;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** 语音输入按钮：口述转文字填进输入框，识别结果是原话，不做润色或改写。 */
export function VoiceInputButton({ onTranscript }: { onTranscript: (text: string) => void }) {
  const [listening, setListening] = useState(false);
  const [hint, setHint] = useState('');
  // 初始值与服务端渲染一致（false），客户端挂载后再探测，避免 hydration 不匹配。
  const [supported, setSupported] = useState(false);
  const activeRef = useRef<RecognitionLike | null>(null);

  useEffect(() => {
    setSupported(recognitionCtor() !== null);
    return () => {
      try { activeRef.current?.stop(); } catch { /* 已结束的识别无需再停 */ }
      activeRef.current = null;
    };
  }, []);

  function toggle() {
    setHint('');
    if (listening) {
      // 正在聆听时点击即停止，不重复启动新识别。
      try { activeRef.current?.stop(); } catch { /* 已结束 */ }
      activeRef.current = null;
      setListening(false);
      return;
    }
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setHint(speechFallbackText('unsupported'));
      return;
    }
    const recognition = new Ctor();
    activeRef.current = recognition;
    recognition.lang = 'zh-CN';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const first = event.results[0]?.[0];
      if (first?.transcript) {
        const text = normalizeTranscript(first.transcript);
        if (text) onTranscript(text);
      }
    };
    recognition.onerror = (event) => {
      setListening(false);
      setHint(
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? speechFallbackText('denied')
          : speechFallbackText('error'),
      );
    };
    recognition.onend = () => {
      activeRef.current = null;
      setListening(false);
    };
    try {
      recognition.start();
      setListening(true);
    } catch {
      setHint(speechFallbackText('error'));
    }
  }

  return (
    <span className="speech-control">
      <button
        type="button"
        className="btn btn-quiet"
        onClick={toggle}
        disabled={!supported}
        aria-label={listening ? '停止聆听' : '用语音说想法'}
      >
        {listening ? '停止聆听' : '语音输入'}
      </button>
      {hint && <span className="tiny muted" role="status">{hint}</span>}
    </span>
  );
}
