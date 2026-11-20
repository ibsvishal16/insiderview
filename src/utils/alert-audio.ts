// Audio Chime utility using HTML5 Web Audio API
class AlertAudioManager {
  private ctx: AudioContext | null = null;
  private loopTimer: NodeJS.Timeout | null = null;
  private autoStopTimer: NodeJS.Timeout | null = null;
  private isAlarmPlaying = false;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  /**
   * Play a single preview chime or tone
   */
  playChime(soundType: 'thin' | 'beep' | 'bell' = 'thin') {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.connect(gain);
      gain.connect(ctx.destination);

      if (soundType === 'thin' || soundType === 'bell') {
        // High harmonic chime
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, now); // A5
        osc.frequency.exponentialRampToValueAtTime(1760, now + 0.1); // A6
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.4);

        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(0.35, now + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);

        osc.start(now);
        osc.stop(now + 0.85);

        // Secondary harmonic tone for rich bell resonance
        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(1320, now);
        osc2.connect(gain2);
        gain2.connect(ctx.destination);

        gain2.gain.setValueAtTime(0, now);
        gain2.gain.linearRampToValueAtTime(0.2, now + 0.04);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.9);

        osc2.start(now);
        osc2.stop(now + 0.95);
      } else {
        // Crisp alert beep
        osc.type = 'sine';
        osc.frequency.setValueAtTime(750, now);
        gain.gain.setValueAtTime(0.3, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

        osc.start(now);
        osc.stop(now + 0.4);
      }
    } catch {
      // Audio playback silently ignored if blocked by autoplay policy
    }
  }

  /**
   * Start a continuous alarm loop (playing every 1.2s for up to 60s or until stopAlarm() is called)
   */
  startContinuousAlarm(soundType: 'thin' | 'beep' | 'bell' = 'bell', durationMs = 60000) {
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
