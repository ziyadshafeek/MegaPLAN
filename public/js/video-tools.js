/**
 * The video tools, mounted in the browser.
 *
 * Everything runs on this device with the platform's own decoders and
 * `MediaRecorder`. Where a job cannot be done — a browser that will not decode a
 * container, a file with no audio track — the tool says so instead of writing a
 * note and pretending.
 */
import {
  fileForm, mountShell, wireDrop, setOut, setProgress, downloadBlob, canvasToFile,
  loadJSZip, esc, calcForm, nums
} from './kit.js';
import {
  recordVideo, videoToGif, gifToVideo, extractAudio, audioBufferToWav,
  frameTimestamps, scaleToFit, evenSize, pickRecorderType, pickAudioType,
  formatBytes, extensionFor
} from './video-engine.js';

/* ------------------------------------------------------------------ *
 * Platform adapters
 * ------------------------------------------------------------------ */

const readBytes = blob => new Promise((resolve, reject) => {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer().then(resolve, reject);
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(fr.error || Error('The file could not be read.'));
  fr.readAsArrayBuffer(blob);
});

const isTypeSupported = t => {
  try { return window.MediaRecorder?.isTypeSupported ? window.MediaRecorder.isTypeSupported(t) : false; }
  catch { return false; }
};

const createImageElement = url => new Promise((resolve, reject) => {
  const img = new window.Image();
  img.addEventListener('load', () => resolve(img), { once: true });
  img.addEventListener('error', () => reject(Error('Cannot read that image.')), { once: true });
  img.src = url;
});

const createVideoElement = file => new Promise((resolve, reject) => {
  const v = document.createElement('video');
  v.preload = 'auto';
  v.playsInline = true;
  v.addEventListener('loadedmetadata', () => resolve(v), { once: true });
  v.addEventListener('error', () => reject(Error(`Cannot decode ${file.name || 'that file'}.`)), { once: true });
  v.src = URL.createObjectURL(file);
});

const platformDeps = () => ({
  createVideo: createVideoElement,
  createImage: createImageElement,
  createCanvas: (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }),
  MediaRecorderCtor: window.MediaRecorder,
  createObjectURL: f => URL.createObjectURL(f),
  revokeObjectURL: u => URL.revokeObjectURL(u),
  isTypeSupported,
  AudioContextCtor: window.AudioContext || window.webkitAudioContext || null,
  requestAnimationFrame: cb => requestAnimationFrame(cb),
  cancelAnimationFrame: id => cancelAnimationFrame(id)
});

/** Everything the browser must support before any of this is worth offering. */
export function videoSupport() {
  const canvas = document.createElement('canvas');
  return {
    decode: typeof document.createElement('video').canPlayType === 'function',
    record: !!window.MediaRecorder && !!pickRecorderType(isTypeSupported),
    audio: !!(window.AudioContext || window.webkitAudioContext),
    capture: !!canvas.captureStream,
    type: pickRecorderType(isTypeSupported)
  };
}

/* ------------------------------------------------------------------ *
 * Shared form
 * ------------------------------------------------------------------ */

const numField = (id, label, attrs = '') => `<label class="field-label">${esc(label)}<input id="${id}" class="field" type="number" ${attrs}></label>`;

/**
 * Builds the mount for a recording / frame tool.
 * @param {object} spec what the tool does and what it needs to ask for
 */
export function videoTool(root, tool, spec) {
  const extra = [
    spec.start || spec.end ? `<div class="field-row">${spec.start === false ? '' : numField('vStart', 'From (s)', 'min="0" step="0.1" placeholder="0"')}${spec.end === false ? '' : numField('vEnd', 'To (s)', 'min="0" step="0.1" placeholder="end"')}</div><p class="muted">Leave blank to use the full clip. To must be later than From when both are set.</p>` : '',
    spec.size ? `<div class="field-row">${numField('vW', 'Width', 'min="16" step="2"')}${numField('vH', 'Height', 'min="16" step="2"')}</div>
      <div class="field-row"><label class="field-label">Fit<select id="vMode" class="field"><option value="contain"${(spec.defaultMode || 'contain') === 'contain' ? ' selected' : ''}>Letterbox</option><option value="cover"${spec.defaultMode === 'cover' ? ' selected' : ''}>Crop to fill</option></select></label></div>` : '',
    spec.rotate ? `<div class="field-row">${numField('vRot', 'Rotate (°)', 'value="0" step="90"')}</div>` : '',
    spec.bitrate ? `<div class="field-row">${numField('vRate', 'Bit rate (kbps)', 'min="50" step="50"')}</div>` : '',
    spec.fps ? `<div class="field-row">${numField('vFps', 'FPS', 'min="1" max="30"')}</div>` : '',
    spec.frames || spec.sheet ? `<div class="field-row">${numField('vCount', 'Frame count', 'min="1" max="120" value="12"')}</div>` : '',
    spec.gif ? `<div class="field-row">${numField('vGifW', 'GIF width', 'min="64" max="800" step="2" value="320"')}${numField('vGifFps', 'GIF FPS', 'min="2" max="24" value="12"')}</div>` : '',
    spec.gifSource ? `<div class="field-row">${numField('vSeconds', 'Seconds to record', 'min="1" max="60" value="3"')}${numField('vGifSrcW', 'Width (optional)', 'min="64" max="1920" step="2"')}</div>
      <p class="muted">Plays the GIF and records that playback. Saves MP4 when this browser can encode it; otherwise WebM.</p>` : '',
    spec.audioOnly ? `<p class="muted">Exports WAV when the browser can decode the track; otherwise records while the file plays. Leave this tab open.</p>` : '',
    `<p class="muted" id="vNote"></p>`
  ].join('\n');

  const body = mountShell(root, tool, fileForm({
    accept: spec.accept || 'video/*',
    multiple: !!spec.multiple,
    label: spec.label || 'Choose a video',
    run: spec.run || 'Run',
    extra
  }));
  const drop = wireDrop(body);

  const val = id => {
    const el = body.querySelector('#' + id);
    return el && el.value !== '' ? Number(el.value) : null;
  };
  const note = body.querySelector('#vNote');
  if (note && spec.kind) {
    const t = pickRecorderType(isTypeSupported);
    note.textContent = t
      ? `Output: ${t}. Recording is real-time (30s in ≈ 30s). Stays on this device.`
      : 'Cannot record video in this browser. Use Chrome, Edge, or Firefox.';
  }

  body.querySelector('#run').onclick = async () => {
    const files = drop.getFiles();
    try {
      if (!files.length) throw Error('Choose a video first.');
      if (spec.gifSource) await runGifSource(body, files, val);
      else if (spec.kind) await runRecording(body, files, spec, val);
      else if (spec.frames || spec.sheet) await runFrames(body, files, val, spec);
      else if (spec.gif) await runGif(body, files, val);
      else if (spec.audioOnly) await runAudio(body, files);
      else if (spec.probe) await runProbe(body, files, spec);
    } catch (e) {
      setOut(body, 'Error: ' + e.message);
      setProgress(body, null);
    }
  };
  return body;
}

const num = (v, fallback) => (Number.isFinite(v) && v > 0 ? v : fallback);

async function runGifSource(body, files, val) {
  setProgress(body, 10, 'Reading GIF…');
  setOut(body, 'Recording GIF playback…');
  const res = await gifToVideo({
    file: files[0],
    seconds: num(val('vSeconds'), 3),
    width: val('vGifSrcW') || null,
    deps: platformDeps()
  }, msg => setOut(body, msg));
  const ext = extensionFor(res.mimeType);
  downloadBlob(res.blob, `megaplan-gif.${ext}`);
  const formatNote = /mp4/i.test(res.mimeType)
    ? 'Saved as MP4.'
    : 'This browser recorded WebM (MP4 encoding is not available here).';
  setOut(body, `${res.seconds}s → ${res.width}×${res.height} ${res.mimeType}, ${formatBytes(res.blob.size)}. ${formatNote}`);
  setProgress(body, 100, 'Done');
  setTimeout(() => setProgress(body, null), 700);
}

async function runRecording(body, files, spec, val) {
  setProgress(body, 12, 'Preparing…');
  setOut(body, 'Recording…');
  const opts = {
    files,
    kind: spec.kind,
    start: val('vStart') ?? 0,
    end: val('vEnd') ?? null,
    segments: spec.cut ? [[0, val('vStart') ?? 0], [val('vEnd') ?? null, null]] : null,
    width: val('vW') ?? null,
    height: val('vH') ?? null,
    mode: body.querySelector('#vMode')?.value || 'contain',
    rotate: val('vRot') ?? 0,
    fps: val('vFps') ?? null,
    bitrate: val('vRate') ? val('vRate') * 1000 : null,
    keepAudio: spec.keepAudio !== false,
    deps: platformDeps()
  };
  if (opts.start && opts.end && opts.end <= opts.start) throw Error('The end time must be after the start time.');
  const res = await recordVideo(opts, msg => setOut(body, (msg ? msg + '\n' : '') + 'Recording…'));
  downloadBlob(res.blob, `megaplan-${spec.kind}.${extensionFor(res.mimeType)}`);
  const { out } = res.plan;
  setOut(body, [
    `${formatBytes(res.size)} ${res.mimeType}`,
    `${out.w}×${out.h}${res.plan.rotate ? `, ${res.plan.rotate}°` : ''}, ${res.plan.fps} fps`,
    files.length > 1 ? `${files.length} clips joined` : '',
    res.plan.seconds ? `${res.plan.seconds.toFixed(1)}s` : ''
  ].filter(Boolean).join('\n'));
  setProgress(body, 100, 'Done');
  setTimeout(() => setProgress(body, null), 700);
}

/**
 * Capture frames into a ZIP, or lay them out as a contact sheet PNG.
 * Exported for browser acceptance tests.
 */
export async function captureVideoFrames(file, {
  count = 12, sheet = false, maxEdge = 1280, deps = platformDeps()
} = {}, onProgress = () => {}) {
  let url = null;
  const v = await deps.createVideo(file);
  try {
    if (!(Number.isFinite(v.duration) && v.duration > 0)) {
      url = deps.createObjectURL(file);
      v.src = url;
      await new Promise((resolve, reject) => {
        v.addEventListener('loadedmetadata', resolve, { once: true });
        v.addEventListener('error', () => reject(Error('Cannot read that video.')), { once: true });
      });
    }
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    if (!duration) throw Error('Cannot read video duration.');
    const size = scaleToFit({ w: v.videoWidth || 640, h: v.videoHeight || 360 }, maxEdge, maxEdge);
    const times = frameTimestamps(duration, { count: Math.max(1, Math.floor(count) || 12) });
    const canvas = deps.createCanvas(size.w, size.h);
    const ctx = canvas.getContext('2d');
    const shots = [];
    for (const [i, t] of times.entries()) {
      onProgress(`Frame ${i + 1} of ${times.length}…`);
      await new Promise((resolve, reject) => {
        v.addEventListener('seeked', resolve, { once: true });
        v.addEventListener('error', () => reject(Error('Seeking to ' + t.toFixed(2) + 's failed.')), { once: true });
        v.currentTime = t;
      });
      ctx.drawImage(v, 0, 0, size.w, size.h);
      const blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(Error('Frame encode failed')), 'image/png'));
      shots.push({ t, blob });
    }

    if (sheet) {
      const cols = Math.ceil(Math.sqrt(shots.length));
      const rows = Math.ceil(shots.length / cols);
      const cell = Math.max(80, Math.min(320, Math.round(size.w / Math.min(cols, 4))));
      const cw = evenSize(cell), chh = evenSize(Math.round(cell * size.h / size.w));
      const sheetCanvas = deps.createCanvas(evenSize(cw * cols), evenSize(chh * rows));
      const sctx = sheetCanvas.getContext('2d');
      sctx.fillStyle = '#111';
      sctx.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height);
      for (const [i, shot] of shots.entries()) {
        await new Promise((resolve, reject) => {
          v.addEventListener('seeked', resolve, { once: true });
          v.addEventListener('error', () => reject(Error('Seeking to ' + shot.t.toFixed(2) + 's failed.')), { once: true });
          v.currentTime = shot.t;
        });
        sctx.drawImage(v, (i % cols) * cw, Math.floor(i / cols) * chh, cw, chh);
      }
      const blob = await new Promise((res, rej) => sheetCanvas.toBlob(b => b ? res(b) : rej(Error('Sheet encode failed')), 'image/png'));
      return {
        kind: 'sheet',
        blob,
        name: 'megaplan-contact-sheet.png',
        frames: shots.length,
        cols, rows,
        width: sheetCanvas.width,
        height: sheetCanvas.height,
        times: shots.map(s => s.t)
      };
    }

    if (shots.length === 1) {
      return {
        kind: 'frame',
        blob: shots[0].blob,
        name: `megaplan-frame-${shots[0].t.toFixed(2)}s.png`,
        frames: 1,
        width: size.w,
        height: size.h,
        times: [shots[0].t]
      };
    }

    const zip = await loadJSZip();
    const z = new zip();
    shots.forEach((s, i) => z.file(`megaplan-frame-${String(i + 1).padStart(2, '0')}-${s.t.toFixed(2)}s.png`, s.blob));
    const out = await z.generateAsync({ type: 'blob' });
    return {
      kind: 'zip',
      blob: out,
      name: `megaplan-${shots.length}-frames.zip`,
      frames: shots.length,
      width: size.w,
      height: size.h,
      times: shots.map(s => s.t)
    };
  } finally {
    if (url) try { deps.revokeObjectURL(url); } catch { /* already gone */ }
  }
}

async function runFrames(body, files, val, spec = {}) {
  setProgress(body, 10, 'Reading the video…');
  const res = await captureVideoFrames(files[0], {
    count: num(val('vCount'), 12),
    sheet: !!spec.sheet,
    deps: platformDeps()
  }, msg => setProgress(body, 40, msg));
  downloadBlob(res.blob, res.name);
  if (res.kind === 'sheet') {
    setOut(body, `Contact sheet: ${res.frames} frames, ${res.cols}×${res.rows} grid, ${res.width}×${res.height}, ${formatBytes(res.blob.size)}\n${res.times[0].toFixed(2)}s → ${res.times.at(-1).toFixed(2)}s`);
  } else if (res.kind === 'frame') {
    setOut(body, `1 frame @ ${res.times[0].toFixed(2)}s (${res.width}×${res.height})`);
  } else {
    setOut(body, `${res.frames} frames ZIP (${formatBytes(res.blob.size)}), ${res.width}×${res.height}\n${res.times[0].toFixed(2)}s → ${res.times.at(-1).toFixed(2)}s`);
  }
  setProgress(body, 100, 'Done');
  setTimeout(() => setProgress(body, null), 700);
}

async function runGif(body, files, val) {
  setProgress(body, 10, 'Reading frames…');
  setOut(body, 'Building GIF…');
  const res = await videoToGif({
    file: files[0],
    fps: num(val('vGifFps'), 12),
    width: num(val('vGifW'), 320),
    deps: platformDeps()
  }, msg => setOut(body, msg));
  downloadBlob(res.blob, 'megaplan-video.gif');
  setOut(body, `GIF: ${res.frames} frames, ${res.width}×${res.height}, ${formatBytes(res.blob.size)} (256-colour palette).`);
  setProgress(body, 100, 'Done');
  setTimeout(() => setProgress(body, null), 700);
}

async function runAudio(body, files) {
  setProgress(body, 20, 'Reading the audio track…');
  const res = await extractAudio(files[0], {
    AudioContextCtor: window.AudioContext || window.webkitAudioContext,
    createVideo: createVideoElement,
    readBytes
  });
  if (res.kind === 'pcm') {
    downloadBlob(audioBufferToWav(res.buffer), 'megaplan-audio.wav');
    setOut(body, `Saved megaplan-audio.wav — ${res.buffer.duration.toFixed(2)}s, ${res.buffer.sampleRate} Hz, ${res.buffer.numberOfChannels} channel(s).`);
  } else if (res.kind === 'element') {
    const type = pickAudioType(isTypeSupported);
    if (!type) { setOut(body, 'Browser can play this file but cannot record its audio.'); return; }
    const stream = res.element.captureStream ? res.element.captureStream() : null;
    if (!stream) { setOut(body, 'Browser cannot capture audio from playback.'); return; }
    setOut(body, 'Recording audio from playback…');
    const rec = new window.MediaRecorder(stream, { mimeType: type });
    const chunks = [];
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    const done = new Promise(r => { rec.onstop = r; });
    rec.start(250);
    res.element.play().catch(() => {});
    await new Promise(r => setTimeout(r, Math.max(500, (res.element.duration || 1) * 1000 + 400)));
    rec.stop();
    await done;
    const blob = new Blob(chunks, { type });
    downloadBlob(blob, `megaplan-audio.${extensionFor(type)}`);
    setOut(body, `megaplan-audio.${extensionFor(type)} — ${formatBytes(blob.size)} ${type}`);
  } else {
    setOut(body, res.hint);
  }
  setProgress(body, 100, 'Done');
  setTimeout(() => setProgress(body, null), 700);
}

async function runProbe(body, files, spec = {}) {
  const deps = platformDeps();
  const file = files[0];
  const v = await deps.createVideo(file);
  const url = deps.createObjectURL(file);
  try {
    v.src = url;
    v.muted = true;
    await new Promise((resolve, reject) => {
      v.addEventListener('loadedmetadata', resolve, { once: true });
      v.addEventListener('error', () => reject(Error('Cannot decode that file.')), { once: true });
    });
    const lines = [
      file.name,
      `Duration: ${Number.isFinite(v.duration) ? v.duration.toFixed(2) : '?'} s`,
      `Frame: ${v.videoWidth}×${v.videoHeight}`,
      `File: ${formatBytes(file.size)}${file.type ? `, ${file.type}` : ''}`
    ];
    if (spec.thumbs) {
      const size = scaleToFit({ w: v.videoWidth, h: v.videoHeight }, 1280, 1280);
      const canvas = deps.createCanvas(size.w, size.h);
      await new Promise((resolve, reject) => {
        v.addEventListener('seeked', resolve, { once: true });
        v.addEventListener('error', () => reject(Error('Seeking failed.')), { once: true });
        v.currentTime = Math.min(0.5, (v.duration || 1) / 4);
      });
      canvas.getContext('2d').drawImage(v, 0, 0, size.w, size.h);
      await canvasToFile(canvas, 'image/png', 1, 'megaplan-thumbnail.png');
      lines.push(`Thumbnail: ${size.w}×${size.h} PNG`);
    }
    setOut(body, lines.join('\n'));
  } finally { try { deps.revokeObjectURL(url); } catch { /* already gone */ } }
}

function calcMount(root, tool, fields, fn) {
  const body = mountShell(root, tool, calcForm(fields));
  body.querySelector('#run').onclick = () => {
    try { setOut(body, fn(...nums(body, fields.length))); }
    catch (e) { setOut(body, 'Error: ' + e.message); }
  };
  return body;
}

/* ------------------------------------------------------------------ *
 * Tool specs
 * ------------------------------------------------------------------ */

const RECORD = { accept: 'video/*', label: 'Choose a video', run: 'Record' };

export const VIDEO_TOOLS = {
  'Video Trimmer': { ...RECORD, kind: 'trim', size: true, run: 'Trim', start: true, end: true },
  'Video Cutter': { ...RECORD, kind: 'cutout', run: 'Cut out', start: true, end: true, cut: true },
  'Mute Video': { ...RECORD, kind: 'mute', run: 'Remove audio', keepAudio: false },
  'Video Compressor': { ...RECORD, kind: 'compress', run: 'Compress', size: true, bitrate: true, fps: true },
  'Resize Video': { ...RECORD, kind: 'resize', run: 'Resize', size: true },
  'Crop Video': { ...RECORD, kind: 'crop', run: 'Crop', size: true, defaultMode: 'cover' },
  'Rotate Video': { ...RECORD, kind: 'rotate', run: 'Rotate', rotate: true },
  'Video Merger': { accept: 'video/*', label: 'Choose clips (play order)', run: 'Join', multiple: true, kind: 'merge' },
  'MP4 to WebM': { ...RECORD, kind: 'convert', run: 'Convert to WebM' },
  'WebM to MP4': { ...RECORD, kind: 'convert', run: 'Convert to MP4' },
  'GIF to Video': { accept: 'image/gif', label: 'Choose a GIF', run: 'Convert to video', gifSource: true },
  // Legacy registry title kept so older bookmarks still mount the same tool.
  'GIF to MP4': { accept: 'image/gif', label: 'Choose a GIF', run: 'Convert to video', gifSource: true },
  'Extract Audio': { accept: 'video/*,audio/*', label: 'Choose a video or audio file', run: 'Extract audio', audioOnly: true },
  'Extract Frames': { accept: 'video/*', label: 'Choose a video', run: 'Extract frames', frames: true },
  'Video to GIF': { accept: 'video/*', label: 'Choose a video', run: 'Make a GIF', gif: true },
  'Video Contact Sheet': { accept: 'video/*', label: 'Choose a video', run: 'Contact sheet', sheet: true },
  'Video Thumbnail Extractor': { accept: 'video/*', label: 'Choose a video', run: 'Capture frame', probe: true, thumbs: true },
  'Public Video Frame Extractor': { accept: 'video/*', label: 'Choose a video', run: 'Capture frame', probe: true, thumbs: true }
};

/** Mounts a video tool by title. */
export function mountVideoTool(root, tool) {
  const spec = VIDEO_TOOLS[tool.title];
  if (spec) return videoTool(root, tool, spec);
  if (tool.title === 'Video Duration' || tool.title === 'Video Metadata Viewer') {
    return videoTool(root, tool, { accept: 'video/*', label: 'Choose a video', run: 'Inspect', probe: true });
  }
  return null;
}

/**
 * @param {Record<string, Function>} handlers
 */
export function register(handlers) {
  for (const title of Object.keys(VIDEO_TOOLS)) {
    handlers[title] = (root, tool) => mountVideoTool(root, tool);
  }
  handlers['Video Duration'] = (root, tool) => mountVideoTool(root, tool);
  handlers['Video Metadata Viewer'] = (root, tool) => mountVideoTool(root, tool);
  handlers['Frame Rate Calculator'] = (root, tool) => calcMount(root, tool, ['Frames', 'Seconds'], (f, s) => s ? `${(f / s).toFixed(3)} fps` : 'Enter seconds.');
  handlers['Video Bitrate Calculator'] = (root, tool) => calcMount(root, tool, ['Size MB', 'Duration s'], (m, d) => d ? `${((m * 8 * 1024) / d).toFixed(1)} kbps` : 'Enter duration.');
}
