// Firefly Hollow — procedural Web Audio. No samples, no network:
// every sound is a few oscillators and a noise buffer shaped by hand.
// The context is created lazily on the first user gesture.

let ctx = null;
let master = null;
let muted = false;
let ambienceTimer = null;

export function ensureAudio() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume();
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.5;
  master.connect(ctx.destination);
  startAmbience();
}

export function setMuted(value) {
  muted = value;
  if (master) master.gain.value = muted ? 0 : 0.5;
}

export function isMuted() {
  return muted;
}

function tone(freq, { type = 'sine', dur = 0.2, gain = 0.2, slideTo = null, delay = 0 } = {}) {
  if (!ctx) return;
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(gain, t0 + 0.012);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(env).connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function noiseBurst({ dur = 0.25, gain = 0.15, from = 900, to = 200, delay = 0 } = {}) {
  if (!ctx) return;
  const t0 = ctx.currentTime + delay;
  const length = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(from, t0);
  filter.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  const env = ctx.createGain();
  env.gain.setValueAtTime(gain, t0);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  source.connect(filter).connect(env).connect(master);
  source.start(t0);
}

// A slow swamp bed: crickets (tiny high chirps) over a low water hush.
function startAmbience() {
  const chirp = () => {
    if (!ctx) return;
    const base = 4200 + Math.random() * 900;
    for (let i = 0; i < 3; i++) {
      tone(base, { type: 'sine', dur: 0.05, gain: 0.012, delay: i * 0.09 });
    }
    ambienceTimer = setTimeout(chirp, 1400 + Math.random() * 2600);
  };
  chirp();
  const hush = () => {
    noiseBurst({ dur: 2.4, gain: 0.018, from: 420, to: 240 });
    setTimeout(hush, 5200 + Math.random() * 3000);
  };
  hush();
}

export const sfx = {
  step() {
    noiseBurst({ dur: 0.07, gain: 0.03, from: 500, to: 220 });
  },
  shard() {
    tone(880, { dur: 0.35, gain: 0.16 });
    tone(1318, { dur: 0.45, gain: 0.14, delay: 0.09 });
    tone(1760, { dur: 0.6, gain: 0.1, delay: 0.18 });
  },
  oil() {
    tone(392, { type: 'triangle', dur: 0.25, gain: 0.16, slideTo: 587 });
    noiseBurst({ dur: 0.3, gain: 0.05, from: 1600, to: 700, delay: 0.05 });
  },
  echo() {
    tone(523, { dur: 0.9, gain: 0.12, slideTo: 262 });
    tone(784, { dur: 0.9, gain: 0.05, slideTo: 392, delay: 0.06 });
  },
  hurt() {
    tone(196, { type: 'sawtooth', dur: 0.35, gain: 0.14, slideTo: 98 });
    noiseBurst({ dur: 0.3, gain: 0.12, from: 700, to: 140 });
  },
  gate() {
    tone(147, { type: 'triangle', dur: 0.8, gain: 0.18, slideTo: 220 });
    tone(294, { dur: 0.8, gain: 0.12, delay: 0.15 });
    tone(440, { dur: 1.0, gain: 0.12, delay: 0.3 });
  },
  tide() {
    noiseBurst({ dur: 0.7, gain: 0.07, from: 300, to: 900 });
  },
  win() {
    [523, 659, 784, 1046].forEach((f, i) =>
      tone(f, { type: 'triangle', dur: 0.7, gain: 0.16, delay: i * 0.16 }));
  },
  lose() {
    [392, 330, 262, 196].forEach((f, i) =>
      tone(f, { type: 'triangle', dur: 0.8, gain: 0.15, delay: i * 0.2 }));
  },
  click() {
    tone(660, { type: 'triangle', dur: 0.08, gain: 0.08 });
  },
};
