type Results = ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
export interface Dictation {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: { results: Results }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}
type Recognition = new () => Dictation;

export function speechEngine(): Recognition | undefined {
  const browser = window as Window & { SpeechRecognition?: Recognition; webkitSpeechRecognition?: Recognition };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

// Each event contains the whole current session, including previously finalised words.
export function transcript(base: string, results: Results) {
  const words = Array.from(results, result => result[0].transcript.trim()).filter(Boolean).join(" ");
  return words ? [base.trimEnd(), words].filter(Boolean).join(" ") : base;
}

export function speechError(code: string) {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed": return "Consenti il microfono per questo sito e riprova.";
    case "audio-capture": return "Microfono non disponibile. Controlla che sia collegato.";
    case "no-speech": return "Non ho sentito la voce. Puoi riprovare.";
    case "network": return "Dettatura interrotta. Verifica la connessione e riprova.";
    default: return "Dettatura non disponibile. Puoi scrivere o usare il microfono della tastiera.";
  }
}
