// Procedural sound effects made with the Web Audio API (no audio files).
export type Sfx =
  | 'bolt' | 'heavy' | 'swing' | 'hit' | 'hurt' | 'heal' | 'shield' | 'dash' | 'death' | 'kill'
  | 'capture' | 'contest' | 'open' | 'tower' | 'win' | 'lose' | 'click' | 'wave' | 'blocked' | 'upgrade' | 'slam'
  // Harrow and Tessel, and the shared wind-up cue for heavy enemy casts.
  | 'charge' | 'leap' | 'brace' | 'impact' | 'etch' | 'fuse' | 'shatter' | 'windup';

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private last = new Map<Sfx, number>();
  muted: boolean;

  constructor() {
    this.muted = localStorage.getItem('moba-muted') === '1';
    const unlock = () => {
      this.ensure();
      if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  private ensure(): void {
    if (this.ctx) return;
    try {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.35;
      this.master.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setMuted(m: boolean): void {
    this.muted = m;
    localStorage.setItem('moba-muted', m ? '1' : '0');
    if (this.master) this.master.gain.value = m ? 0 : 0.35;
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noise(dur: number, vol: number, freq: number, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = vol;
    src.connect(f).connect(g).connect(this.master!);
    src.start(t);
  }

  play(s: Sfx, volume = 1): void {
    if (this.muted) return;
    this.ensure();
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return;
    const now = performance.now();
    if ((this.last.get(s) ?? 0) > now - 45) return; // avoid stacking identical sounds
    this.last.set(s, now);
    const v = volume;
    switch (s) {
      case 'bolt': this.tone('square', 880, 520, 0.07, 0.05 * v); break;
      case 'swing': this.noise(0.09, 0.12 * v, 2200); break;
      case 'heavy': this.tone('sawtooth', 160, 70, 0.35, 0.08 * v); break;
      case 'slam': this.noise(0.4, 0.4 * v, 500); this.tone('sine', 90, 40, 0.4, 0.25 * v); break;
      case 'hit': this.noise(0.05, 0.16 * v, 3500); break;
      case 'hurt': this.tone('triangle', 220, 110, 0.12, 0.16 * v); this.noise(0.06, 0.12 * v, 1200); break;
      case 'heal': this.tone('sine', 520, 900, 0.2, 0.07 * v); break;
      case 'shield': this.tone('triangle', 660, 1320, 0.18, 0.06 * v); break;
      case 'dash': this.noise(0.12, 0.1 * v, 900); break;
      case 'death': this.tone('sawtooth', 300, 60, 0.5, 0.09 * v); break;
      case 'kill': this.tone('square', 660, 990, 0.1, 0.06 * v); this.tone('square', 990, 1320, 0.12, 0.05 * v, 0.08); break;
      case 'capture': [523, 659, 784, 1046].forEach((f, i) => this.tone('triangle', f, f, 0.16, 0.08 * v, i * 0.09)); break;
      case 'contest': this.tone('square', 300, 300, 0.08, 0.05 * v); this.tone('square', 300, 300, 0.08, 0.05 * v, 0.12); break;
      case 'open': this.tone('sine', 392, 784, 0.35, 0.08 * v); break;
      case 'tower': this.noise(0.8, 0.5 * v, 400); this.tone('sine', 70, 30, 0.8, 0.3 * v); break;
      case 'win': [523, 659, 784, 1046, 1318].forEach((f, i) => this.tone('triangle', f, f, 0.25, 0.09 * v, i * 0.12)); break;
      case 'lose': [440, 370, 311, 247].forEach((f, i) => this.tone('triangle', f, f * 0.98, 0.3, 0.08 * v, i * 0.16)); break;
      case 'click': this.tone('sine', 700, 600, 0.05, 0.05 * v); break;
      case 'wave': this.tone('sine', 220, 260, 0.15, 0.04 * v); break;
      case 'blocked': this.tone('square', 1400, 1100, 0.04, 0.03 * v); break;
      case 'upgrade': [659, 880, 1174].forEach((f, i) => this.tone('sine', f, f, 0.18, 0.08 * v, i * 0.08)); break;
      // Ram: hooves building to a rush.
      case 'charge': this.noise(0.25, 0.22 * v, 700); this.tone('sawtooth', 90, 180, 0.3, 0.07 * v); break;
      // Breakline: a rising whoosh.
      case 'leap': this.noise(0.35, 0.15 * v, 1600); this.tone('sine', 200, 520, 0.35, 0.06 * v); break;
      // Brace: a low metallic clang.
      case 'brace': this.tone('triangle', 180, 150, 0.3, 0.12 * v); this.tone('square', 360, 340, 0.12, 0.04 * v); break;
      case 'impact': this.noise(0.18, 0.35 * v, 900); this.tone('sine', 120, 55, 0.2, 0.18 * v); break;
      // Etch: a glassy scratch.
      case 'etch': this.tone('sine', 1500, 2100, 0.12, 0.04 * v); this.tone('triangle', 2400, 1800, 0.08, 0.03 * v, 0.04); break;
      // Ignite fuse: a rising tick so you can hear it coming.
      case 'fuse': [900, 1100, 1350].forEach((f, i) => this.tone('square', f, f, 0.05, 0.04 * v, i * 0.12)); break;
      case 'shatter': this.noise(0.2, 0.25 * v, 4200); this.tone('triangle', 1600, 500, 0.2, 0.06 * v); break;
      // Heavy enemy wind-up nearby (Cairn, Harrow): a short low warning swell.
      case 'windup': this.tone('sawtooth', 70, 110, 0.25, 0.06 * v); break;
    }
  }
}
