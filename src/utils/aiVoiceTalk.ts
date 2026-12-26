/**
 * Cross-platform Voice Talk & Voice Reply utilities for Insiderview AI.
 *
 * Works identically on Electron Desktop, Web Browser, and Mobile:
 *  - Mic capture via standard MediaRecorder (Opus/WebM) with 45s safety cap and clean track teardown.
 *  - Spoken AI replies via native SpeechSynthesis (Windows SAPI on Electron Desktop / OS TTS on Web),
 *    automatically stripping Markdown & code fences so spoken trading briefs sound natural.
 */

export interface RecordedAudioClip {
  base64: string;
  mimeType: string;
  durationMs: number;
  tooLarge?: boolean;
}

export interface ActiveMicSession {
  stop: () => Promise<RecordedAudioClip | null>;
  cancel: () => void;
}

const MAX_RECORDING_MS = 45_000;
const MAX_AUDIO_BLOB_BYTES = 700_000; // ~45s at 32 kbps Opus is ~180 KB; caps safely below 1 MB Worker JSON limit

let activeUtterance: SpeechSynthesisUtterance | null = null;
let pendingSpeakTimer: ReturnType<typeof setTimeout> | null = null;

export function isMicRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined'
  );
}

export function isVoiceReplySupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function pickBestAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // ignore unsupported query
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to encode recorded audio'));
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

export async function startMicVoiceRecording(
  onAutoStop?: (clip: RecordedAudioClip | null) => void,
): Promise<ActiveMicSession> {
  if (!isMicRecordingSupported()) {
    throw new Error('Microphone recording is not supported in this environment.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  const preferredMime = pickBestAudioMimeType();
  let recorder: MediaRecorder;
  const stopStreamTracks = () => {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  };
  try {
    recorder = preferredMime
      ? new MediaRecorder(stream, { mimeType: preferredMime, audioBitsPerSecond: 32_000 })
      : new MediaRecorder(stream, { audioBitsPerSecond: 32_000 });
  } catch {
    try {
      recorder = new MediaRecorder(stream);
    } catch (initErr) {
      stopStreamTracks();
      throw initErr;
    }
  }

  const chunks: BlobPart[] = [];
  const startedAt = Date.now();
  let stopped = false;
  let cancelled = false;
  let stopResolver: ((clip: RecordedAudioClip | null) => void) | null = null;
  let autoStopTimer: ReturnType<typeof setTimeout> | null = null;

  const releaseTracks = () => {
    if (autoStopTimer !== null) {
      clearTimeout(autoStopTimer);
      autoStopTimer = null;
    }
    stopStreamTracks();
  };

  recorder.ondataavailable = (evt: BlobEvent) => {
    if (evt.data && evt.data.size > 0) {
      chunks.push(evt.data);
    }
  };

  recorder.onstop = async () => {
    const durationMs = Math.max(0, Date.now() - startedAt);
    releaseTracks();
    if (cancelled || chunks.length === 0) {
      const pending = stopResolver;
      stopResolver = null;
      if (pending) pending(null);
      else if (!cancelled && onAutoStop) onAutoStop(null);
      return;
    }
    try {
      const rawMime = (recorder.mimeType || preferredMime || 'audio/webm').split(';')[0].trim();
      const mimeType = rawMime.startsWith('audio/') ? rawMime : 'audio/webm';
      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size < 256) {
        const pending = stopResolver;
        stopResolver = null;
        if (pending) pending(null);
        else if (!cancelled && onAutoStop) onAutoStop(null);
        return;
      }
      if (blob.size > MAX_AUDIO_BLOB_BYTES) {
        const tooBigClip: RecordedAudioClip = { base64: '', mimeType, durationMs, tooLarge: true };
        const pending = stopResolver;
        stopResolver = null;
        if (pending) pending(tooBigClip);
        else if (!cancelled && onAutoStop) onAutoStop(tooBigClip);
        return;
      }
      const base64 = await blobToBase64(blob);
      const clip: RecordedAudioClip = { base64, mimeType, durationMs };
      const pending = stopResolver;
      stopResolver = null;
      if (pending) {
        pending(clip);
      } else if (!cancelled && onAutoStop) {
        onAutoStop(clip);
      }
    } catch {
      const pending = stopResolver;
      stopResolver = null;
      if (pending) pending(null);
      else if (!cancelled && onAutoStop) onAutoStop(null);
    }
  };

  recorder.onerror = () => {
    const wasCancelled = cancelled;
    cancelled = true;
    stopped = true;
    releaseTracks();
    const pending = stopResolver;
    stopResolver = null;
    if (pending) pending(null);
    else if (!wasCancelled && onAutoStop) onAutoStop(null);
  };

  try {
    recorder.start(250);
  } catch (startErr) {
    releaseTracks();
    throw startErr;
  }

  autoStopTimer = setTimeout(() => {
    if (!stopped && recorder.state !== 'inactive') {
      stopped = true;
      try {
        recorder.stop();
      } catch {
        releaseTracks();
      }
    }
  }, MAX_RECORDING_MS);

  return {
    stop: () =>
      new Promise<RecordedAudioClip | null>((resolve) => {
        if (cancelled) {
          resolve(null);
          return;
        }
        if (stopped || recorder.state === 'inactive') {
          resolve(null);
          return;
        }
        stopped = true;
        stopResolver = resolve;
        try {
          recorder.stop();
        } catch {
          releaseTracks();
          stopResolver = null;
          resolve(null);
        }
      }),
    cancel: () => {
      cancelled = true;
      stopped = true;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          releaseTracks();
        }
      } else {
        releaseTracks();
      }
      stopResolver?.(null);
      stopResolver = null;
    },
  };
}

/**
 * Strips Markdown formatting and fenced code blocks so spoken AI trading replies
 * sound clean, concise, and natural.
 */
export function formatAiTextForSpeech(rawText: string): string {
  const withoutCode = String(rawText || '').replace(/```[\s\S]*?```/g, ' Code block provided in chat. ');
  return withoutCode
    .replace(/^#{1,4}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[_~>|]/g, ' ')
    .replace(/[•▪◦]/g, '. ')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 1200);
}

export function stopAiVoiceReply(): void {
  if (pendingSpeakTimer !== null) {
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  activeUtterance = null;
  if (!isVoiceReplySupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

export function speakAiReplyText(
  rawText: string,
  callbacks?: { onStart?: () => void; onEnd?: () => void },
): boolean {
  if (!isVoiceReplySupported()) return false;
  const spoken = formatAiTextForSpeech(rawText);
  if (!spoken) return false;
  try {
    const wasSpeaking = Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
    if (pendingSpeakTimer !== null) {
      clearTimeout(pendingSpeakTimer);
      pendingSpeakTimer = null;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(spoken);
    utterance.rate = 1.04;
    utterance.pitch = 1.0;
    const voices = window.speechSynthesis.getVoices?.() || [];
    const preferred =
      voices.find((v) => /en-IN/i.test(v.lang)) ||
      voices.find((v) => /en-US|en-GB/i.test(v.lang) && /natural|google|microsoft/i.test(v.name)) ||
      voices.find((v) => /^en/i.test(v.lang));
    if (preferred) {
      utterance.voice = preferred;
      utterance.lang = preferred.lang;
    }
    activeUtterance = utterance;
    utterance.onstart = () => callbacks?.onStart?.();
    utterance.onend = () => {
      if (activeUtterance === utterance) activeUtterance = null;
      callbacks?.onEnd?.();
    };
    utterance.onerror = () => {
      if (activeUtterance === utterance) activeUtterance = null;
      callbacks?.onEnd?.();
    };
    const dispatchSpeak = () => {
      if (activeUtterance !== utterance) return;
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        if (activeUtterance === utterance) activeUtterance = null;
        callbacks?.onEnd?.();
      }
    };
    if (wasSpeaking) {
      pendingSpeakTimer = setTimeout(() => {
        pendingSpeakTimer = null;
        dispatchSpeak();
      }, 30);
    } else {
      dispatchSpeak();
    }
    return true;
  } catch {
    activeUtterance = null;
    callbacks?.onEnd?.();
    return false;
  }
}
