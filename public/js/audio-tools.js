/**
 * MegaPLAN Audio tools — browser DSP runners (WS-G).
 * Exports register(handlers) for WS-INT wiring. Pure helpers are testable in Node.
 * Honest limits: voice cleanup is high-pass + gate (not ML isolation / dereverb).
 */
import {
  downloadBlob,
  downloadText,
  esc,
  fileForm,
  mountShell,
  setOut,
  textForm,
  toast,
  wireDrop,
  wireLiveStats,
  loadJSZip
} from './kit.js';

/** @typedef {{ title: string, slug: string, category: string, description?: string }} Tool */

const LAME_CDN = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
let lameLoading = null;

export function clamp(v, a, b) {
  return Math.min(b, Math.max(a, Number.isFinite(v) ? v : a));
}

/** Interleaved Float32 (−1..1) → 16-bit PCM WAV ArrayBuffer. */
export function encodeWavPCM(channels, sampleRate, interleaved) {
  const ch = Math.max(1, channels | 0);
  const sr = Math.max(1, sampleRate | 0);
  const samples = interleaved instanceof Float32Array ? interleaved : Float32Array.from(interleaved);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const x = clamp(samples[i], -1, 1);
    pcm[i] = x < 0 ? x * 0x8000 : x * 0x7fff;
  }
  const out = new ArrayBuffer(44 + pcm.byteLength);
  const v = new DataView(out);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.byteLength, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, pcm.byteLength, true);
  new Uint8Array(out, 44).set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  return out;
}

export function wavBlobFromPCM(channels, sampleRate, interleaved) {
  return new Blob([encodeWavPCM(channels, sampleRate, interleaved)], { type: 'audio/wav' });
}

/** Read PCM format fields from a WAV ArrayBuffer / Uint8Array. */
export function readWavHeader(buf) {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (bytes.length < 44) throw Error('WAV too short');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o, n) => String.fromCharCode(...bytes.subarray(o, o + n));
  if (tag(0, 4) !== 'RIFF' || tag(8, 4) !== 'WAVE') throw Error('Not a RIFF/WAVE file');
  let off = 12;
  let fmt = null;
  let dataOffset = null;
  let dataSize = 0;
  while (off + 8 <= bytes.length) {
    const id = tag(off, 4);
    const size = v.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = {
        audioFormat: v.getUint16(body, true),
        channels: v.getUint16(body + 2, true),
        sampleRate: v.getUint32(body + 4, true),
        byteRate: v.getUint32(body + 8, true),
        blockAlign: v.getUint16(body + 12, true),
        bitsPerSample: v.getUint16(body + 14, true)
      };
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = size;
      break;
    }
    off = body + size + (size % 2);
  }
  if (!fmt || dataOffset == null) throw Error('Missing fmt/data chunk');
  return { ...fmt, dataOffset, dataSize };
}

/** Build a short mono sine WAV fixture (Node-safe). */
export function makeToneWav(sampleRate = 48000, seconds = 0.25, freq = 440, amp = 0.4) {
  const n = Math.max(1, Math.floor(sampleRate * seconds));
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = Math.sin(2 * Math.PI * freq * (i / sampleRate)) * amp;
  return encodeWavPCM(1, sampleRate, data);
}

/** Linear resample of planar Float32 channel arrays to a new rate. */
export function resamplePlanar(channels, fromRate, toRate) {
  const srcRate = Math.max(1, fromRate | 0);
  const dstRate = Math.max(1, toRate | 0);
  if (srcRate === dstRate) return channels.map(ch => ch.slice());
  const srcLen = channels[0]?.length || 0;
  const dstLen = Math.max(1, Math.round(srcLen * (dstRate / srcRate)));
  return channels.map(src => {
    const out = new Float32Array(dstLen);
    if (!srcLen) return out;
    const ratio = (srcLen - 1) / Math.max(1, dstLen - 1);
    for (let i = 0; i < dstLen; i++) {
      const x = i * ratio;
      const i0 = Math.floor(x);
      const i1 = Math.min(srcLen - 1, i0 + 1);
      const t = x - i0;
      out[i] = src[i0] * (1 - t) + src[i1] * t;
    }
    return out;
  });
}

/** One-pole high-pass + soft noise gate. Not ML voice isolation. */
export function highPassGate(channels, sampleRate, { cutoffHz = 120, threshold = 0.012, holdMs = 40 } = {}) {
  const sr = Math.max(1, sampleRate);
  const rc = 1 / (2 * Math.PI * Math.max(20, cutoffHz));
  const alpha = rc / (rc + 1 / sr);
  const hold = Math.max(1, Math.floor((holdMs / 1000) * sr));
  return channels.map(src => {
    const out = new Float32Array(src.length);
    let prevIn = 0, prevOut = 0, open = 0;
    for (let i = 0; i < src.length; i++) {
      const x = src[i];
      const y = alpha * (prevOut + x - prevIn);
      prevIn = x; prevOut = y;
      if (Math.abs(y) >= threshold) open = hold;
      else if (open > 0) open--;
      out[i] = open > 0 ? y : 0;
    }
    return out;
  });
}

/** Soft-knee dynamics compressor on planar channels. */
export function compressPlanar(channels, { threshold = 0.35, ratio = 4, makeup = 1.15 } = {}) {
  const thr = clamp(threshold, 0.05, 0.95);
  const r = Math.max(1.1, ratio);
  return channels.map(src => {
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const x = src[i];
      const a = Math.abs(x);
      const y = a > thr ? thr + (a - thr) / r : a;
      const signed = (x < 0 ? -1 : 1) * clamp(y * makeup, 0, 1);
      out[i] = x === 0 ? 0 : signed;
    }
    return out;
  });
}

/** Peak normalize planar channels to target peak. */
export function normalizePlanar(channels, target = 0.95) {
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
  const g = peak ? target / peak : 1;
  return { channels: channels.map(ch => { const o = new Float32Array(ch.length); for (let i = 0; i < ch.length; i++) o[i] = ch[i] * g; return o; }), gain: g, peak };
}

export function applyGainPlanar(channels, gain) {
  const g = Number.isFinite(gain) ? gain : 1;
  return channels.map(ch => {
    const o = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) o[i] = clamp(ch[i] * g, -1, 1);
    return o;
  });
}

export function detectSilenceRanges(channel, sampleRate, { threshold = 0.01, minMs = 120 } = {}) {
  const minLen = Math.max(1, Math.floor((minMs / 1000) * sampleRate));
  const ranges = [];
  let start = null;
  for (let i = 0; i < channel.length; i++) {
    const quiet = Math.abs(channel[i]) < threshold;
    if (quiet && start == null) start = i;
    if ((!quiet || i === channel.length - 1) && start != null) {
      const end = quiet && i === channel.length - 1 ? i + 1 : i;
      if (end - start >= minLen) ranges.push({ start, end, startSec: start / sampleRate, endSec: end / sampleRate });
      start = null;
    }
  }
  return ranges;
}

/** Keep only non-silent segments (joins with tiny crossfade frames). */
export function removeSilencePlanar(channels, sampleRate, opts = {}) {
  const ranges = detectSilenceRanges(channels[0], sampleRate, opts);
  if (!ranges.length) return { channels: channels.map(c => c.slice()), removedSec: 0, keptSec: channels[0].length / sampleRate };
  const keep = [];
  let cursor = 0;
  let removed = 0;
  for (const r of ranges) {
    if (r.start > cursor) keep.push([cursor, r.start]);
    removed += (r.end - r.start) / sampleRate;
    cursor = r.end;
  }
  if (cursor < channels[0].length) keep.push([cursor, channels[0].length]);
  const total = keep.reduce((s, [a, b]) => s + (b - a), 0);
  const out = channels.map(() => new Float32Array(Math.max(1, total)));
  let off = 0;
  for (const [a, b] of keep) {
    const n = b - a;
    for (let c = 0; c < channels.length; c++) out[c].set(channels[c].subarray(a, b), off);
    off += n;
  }
  return { channels: out, removedSec: removed, keptSec: total / sampleRate, silenceRanges: ranges };
}

export function fadePlanar(channels, sampleRate, seconds, mode = 'in') {
  const n = Math.min(channels[0].length, Math.max(1, Math.floor(sampleRate * Math.max(0.05, seconds))));
  return channels.map(src => {
    const out = src.slice();
    if (mode === 'in') {
      for (let i = 0; i < n; i++) out[i] *= i / n;
    } else {
      for (let i = 0; i < n; i++) out[out.length - 1 - i] *= i / n;
    }
    return out;
  });
}

export function monoToStereoPlanar(channels) {
  const mono = channels[0] || new Float32Array(0);
  return [mono.slice(), mono.slice()];
}

export function stereoToMonoPlanar(channels) {
  const n = channels[0]?.length || 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < channels.length; c++) s += channels[c][i] || 0;
    out[i] = s / Math.max(1, channels.length);
  }
  return [out];
}

export function interleave(channels) {
  const ch = channels.length;
  const n = channels[0]?.length || 0;
  const out = new Float32Array(n * ch);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) out[i * ch + c] = channels[c][i] || 0;
  return out;
}

export function planarFromBuffer(buf) {
  const channels = [];
  for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c).slice());
  return channels;
}

export function bufferFromPlanar(ac, channels, sampleRate) {
  const out = ac.createBuffer(channels.length, channels[0].length, sampleRate);
  for (let c = 0; c < channels.length; c++) out.copyToChannel(channels[c], c);
  return out;
}

export function wavFromAudioBuffer(buf, start = 0, end = buf.duration) {
  const sr = buf.sampleRate;
  const a = Math.max(0, Math.floor(start * sr));
  const b = Math.min(buf.length, Math.floor(end * sr));
  const n = Math.max(0, b - a);
  const channels = [];
  for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c).subarray(a, b));
  return wavBlobFromPCM(buf.numberOfChannels, sr, interleave(channels.map(ch => {
    const o = new Float32Array(n);
    o.set(ch);
    return o;
  })));
}

export function cleanTranscript(text) {
  return String(text || '')
    .replace(/\b(um+|uh+|er+|ah+|hmm+)\b/gi, '')
    .replace(/\b(like|you know|i mean)\b(?=\s*[,.])/gi, '')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function roughLoudness(channel, sampleRate) {
  let sum = 0, peak = 0, n = 0;
  for (let i = 0; i < channel.length; i += 4) {
    const x = channel[i];
    sum += x * x;
    peak = Math.max(peak, Math.abs(x));
    n++;
  }
  const rms = Math.sqrt(sum / Math.max(1, n));
  const dbfs = rms > 0 ? 20 * Math.log10(rms) : -120;
  return { rms, peak, dbfs, sampleRate, durationSec: channel.length / sampleRate };
}

async function loadLame() {
  if (typeof window === 'undefined') return null;
  if (window.lamejs) return window.lamejs;
  if (lameLoading) return lameLoading;
  lameLoading = new Promise((res) => {
    const s = document.createElement('script');
    s.src = LAME_CDN;
    s.onload = () => res(window.lamejs || null);
    s.onerror = () => res(null);
    document.head.appendChild(s);
  });
  return lameLoading;
}

/** Encode AudioBuffer / planar PCM to MP3 when lamejs loads; else WAV with note. */
export async function encodeMp3OrWav(channels, sampleRate, { kbps = 192, baseName = 'megaplan-audio' } = {}) {
  const lame = await loadLame();
  const interleaved = interleave(channels);
  if (!lame?.Mp3Encoder) {
    const blob = wavBlobFromPCM(channels.length, sampleRate, interleaved);
    downloadBlob(blob, `${baseName}.wav`);
    return { format: 'wav', blob, note: 'MP3 encoder did not load. Downloaded WAV with the same PCM.' };
  }
  const left = channels[0];
  const right = channels.length > 1 ? channels[1] : null;
  const l = new Int16Array(left.length);
  const r = right ? new Int16Array(right.length) : null;
  for (let i = 0; i < left.length; i++) {
    l[i] = clamp(left[i] * 32767, -32768, 32767);
    if (r) r[i] = clamp(right[i] * 32767, -32768, 32767);
  }
  const enc = new lame.Mp3Encoder(channels.length >= 2 ? 2 : 1, sampleRate, kbps);
  const block = 1152;
  const parts = [];
  for (let i = 0; i < l.length; i += block) {
    const chunk = enc.encodeBuffer(l.subarray(i, i + block), r ? r.subarray(i, i + block) : undefined);
    if (chunk.length) parts.push(chunk);
  }
  const end = enc.flush();
  if (end.length) parts.push(end);
  const blob = new Blob(parts, { type: 'audio/mpeg' });
  downloadBlob(blob, `${baseName}.mp3`);
  return { format: 'mp3', blob, note: `Downloaded MP3 · ${kbps} kbps · ${Math.round(blob.size / 1024)} KB` };
}

function audioCtx() {
  return new (window.AudioContext || window.webkitAudioContext)();
}

async function decodeFile(ac, file) {
  return ac.decodeAudioData(await file.arrayBuffer());
}

/** Prefer OfflineAudioContext resample; fall back to linear planar resample. */
export async function resampleBuffer(ac, buf, targetRate) {
  const rate = Math.max(8000, Math.min(192000, targetRate | 0));
  if (buf.sampleRate === rate) return buf;
  if (typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext)) {
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const frames = Math.max(1, Math.ceil(buf.duration * rate));
    const offline = new Offline(buf.numberOfChannels, frames, rate);
    const src = offline.createBufferSource();
    src.buffer = buf;
    src.connect(offline.destination);
    src.start(0);
    return offline.startRendering();
  }
  const planar = resamplePlanar(planarFromBuffer(buf), buf.sampleRate, rate);
  return bufferFromPlanar(ac, planar, rate);
}

function baseName(file) {
  return (file?.name || 'audio').replace(/\.[^.]+$/, '') || 'audio';
}

function mountAudioShell(root, tool, extra, runLabel) {
  const body = mountShell(root, tool, fileForm({
    accept: 'audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm',
    extra,
    label: 'Choose audio',
    run: runLabel
  }));
  const drop = wireDrop(body);
  return { body, drop };
}

function wireAudioRun(body, drop, fn) {
  body.querySelector('#run').onclick = async () => {
    try {
      const files = drop.getFiles();
      if (!files[0]) throw Error('Choose an audio file.');
      setOut(body, 'Working…');
      const ac = audioCtx();
      try {
        const msg = await fn(ac, files, body);
        setOut(body, msg);
      } finally {
        await ac.close().catch(() => {});
      }
    } catch (e) {
      setOut(body, 'Error: ' + (e.message || e));
    }
  };
}

function savePlanar(channels, sampleRate, name) {
  downloadBlob(wavBlobFromPCM(channels.length, sampleRate, interleave(channels)), name);
}

function drawWaveformCanvas(canvas, channel, { color = '#0f7a62', bg = '#1a1f1c' } = {}) {
  const dpr = Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  const w = Math.max(1, Math.floor((canvas.clientWidth || 320) * dpr));
  const h = Math.max(1, Math.floor((canvas.clientHeight || 120) * dpr));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  if (!channel?.length) return;
  const step = Math.max(1, Math.floor(channel.length / w));
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x < w; x++) {
    const start = Math.floor((x / w) * channel.length);
    const end = Math.min(channel.length, start + step);
    let min = 1, max = -1;
    for (let i = start; i < end; i += Math.max(1, Math.floor(step / 4))) {
      const v = channel[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const y1 = (1 - (max * 0.5 + 0.5)) * h;
    const y2 = (1 - (min * 0.5 + 0.5)) * h;
    if (x === 0) ctx.moveTo(x, y1);
    ctx.lineTo(x, y1);
    ctx.lineTo(x, y2);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(243,239,230,0.12)';
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();
}

const GATE_NOTE = 'High-pass filter + noise gate. Cuts low rumble and mutes quiet hiss. Does not isolate a voice or remove reverb.';

function mountVoiceCleanup(root, tool, { label = 'Clean audio' } = {}) {
  const { body, drop } = mountAudioShell(root, tool, `
    <p class="note">${esc(GATE_NOTE)}</p>
    <div class="field-row" style="margin-top:8px">
      <label class="field-label">High-pass Hz<input id="cutoff" class="num" type="number" min="40" max="400" value="120"></label>
      <label class="field-label">Gate threshold<input id="thr" class="num" type="number" min="0.001" max="0.1" step="0.001" value="0.012"></label>
    </div>
  `, label);
  wireAudioRun(body, drop, async (ac, files) => {
    const buf = await decodeFile(ac, files[0]);
    const cutoff = Number(body.querySelector('#cutoff').value) || 120;
    const threshold = Number(body.querySelector('#thr').value) || 0.012;
    const cleaned = highPassGate(planarFromBuffer(buf), buf.sampleRate, { cutoffHz: cutoff, threshold });
    savePlanar(cleaned, buf.sampleRate, 'megaplan-voice-cleanup.wav');
    return `Downloaded megaplan-voice-cleanup.wav (${cutoff} Hz high-pass, gate ${threshold}).`;
  });
}

function mountTrim(root, tool, { defaultStart = 0, run = 'Trim' } = {}) {
  const { body, drop } = mountAudioShell(root, tool, `
    <div class="field-row" style="margin-top:8px">
      <label class="field-label">Start (s)<input id="a" class="num" type="number" min="0" step="0.01" value="${defaultStart}"></label>
      <label class="field-label">End (s)<input id="b" class="num" type="number" min="0" step="0.01" placeholder="end of file"></label>
    </div>
  `, run);
  wireAudioRun(body, drop, async (ac, files) => {
    const buf = await decodeFile(ac, files[0]);
    const start = Math.max(0, Number(body.querySelector('#a').value) || 0);
    const endRaw = body.querySelector('#b').value;
    const end = endRaw === '' ? buf.duration : Math.min(buf.duration, Number(endRaw));
    if (end <= start) throw Error('End must be after start.');
      downloadBlob(wavFromAudioBuffer(buf, start, end), 'megaplan-trimmed.wav');
    return `Downloaded megaplan-trimmed.wav · ${(end - start).toFixed(2)} s (${start.toFixed(2)}–${end.toFixed(2)}).`;
  });
}

/**
 * Register every Audio-category runner WS-G owns.
 * Music Directory tools stay with WS-J. Audio Studio stays in audio-studio.js.
 */
export function register(handlers) {
  handlers['Audio Duration'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, '', 'Inspect');
    wireAudioRun(body, drop, async (ac, files) => {
      const f = files[0];
      const buf = await decodeFile(ac, f);
      return `${f.name}\nDuration: ${buf.duration.toFixed(3)} s\nChannels: ${buf.numberOfChannels}\nSample rate: ${buf.sampleRate} Hz\nSize: ${Math.round(f.size / 1024)} KB`;
    });
  };

  handlers['Audio Metadata Viewer'] = (root, tool) => handlers['Audio Duration'](root, tool);

  handlers['Remove Audio Metadata'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `<p class="note">Re-encodes to WAV. Drops ID3 and other container tags.</p>`, 'Strip tags');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      downloadBlob(wavFromAudioBuffer(buf), 'megaplan-untagged.wav');
      return 'Downloaded megaplan-untagged.wav (no tags).';
    });
  };

  handlers['Audio Trimmer'] = (r, t) => mountTrim(r, t);
  handlers['Audio Cutter'] = (r, t) => mountTrim(r, t, { run: 'Cut' });
  handlers['Podcast Intro Trimmer'] = (r, t) => mountTrim(r, t, { defaultStart: 0, run: 'Trim intro' });

  handlers['Audio Splitter'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">Splits into WAV parts by equal length or cut times. Downloads a ZIP.</p>
      <div class="field-row" style="margin-top:8px">
        <label class="field-label">Parts<input id="parts" class="num" type="number" min="2" max="20" value="2"></label>
        <label class="field-label">Or cut at (s, comma-sep)<input id="cuts" class="field" placeholder="e.g. 30, 90"></label>
      </div>
    `, 'Split');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const cutsRaw = String(body.querySelector('#cuts').value || '').trim();
      let points = [0];
      if (cutsRaw) {
        points = points.concat(cutsRaw.split(/[, ]+/).map(Number).filter(n => Number.isFinite(n) && n > 0 && n < buf.duration));
      } else {
        const parts = clamp(Number(body.querySelector('#parts').value) || 2, 2, 20);
        for (let i = 1; i < parts; i++) points.push((buf.duration * i) / parts);
      }
      points.push(buf.duration);
      points = [...new Set(points.map(x => +x.toFixed(4)))].sort((a, b) => a - b);
      const zip = await loadJSZip();
      const z = new zip();
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i], b = points[i + 1];
        if (b - a < 0.01) continue;
        z.file(`part-${String(i + 1).padStart(2, '0')}.wav`, await wavFromAudioBuffer(buf, a, b).arrayBuffer());
      }
      const blob = await z.generateAsync({ type: 'blob' });
      downloadBlob(blob, 'megaplan-split.zip');
      return `Downloaded megaplan-split.zip (${points.length - 1} parts).`;
    });
  };

  handlers['Audio Merger'] = (root, tool) => {
    const body = mountShell(root, tool, fileForm({
      accept: 'audio/*',
      multiple: true,
      label: 'Choose audio files (order = play order)',
      run: 'Merge'
    }));
    const drop = wireDrop(body);
    wireAudioRun(body, drop, async (ac, files) => {
      if (files.length < 2) throw Error('Choose at least two files.');
      const bufs = [];
      for (const f of files) bufs.push(await decodeFile(ac, f));
      const sr = bufs[0].sampleRate;
      const ch = Math.max(...bufs.map(b => b.numberOfChannels));
      const total = bufs.reduce((s, b) => s + Math.ceil(b.duration * sr), 0);
      const out = ac.createBuffer(ch, total, sr);
      let off = 0;
      for (const b of bufs) {
        const frames = Math.ceil(b.duration * sr);
        let src = b;
        if (b.sampleRate !== sr) src = await resampleBuffer(ac, b, sr);
        for (let c = 0; c < ch; c++) {
          const dest = out.getChannelData(c);
          const channel = src.getChannelData(Math.min(c, src.numberOfChannels - 1));
          dest.set(channel.subarray(0, Math.min(channel.length, frames)), off);
        }
        off += frames;
      }
      downloadBlob(wavFromAudioBuffer(out), 'megaplan-merged.wav');
      return `Downloaded megaplan-merged.wav · ${files.length} files · ${out.duration.toFixed(2)} s`;
    });
  };

  handlers['Audio Normalizer'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <label class="field-label" style="margin-top:8px">Target peak (0–1)<input id="peak" class="num" type="number" min="0.1" max="1" step="0.01" value="0.95"></label>
    `, 'Normalize');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const target = clamp(Number(body.querySelector('#peak').value) || 0.95, 0.1, 1);
      const { channels, gain, peak } = normalizePlanar(planarFromBuffer(buf), target);
      savePlanar(channels, buf.sampleRate, 'megaplan-normalized.wav');
      return `Downloaded megaplan-normalized.wav · peak ${peak.toFixed(4)} → gain ×${gain.toFixed(3)}`;
    });
  };

  handlers['Volume Changer'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <div class="field-row" style="margin-top:8px">
        <label class="field-label">Gain ×<input id="gain" class="num" type="number" min="0" max="4" step="0.05" value="1.5"></label>
        <label class="field-label">Or dB<input id="db" class="num" type="number" step="0.5" placeholder="e.g. -6"></label>
      </div>
    `, 'Apply gain');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const dbVal = body.querySelector('#db').value;
      let gain = Number(body.querySelector('#gain').value);
      if (dbVal !== '') gain = Math.pow(10, Number(dbVal) / 20);
      if (!Number.isFinite(gain) || gain < 0) throw Error('Invalid gain.');
      const channels = applyGainPlanar(planarFromBuffer(buf), gain);
      savePlanar(channels, buf.sampleRate, 'megaplan-volume.wav');
      return `Downloaded megaplan-volume.wav · gain ×${gain.toFixed(3)} (${(20 * Math.log10(Math.max(gain, 1e-9))).toFixed(1)} dB)`;
    });
  };

  handlers['Audio Compressor'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">Soft-knee compressor. Reduces peaks above the threshold; not the same as normalize.</p>
      <div class="field-row" style="margin-top:8px">
        <label class="field-label">Threshold<input id="thr" class="num" type="number" min="0.05" max="0.9" step="0.01" value="0.35"></label>
        <label class="field-label">Ratio<input id="ratio" class="num" type="number" min="1.5" max="20" step="0.5" value="4"></label>
        <label class="field-label">Makeup<input id="makeup" class="num" type="number" min="0.5" max="3" step="0.05" value="1.15"></label>
      </div>
    `, 'Compress');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const compressed = compressPlanar(planarFromBuffer(buf), {
        threshold: Number(body.querySelector('#thr').value) || 0.35,
        ratio: Number(body.querySelector('#ratio').value) || 4,
        makeup: Number(body.querySelector('#makeup').value) || 1.15
      });
      savePlanar(compressed, buf.sampleRate, 'megaplan-compressed.wav');
      return 'Downloaded megaplan-compressed.wav';
    });
  };

  handlers['Mono to Stereo'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, '', 'Convert');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const stereo = monoToStereoPlanar(planarFromBuffer(buf));
      savePlanar(stereo, buf.sampleRate, 'megaplan-stereo.wav');
      return 'Downloaded megaplan-stereo.wav (mono copied to L and R).';
    });
  };

  handlers['Stereo to Mono'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, '', 'Convert');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const mono = stereoToMonoPlanar(planarFromBuffer(buf));
      savePlanar(mono, buf.sampleRate, 'megaplan-mono.wav');
      return 'Downloaded megaplan-mono.wav';
    });
  };

  handlers['Sample Rate Converter'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">Changes sample rate. Writes a WAV whose header matches the target rate.</p>
      <label class="field-label" style="margin-top:8px">Target rate
        <select id="rate" class="sel">
          <option value="8000">8000 Hz</option>
          <option value="16000" selected>16000 Hz</option>
          <option value="22050">22050 Hz</option>
          <option value="32000">32000 Hz</option>
          <option value="44100">44100 Hz</option>
          <option value="48000">48000 Hz</option>
          <option value="96000">96000 Hz</option>
        </select>
      </label>
    `, 'Resample');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const rate = Number(body.querySelector('#rate').value) || 16000;
      const out = await resampleBuffer(ac, buf, rate);
      const blob = wavFromAudioBuffer(out);
      const header = readWavHeader(await blob.arrayBuffer());
      downloadBlob(blob, `megaplan-${rate}hz.wav`);
      return `Downloaded megaplan-${rate}hz.wav · ${buf.sampleRate} → ${header.sampleRate} Hz · ${out.duration.toFixed(3)} s · ${header.channels} ch`;
    });
  };

  handlers['Silence Detector'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <div class="field-row" style="margin-top:8px">
        <label class="field-label">Threshold<input id="thr" class="num" type="number" min="0.001" max="0.1" step="0.001" value="0.01"></label>
        <label class="field-label">Min silence (ms)<input id="ms" class="num" type="number" min="20" max="5000" value="120"></label>
      </div>
    `, 'Detect');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const ranges = detectSilenceRanges(buf.getChannelData(0), buf.sampleRate, {
        threshold: Number(body.querySelector('#thr').value) || 0.01,
        minMs: Number(body.querySelector('#ms').value) || 120
      });
      const lines = ranges.map((r, i) => `${i + 1}. ${r.startSec.toFixed(2)}s – ${r.endSec.toFixed(2)}s (${(r.endSec - r.startSec).toFixed(2)}s)`);
      return ranges.length
        ? `${ranges.length} quiet region(s):\n${lines.join('\n')}`
        : 'No quiet regions longer than the minimum.';
    });
  };

  handlers['Silence Remover'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">Deletes quiet stretches above the minimum length. Downloads the shorter WAV.</p>
      <div class="field-row" style="margin-top:8px">
        <label class="field-label">Threshold<input id="thr" class="num" type="number" min="0.001" max="0.1" step="0.001" value="0.01"></label>
        <label class="field-label">Min silence (ms)<input id="ms" class="num" type="number" min="20" max="5000" value="180"></label>
      </div>
    `, 'Remove silence');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const result = removeSilencePlanar(planarFromBuffer(buf), buf.sampleRate, {
        threshold: Number(body.querySelector('#thr').value) || 0.01,
        minMs: Number(body.querySelector('#ms').value) || 180
      });
      savePlanar(result.channels, buf.sampleRate, 'megaplan-desilenced.wav');
      return `Downloaded megaplan-desilenced.wav · removed ${result.removedSec.toFixed(2)} s · kept ${result.keptSec.toFixed(2)} s`;
    });
  };

  handlers['Waveform Viewer'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <div class="panel" style="margin-top:10px;padding:8px">
        <canvas id="wf" style="width:100%;height:120px;display:block;border-radius:8px;background:var(--ink)"></canvas>
      </div>
    `, 'Show waveform');
    wireAudioRun(body, drop, async (ac, files) => {
      const f = files[0];
      const buf = await decodeFile(ac, f);
      drawWaveformCanvas(body.querySelector('#wf'), buf.getChannelData(0));
      return `${f.name}\nDuration ${buf.duration.toFixed(2)}s · ${buf.sampleRate} Hz · ${buf.numberOfChannels} ch`;
    });
  };

  handlers['Audio Fade In'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <label class="field-label" style="margin-top:8px">Fade seconds<input id="sec" class="num" type="number" min="0.05" max="30" step="0.05" value="1.5"></label>
    `, 'Fade in');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const sec = Number(body.querySelector('#sec').value) || 1.5;
      const faded = fadePlanar(planarFromBuffer(buf), buf.sampleRate, sec, 'in');
      savePlanar(faded, buf.sampleRate, 'megaplan-fade-in.wav');
      return `Downloaded megaplan-fade-in.wav · ${sec}s fade-in`;
    });
  };

  handlers['Audio Fade Out'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <label class="field-label" style="margin-top:8px">Fade seconds<input id="sec" class="num" type="number" min="0.05" max="30" step="0.05" value="1.5"></label>
    `, 'Fade out');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const sec = Number(body.querySelector('#sec').value) || 1.5;
      const faded = fadePlanar(planarFromBuffer(buf), buf.sampleRate, sec, 'out');
      savePlanar(faded, buf.sampleRate, 'megaplan-fade-out.wav');
      return `Downloaded megaplan-fade-out.wav · ${sec}s fade-out`;
    });
  };

  handlers['Podcast Loudness Checker'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">RMS, peak, and approximate dBFS. Not LUFS.</p>
    `, 'Check loudness');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const L = roughLoudness(buf.getChannelData(0), buf.sampleRate);
      const tip = L.dbfs > -14 ? 'Above −14 dBFS (loud for many podcast targets).'
        : L.dbfs < -24 ? 'Below −24 dBFS (quiet).'
          : 'Between −24 and −14 dBFS.';
      return `${files[0].name}\nDuration: ${L.durationSec.toFixed(2)} s\nRMS: ${L.rms.toFixed(4)}\nPeak: ${L.peak.toFixed(4)}\nApprox dBFS: ${L.dbfs.toFixed(1)}\n${tip}`;
    });
  };

  const toMp3 = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">Encodes MP3 in the browser. If the encoder fails to load, downloads WAV instead.</p>
      <label class="field-label" style="margin-top:8px">Bitrate
        <select id="kbps" class="sel">
          <option value="128">128 kbps</option>
          <option value="192" selected>192 kbps</option>
          <option value="256">256 kbps</option>
          <option value="320">320 kbps</option>
        </select>
      </label>
    `, 'Convert to MP3');
    wireAudioRun(body, drop, async (ac, files) => {
      const f = files[0];
      const buf = await decodeFile(ac, f);
      const kbps = Number(body.querySelector('#kbps').value) || 192;
      const result = await encodeMp3OrWav(planarFromBuffer(buf), buf.sampleRate, {
        kbps,
        baseName: 'megaplan-' + baseName(f)
      });
      return result.note;
    });
  };

  handlers['WAV to MP3'] = toMp3;
  handlers['M4A to MP3'] = toMp3;
  handlers['OGG to MP3'] = toMp3;

  handlers['MP3 to WAV'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `<p class="note">Decodes browser-supported audio to PCM WAV.</p>`, 'Convert to WAV');
    wireAudioRun(body, drop, async (ac, files) => {
      const f = files[0];
      const buf = await decodeFile(ac, f);
      downloadBlob(wavFromAudioBuffer(buf), `megaplan-${baseName(f)}.wav`);
      return `Downloaded megaplan-${baseName(f)}.wav · ${buf.duration.toFixed(2)}s · ${buf.sampleRate} Hz`;
    });
  };

  handlers['FLAC Converter'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">Converts FLAC (or other formats the browser can decode) to WAV. Safari often cannot decode FLAC.</p>
    `, 'Convert to WAV');
    wireAudioRun(body, drop, async (ac, files) => {
      const f = files[0];
      const buf = await decodeFile(ac, f);
      downloadBlob(wavFromAudioBuffer(buf), `megaplan-${baseName(f)}.wav`);
      return `Downloaded megaplan-${baseName(f)}.wav · ${buf.duration.toFixed(2)}s`;
    });
  };

  handlers['Audio Denoiser'] = (r, t) => mountVoiceCleanup(r, t, { label: 'Gate + high-pass' });
  handlers['Speech Cleanup'] = (r, t) => mountVoiceCleanup(r, t, { label: 'Clean speech' });
  handlers['Audio Dereverb'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">High-pass + gate only. Reduces rumble and hiss. Does not remove echo or reverb tails.</p>
      <div class="field-row" style="margin-top:8px">
        <label class="field-label">High-pass Hz<input id="cutoff" class="num" type="number" min="80" max="500" value="180"></label>
        <label class="field-label">Gate threshold<input id="thr" class="num" type="number" min="0.001" max="0.15" step="0.001" value="0.02"></label>
      </div>
    `, 'Reduce rumble');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const cleaned = highPassGate(planarFromBuffer(buf), buf.sampleRate, {
        cutoffHz: Number(body.querySelector('#cutoff').value) || 180,
        threshold: Number(body.querySelector('#thr').value) || 0.02,
        holdMs: 25
      });
      savePlanar(cleaned, buf.sampleRate, 'megaplan-room-reduced.wav');
      return 'Downloaded megaplan-room-reduced.wav (high-pass + gate; not dereverb).';
    });
  };
  handlers['Voice Isolation'] = (root, tool) => {
    const { body, drop } = mountAudioShell(root, tool, `
      <p class="note">High-pass + gate. Drops quiet background. Does not separate speakers or music.</p>
      <div class="field-row" style="margin-top:8px">
        <label class="field-label">High-pass Hz<input id="cutoff" class="num" type="number" min="60" max="400" value="140"></label>
        <label class="field-label">Gate threshold<input id="thr" class="num" type="number" min="0.001" max="0.1" step="0.001" value="0.015"></label>
      </div>
    `, 'Gate background');
    wireAudioRun(body, drop, async (ac, files) => {
      const buf = await decodeFile(ac, files[0]);
      const cleaned = highPassGate(planarFromBuffer(buf), buf.sampleRate, {
        cutoffHz: Number(body.querySelector('#cutoff').value) || 140,
        threshold: Number(body.querySelector('#thr').value) || 0.015
      });
      savePlanar(cleaned, buf.sampleRate, 'megaplan-voice-gate.wav');
      return 'Downloaded megaplan-voice-gate.wav (high-pass + gate; not voice separation).';
    });
  };

  handlers['Speech to Text'] = (root, tool) => {
    const body = mountShell(root, tool, `
      <p class="note">Uses the browser’s speech recognizer when available. MegaPLAN does not upload the audio. Unsupported in some browsers (often Firefox).</p>
      <div class="field-row">
        <label class="field-label">Language
          <select id="lang" class="sel">
            <option value="en-IN" selected>English (India)</option>
            <option value="en-US">English (US)</option>
            <option value="hi-IN">Hindi</option>
            <option value="ml-IN">Malayalam</option>
            <option value="ta-IN">Tamil</option>
          </select>
        </label>
      </div>
      <div class="button-row">
        <button class="btn primary" id="run">Start listening</button>
        <button class="btn secondary" id="stop">Stop</button>
        <button class="btn ghost" id="copy">Copy</button>
      </div>
      <pre id="tool-out" class="out" style="margin-top:12px;min-height:140px"></pre>
    `);
    let rec = null;
    body.querySelector('#run').onclick = () => {
      const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Rec) return setOut(body, 'This browser has no speech recognizer. Paste text into Transcript Cleaner instead.');
      rec = new Rec();
      rec.lang = body.querySelector('#lang').value || 'en-IN';
      rec.continuous = true;
      rec.interimResults = true;
      let finalText = '';
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += t + ' ';
          else interim += t;
        }
        setOut(body, (finalText + interim).trim() || 'Listening…');
      };
      rec.onerror = (e) => setOut(body, 'Speech error: ' + (e.error || 'unknown'));
      rec.onend = () => { if (finalText) setOut(body, finalText.trim()); };
      rec.start();
      setOut(body, 'Listening…');
    };
    body.querySelector('#stop').onclick = () => { try { rec?.stop(); } catch {} };
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
  };

  handlers['Transcript Cleaner'] = (root, tool) => {
    const body = mountShell(root, tool, textForm(`
      <p class="note">Strips fillers (um, uh, …), extra spaces, and loose punctuation. Stays on this device.</p>
    `));
    wireLiveStats(body);
    body.querySelector('#run').onclick = () => {
      const cleaned = cleanTranscript(body.querySelector('#tool-in').value);
      setOut(body, cleaned);
    };
    body.querySelector('#copy').onclick = async () => {
      await navigator.clipboard?.writeText(body.querySelector('#tool-out').textContent || '');
      toast('Copied');
    };
    body.querySelector('#download-out').onclick = () => {
      downloadText(body.querySelector('#tool-out').textContent || '', 'megaplan-transcript.txt');
    };
  };

  return handlers;
}

export const AUDIO_TOOL_TITLES = [
  'Audio Denoiser', 'Speech Cleanup', 'Audio Dereverb', 'Voice Isolation',
  'Audio Trimmer', 'Audio Cutter', 'Audio Merger', 'Audio Splitter',
  'Audio Normalizer', 'Audio Compressor', 'WAV to MP3', 'MP3 to WAV',
  'M4A to MP3', 'OGG to MP3', 'FLAC Converter', 'Audio Duration',
  'Silence Detector', 'Silence Remover', 'Mono to Stereo', 'Stereo to Mono',
  'Sample Rate Converter', 'Volume Changer', 'Audio Metadata Viewer',
  'Remove Audio Metadata', 'Waveform Viewer', 'Audio Fade In', 'Audio Fade Out',
  'Podcast Loudness Checker', 'Podcast Intro Trimmer', 'Speech to Text',
  'Transcript Cleaner'
];
