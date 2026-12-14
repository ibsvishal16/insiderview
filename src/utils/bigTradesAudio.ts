/**
 * Zero-dependency Web Audio API institutional alert chime for Big Trades & Smart Tape Whale prints.
 * - Distinct harmonic pitch for Aggressive Buy (bright A5/D6) vs Aggressive Sell (deep E4/B3)
 * - Double-tone resonant chime for ultra-whale prints
 * - Per-channel cooldown (`bubbles` vs `timesales`) so one panel never silences the other
 * - Safe suspended-AudioContext resume handling so chimes never burn cooldown on a suspended context
 */

export type BigTradeAudioChannel = 'bubbles' | 'timesales' | 'default';

let sharedAudioCtx: AudioContext | null = null;
const lastChimeByChannel = new Map<BigTradeAudioChannel, number>();

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new Ctor();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function scheduleTone(ctx: AudioContext, side: 'BUY' | 'SELL', isWhale: boolean): boolean {
  try {
    const t0 = ctx.currentTime;
    const baseFreq = side === 'BUY' ? 880 : 330; // A5 for Buy, E4 for Sell
    const secondFreq = side === 'BUY' ? 1174.66 : 246.94; // D6 for Buy, B3 for Sell

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseFreq, t0);
    gain1.gain.setValueAtTime(0.0001, t0);
    gain1.gain.exponentialRampToValueAtTime(isWhale ? 0.12 : 0.08, t0 + 0.015);
    gain1.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(t0);
    osc1.stop(t0 + 0.24);

    if (isWhale) {
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(secondFreq, t0 + 0.075);
      gain2.gain.setValueAtTime(0.0001, t0 + 0.075);
      gain2.gain.exponentialRampToValueAtTime(0.11, t0 + 0.095);
      gain2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(t0 + 0.075);
      osc2.stop(t0 + 0.36);
    }
    return true;
  } catch {
    return false;
  }
}

export function playBigTradeChime(
  side: 'BUY' | 'SELL',
  isWhale = false,
  options?: { force?: boolean; cooldownMs?: number; channel?: BigTradeAudioChannel },
): boolean {
  const channel: BigTradeAudioChannel = options?.channel ?? 'default';
  const nowMs = Date.now();
  const cooldown = options?.cooldownMs ?? 1_400;
  const prevMs = lastChimeByChannel.get(channel) ?? 0;
  if (!options?.force && nowMs - prevMs < cooldown) {
    return false;
  }
  const ctx = getAudioContext();
  if (!ctx) return false;

  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running') {
          const checkNow = Date.now();
          const last = lastChimeByChannel.get(channel) ?? 0;
          if (options?.force || checkNow - last >= cooldown) {
            lastChimeByChannel.set(channel, checkNow);
            scheduleTone(ctx, side, isWhale);
          }
        }
      })
      .catch(() => {});
    return true;
  }

  lastChimeByChannel.set(channel, nowMs);
  return scheduleTone(ctx, side, isWhale);
}

export function resetBigTradeAudioCooldown(): void {
  lastChimeByChannel.clear();
}
