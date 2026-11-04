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
      <MicIcon listening={listening} />
      {listening ? 'Parar' : 'Dictar'}
    </button>
  );
}

/**
 * A studio microphone drawn by hand: a capsule with a grille, its cradle and stand, in the text's
 * colour. While it listens, two sound arcs pulse beside it.
 */
function MicIcon(props: { listening: boolean }) {
  return (
    <svg class="mic-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <rect x="8.5" y="2.75" width="7" height="11.5" rx="3.5" />
      <path d="M8.5 7h2.2M8.5 9.6h2.2M13.3 7h2.2M13.3 9.6h2.2" stroke-width="1.2" opacity="0.7" />
      <path d="M5.5 11.25a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.75v3.5M8.75 21.25h6.5" />
      {props.listening && (
        <g class="mic-waves" stroke-width="1.4">
          <path d="M2.5 8.5a5 5 0 0 0 0 5" />
          <path d="M21.5 8.5a5 5 0 0 1 0 5" />
        </g>
      )}
    </svg>
  );
}
