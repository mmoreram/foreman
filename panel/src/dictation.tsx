import { useEffect, useRef, useState } from 'preact/hooks';

// The browser's own speech recognition (Web Speech API): Chrome, Edge and Safari have it, Firefox
// doesn't. Chrome and Edge send the audio to their servers to transcribe it.
const Recognition: (new () => any) | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

const ERRORS: Record<string, string> = {
  'not-allowed': 'El navegador no deja usar el micrófono: permítelo en el candado de la barra de direcciones.',
  'service-not-allowed': 'El navegador no deja usar el micrófono: permítelo en el candado de la barra de direcciones.',
  'audio-capture': 'No encuentro ningún micrófono.',
  network: 'El dictado de este navegador necesita conexión a internet.',
};

/**
 * A microphone button that dictates into a text box: what you say goes after what was already
 * written, live, and you can fix it before sending. Renders nothing where the browser can't.
 */
export function DictateButton(props: { value: string; onChange: (text: string) => void; onError: (message: string) => void; disabled?: boolean }) {
  const [listening, setListening] = useState(false);
  const rec = useRef<any>(null);
  // The latest props, for the recognition's callbacks.
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => () => rec.current?.abort(), []);
  const abort = () => {
    const r = rec.current;
    rec.current = null;
    r?.abort();
  };
  // Sending (or anything else that disables it) cuts the dictation, and what it still hears is dropped.
  useEffect(() => {
    if (props.disabled) abort();
  }, [props.disabled]);
  if (!Recognition) return null;

  const start = () => {
    const r = new Recognition();
    r.lang = 'es-ES';
    r.continuous = true;
    r.interimResults = true;
    const before = latest.current.value.trimEnd();
    const base = before ? `${before} ` : '';
    r.onresult = (e: any) => {
      if (rec.current !== r) return;
      let text = '';
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      latest.current.onChange(base + text.trim());
    };
    r.onerror = (e: any) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') latest.current.onError(ERRORS[e.error] ?? `El dictado ha fallado (${e.error}).`);
    };
    r.onend = () => {
      if (rec.current === r) rec.current = null;
      setListening(false);
    };
    rec.current = r;
    r.start();
    setListening(true);
    latest.current.onError('');
  };

  return (
    <button
      type="button"
      class={`dictate ${listening ? 'on' : ''}`}
      disabled={props.disabled && !listening}
      onClick={() => (listening ? rec.current?.stop() : start())}
      aria-pressed={listening}
      title={
        listening
          ? 'Escuchando: pulsa para parar'
          : 'Dictar con el micrófono. El navegador transcribe el audio (Chrome y Edge, en sus servidores).'
      }
    >
      {listening ? '● Parar' : '🎤 Dictar'}
    </button>
  );
}
