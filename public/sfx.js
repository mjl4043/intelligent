'use strict';
// Tiny sounds made with WebAudio. No files to load.
window.SFX = (() => {
  let ctx = null;
  const ac = () => {
    if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };
  function noise(dur, freq, gain) {
    const c = ac(); if (!c) return;
    const n = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, n, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 0.8;
    const g = c.createGain(); g.gain.value = gain;
    src.connect(f).connect(g).connect(c.destination); src.start();
  }
  function tone(freq, dur, gain, when = 0) {
    const c = ac(); if (!c) return;
    const o = c.createOscillator(); o.type = 'triangle'; o.frequency.value = freq;
    const g = c.createGain();
    const t = c.currentTime + when;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur);
  }
  return {
    unlock: ac,
    flick: () => noise(0.12, 2400, 0.5),
    take: () => { noise(0.18, 1500, 0.35); tone(660, 0.15, 0.05, 0.02); },
    sweep: () => { for (let i = 0; i < 5; i++) setTimeout(() => noise(0.1, 1800 + i * 200, 0.3), i * 60); },
    turn: () => { tone(880, 0.12, 0.06); tone(1320, 0.18, 0.05, 0.1); },
    lose: () => { tone(392, 0.25, 0.07); tone(330, 0.3, 0.07, 0.2); tone(262, 0.5, 0.07, 0.45); },
    safe: () => { tone(523, 0.15, 0.06); tone(659, 0.15, 0.06, 0.12); tone(784, 0.3, 0.06, 0.24); },
  };
})();
