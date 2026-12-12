// Procedural WebAudio for Firefly Hollow: every sound is synthesized,
// no audio files. A soft two-oscillator swamp pad runs underneath, and
// short blips mark pickups, danger and the moon gate. The context is only
// created after the first user gesture, as browsers require.

export class HollowAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.ambientNodes = [];
  }

  /** Create/resume the context. Safe to call on every gesture. */
  wake() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.5;
    this.master.connect(this.ctx.destination);
    this.startAmbient();
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.5, this.ctx.currentTime, 0.03);
    }
  }

  startAmbient() {
    const ctx = this.ctx;
    const padGain = ctx.createGain();
    padGain.gain.value = 0.035;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    padGain.connect(filter).connect(this.master);
    // A slow minor drone: root + fifth, gently breathing via an LFO.
    for (const freq of [110, 164.8, 220.5]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      osc.connect(padGain);
      osc.start();
      this.ambientNodes.push(osc);
    }
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 140;
    lfo.connect(lfoGain).connect(filter.frequency);
    lfo.start();
    this.ambientNodes.push(lfo);
  }

  /** One enveloped tone; the building block for every effect. */
  tone({ freq = 440, end = null, type = 'sine', dur = 0.2, vol = 0.2, delay = 0 }) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (end !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, end), t0 + dur);
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  /** Filtered noise burst, for thuds and splashes. */
  noise({ dur = 0.25, vol = 0.25, cutoff = 600, delay = 0 }) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const frames = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    const gain = ctx.createGain();
    gain.gain.value = vol;
    source.connect(filter).connect(gain).connect(this.master);
    source.start(t0);
  }

  step() {
    this.noise({ dur: 0.05, vol: 0.035, cutoff: 500 });
  }

  shard() {
    this.tone({ freq: 880, type: 'triangle', dur: 0.35, vol: 0.22 });
    this.tone({ freq: 1318, type: 'triangle', dur: 0.45, vol: 0.18, delay: 0.07 });
    this.tone({ freq: 1760, dur: 0.5, vol: 0.1, delay: 0.14 });
  }

  oil() {
    this.tone({ freq: 320, end: 640, type: 'sine', dur: 0.22, vol: 0.2 });
    this.noise({ dur: 0.15, vol: 0.06, cutoff: 1200, delay: 0.05 });
  }

  echo() {
    this.tone({ freq: 1244, end: 932, dur: 0.7, vol: 0.16 });
    this.tone({ freq: 1866, end: 1396, dur: 0.9, vol: 0.07, delay: 0.05 });
  }

  hurt() {
    this.tone({ freq: 196, end: 82, type: 'sawtooth', dur: 0.4, vol: 0.22 });
    this.noise({ dur: 0.3, vol: 0.2, cutoff: 380 });
  }

  gateOpen() {
    [523, 659, 784, 1046].forEach((freq, i) =>
      this.tone({ freq, type: 'triangle', dur: 0.5, vol: 0.18, delay: i * 0.11 }));
  }

  levelClear() {
    [392, 523, 659, 784].forEach((freq, i) =>
      this.tone({ freq, type: 'triangle', dur: 0.45, vol: 0.2, delay: i * 0.12 }));
  }

  gameOver() {
    [330, 262, 196, 131].forEach((freq, i) =>
      this.tone({ freq, type: 'triangle', dur: 0.6, vol: 0.2, delay: i * 0.22 }));
  }

  win() {
    [523, 659, 784, 1046, 784, 1046, 1318].forEach((freq, i) =>
      this.tone({ freq, type: 'triangle', dur: 0.55, vol: 0.2, delay: i * 0.16 }));
  }

  tideGate() {
    this.noise({ dur: 0.4, vol: 0.07, cutoff: 900 });
    this.tone({ freq: 147, end: 98, type: 'triangle', dur: 0.35, vol: 0.08 });
  }

  wardenNear() {
    this.tone({ freq: 65, type: 'sine', dur: 0.16, vol: 0.3 });
    this.tone({ freq: 58, type: 'sine', dur: 0.14, vol: 0.22, delay: 0.18 });
  }
}
