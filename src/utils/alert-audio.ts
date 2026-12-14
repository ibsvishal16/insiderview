import type { AlertSoundType } from '../types/market';

export type { AlertSoundType };

export interface AlertSoundOption {
  id: AlertSoundType;
  label: string;
  shortLabel: string;
  description: string;
}

export const ALERT_SOUND_OPTIONS: readonly AlertSoundOption[] = [
  {
    id: 'bell',
    label: 'Resonant Bell',
    shortLabel: 'Bell',
    description: 'Warm harmonic double bell chime',
  },
  {
    id: 'thin',
    label: 'Crystal Chime',
    shortLabel: 'Chime',
    description: 'Crisp high 2-note C6 → G6 ding',
  },
  {
    id: 'beep',
    label: 'Digital Pulse',
    shortLabel: 'Pulse',
    description: 'Sharp institutional double beep',
  },
  {
    id: 'radar',
    label: 'Radar Sonar',
    shortLabel: 'Radar',
    description: 'Urgent rising frequency alert ping',
  },
] as const;

export function normalizeAlertSoundType(raw: unknown, fallback: AlertSoundType = 'bell'): AlertSoundType {
  if (raw === 'bell' || raw === 'thin' || raw === 'beep' || raw === 'radar') {
    return raw;
  }
  return fallback;
}

export function getAlertSoundLabel(soundType?: AlertSoundType | string): string {
  const match = ALERT_SOUND_OPTIONS.find((opt) => opt.id === soundType);
  return match ? match.shortLabel : 'Bell';
}

// Audio Chime utility using HTML5 Web Audio API (Desktop Electron, Web & Mobile Capacitor WebView)
class AlertAudioManager {
  private ctx: AudioContext | null = null;
  private loopTimer: ReturnType<typeof setInterval> | null = null;
  private autoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private isAlarmPlaying = false;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private scheduleSound(ctx: AudioContext, soundType: AlertSoundType): void {
    const now = ctx.currentTime + 0.01;

    if (soundType === 'bell') {
      // 1. Resonant Bell — warm harmonic double bell with shimmer decay
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(880, now); // A5
      osc1.frequency.exponentialRampToValueAtTime(1320, now + 0.06); // E6
      osc1.frequency.exponentialRampToValueAtTime(880, now + 0.45);
      gain1.gain.setValueAtTime(0.0001, now);
      gain1.gain.linearRampToValueAtTime(0.36, now + 0.025);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.9);

      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(1760, now); // A6 overtone
      gain2.gain.setValueAtTime(0.0001, now);
      gain2.gain.linearRampToValueAtTime(0.16, now + 0.02);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now);
      osc2.stop(now + 0.7);
      return;
    }

    if (soundType === 'thin') {
      // 2. Crystal Chime — bright crisp 2-note ascending ding (C6 -> G6)
      const notes = [
        { freq: 1046.5, start: 0, dur: 0.28, amp: 0.3 },
        { freq: 1567.98, start: 0.12, dur: 0.45, amp: 0.28 },
      ];
      for (const n of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, now + n.start);
        gain.gain.setValueAtTime(0.0001, now + n.start);
        gain.gain.linearRampToValueAtTime(n.amp, now + n.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.03);
      }
      return;
    }

    if (soundType === 'radar') {
      // 3. Radar Sonar — urgent rising frequency sweep + bright echo ping
      const sweep = ctx.createOscillator();
      const sweepGain = ctx.createGain();
      sweep.type = 'triangle';
      sweep.frequency.setValueAtTime(580, now);
      sweep.frequency.exponentialRampToValueAtTime(1180, now + 0.18);
      sweepGain.gain.setValueAtTime(0.0001, now);
      sweepGain.gain.linearRampToValueAtTime(0.32, now + 0.02);
      sweepGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      sweep.connect(sweepGain);
      sweepGain.connect(ctx.destination);
      sweep.start(now);
      sweep.stop(now + 0.24);

      const echo = ctx.createOscillator();
      const echoGain = ctx.createGain();
      echo.type = 'sine';
      echo.frequency.setValueAtTime(880, now + 0.24);
      echo.frequency.exponentialRampToValueAtTime(1480, now + 0.42);
      echoGain.gain.setValueAtTime(0.0001, now + 0.24);
      echoGain.gain.linearRampToValueAtTime(0.34, now + 0.26);
      echoGain.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
      echo.connect(echoGain);
      echoGain.connect(ctx.destination);
      echo.start(now + 0.24);
      echo.stop(now + 0.6);
      return;
    }

    // 4. Digital Pulse ('beep') — sharp institutional double-beep
    const pulses = [0, 0.17];
    for (const offset of pulses) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(920, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.linearRampToValueAtTime(0.18, now + offset + 0.01);
      gain.gain.setValueAtTime(0.18, now + offset + 0.09);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.15);
    }
  }

  /**
   * Play a single preview chime or alert tone
   */
  playChime(soundType: AlertSoundType = 'thin') {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const safeType = normalizeAlertSoundType(soundType, 'thin');
      if (ctx.state === 'suspended') {
        void ctx
          .resume()
          .then(() => {
            this.scheduleSound(ctx, safeType);
          })
          .catch(() => {});
      } else {
        this.scheduleSound(ctx, safeType);
      }
    } catch {
      // Audio playback silently ignored if blocked by autoplay policy
    }
  }

  /**
   * Start a continuous alarm loop (playing every 1.2s for up to 60s or until stopAlarm() is called)
   */
  startContinuousAlarm(soundType: AlertSoundType = 'bell', durationMs = 60000) {
    this.stopAlarm();
    this.isAlarmPlaying = true;

    // Play first tone immediately
    this.playChime(soundType);

    // Repeat tone every 1200ms
    this.loopTimer = setInterval(() => {
      if (!this.isAlarmPlaying) return;
      this.playChime(soundType);
    }, 1200);

    // Automatically stop after durationMs (default: 60,000ms / 1 min)
    this.autoStopTimer = setTimeout(() => {
      this.stopAlarm();
    }, durationMs);
  }

  /**
   * Stop the active continuous alarm tone immediately
   */
  stopAlarm() {
    this.isAlarmPlaying = false;
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.autoStopTimer) {
      clearTimeout(this.autoStopTimer);
      this.autoStopTimer = null;
    }
  }

  isPlaying(): boolean {
    return this.isAlarmPlaying;
  }
}

export const alertAudioManager = new AlertAudioManager();
