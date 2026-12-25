/* Turns one finished mix into an MP3, off the main thread so the screen stays responsive.
   In: {left, right, sampleRate}. Out: {progress: 0..1} while it works, then {mp3} or {error}. */
importScripts('vendor/mp3-encoder.js');
const KBPS = 192, PEAK = 0.89; // every song is brought to the same peak (-1 dB), so none clips or comes out faint

onmessage = async (e) => {
  try {
    const { left, right, sampleRate } = e.data;
    const res = await fetch('vendor/mp3-encoder.wasm');
    if (!res.ok) throw new Error('encoder');
    const enc = await WasmMediaEncoder.createEncoder('audio/mpeg', await res.arrayBuffer());
    enc.configure({ sampleRate, channels: 2, bitrate: KBPS });
    let peak = 0;
    for (const ch of [left, right]) for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
    if (peak > 0) { const g = PEAK / peak; for (const ch of [left, right]) for (let i = 0; i < ch.length; i++) ch[i] *= g; }
    const parts = [], step = 1152 * 200;
    for (let i = 0, n = 0; i < left.length; i += step) {
      parts.push(enc.encode([left.subarray(i, i + step), right.subarray(i, i + step)]).slice()); // the encoder reuses its memory
      if (++n % 8 === 0) postMessage({ progress: i / left.length });
    }
    parts.push(enc.finalize().slice());
    postMessage({ mp3: new Blob(parts, { type: 'audio/mpeg' }) });
  } catch (err) { postMessage({ error: String(err && err.message || err) }); }
};
