/* Видео ба дуу засагч — бүх зүйл хөтөч дотор ажиллана.
 *  - ffmpeg.wasm : видео тайрах, дуу салгах, MP3 болгох
 *  - Web Audio   : дууны долгион, хураалт, дуу засвар
 */
'use strict';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ICON = (id, cls = '') => `<svg class="ic ${cls}"><use href="#i-${id}"/></svg>`;

function fmt(t) {
  t = isFinite(t) ? Math.round(t * 100) / 100 : 0; // 59.999 → 60 (0:60.00 гэж гаргахгүй)
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = (t - h * 3600 - m * 60).toFixed(2).padStart(5, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
function fmtSize(bytes) {
  return bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
}
function baseName(name) {
  return (name || 'файл').replace(/\.[^.]+$/, '');
}
function safeExt(name, fallback) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
  return m ? m[1].toLowerCase() : fallback;
}

let toastTimer;
function toast(msg, isErr) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (isErr ? ' err' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), isErr ? 7000 : 2800);
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ------------------------------------------------------------------ */
/* Цэс (Видео / Дуу)                                                   */
/* ------------------------------------------------------------------ */
function showTab(name) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  for (const t of ['video', 'image', 'audio']) $('#tab-' + t).hidden = name !== t;
  window.scrollTo({ top: 0 });
  if (name === 'audio') requestAnimationFrame(drawWave);
  if (name === 'image') requestAnimationFrame(drawImagePreview);
}
document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

/* ------------------------------------------------------------------ */
/* ffmpeg.wasm                                                         */
/* ------------------------------------------------------------------ */
let ffmpeg = null;
let ffmpegLoading = null;
let progressCb = null;
const ffLog = [];

async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  if (!ffmpegLoading) {
    ffmpegLoading = (async () => {
      const ff = new FFmpegWASM.FFmpeg();
      ff.on('progress', ({ progress }) => {
        if (progressCb && isFinite(progress)) progressCb(clamp(progress, 0, 1));
      });
      ff.on('log', ({ message }) => {
        ffLog.push(message);
        if (ffLog.length > 400) ffLog.shift();
      });
      await ff.load({
        coreURL: new URL('vendor/ffmpeg-core.js', location.href).href,
        wasmURL: new URL('vendor/ffmpeg-core.wasm', location.href).href,
      });
      ffmpeg = ff;
      return ff;
    })();
    ffmpegLoading.catch(() => (ffmpegLoading = null));
  }
  return ffmpegLoading;
}
function resetFFmpeg() {
  if (ffmpeg) {
    try { ffmpeg.terminate(); } catch {}
  }
  ffmpeg = null;
  ffmpegLoading = null;
}

// Stream-copy нь кодекийг хэвээр хадгалдаг тул гаралтын формат тохирох ёстой
// (жишээ нь VP8/VP9 нь .mp4 дотор багтдаггүй).
function copyExt(file) {
  const e = safeExt(file.name, 'mp4');
  return ['mp4', 'mov', 'm4v', 'webm', 'mkv'].includes(e) ? e : 'mp4';
}
function videoMime(ext) {
  return ext === 'webm' ? 'video/webm' : ext === 'mkv' ? 'video/x-matroska' : ext === 'mov' ? 'video/quicktime' : 'video/mp4';
}

let cancelled = false;
function setBar(p) {
  const bar = document.querySelector('#busy .bar');
  if (p == null) {
    bar.classList.add('indeterminate');
    $('#busyBar').style.width = '';
  } else {
    bar.classList.remove('indeterminate');
    $('#busyBar').style.width = Math.round(p * 100) + '%';
  }
}
const LOADING_ENGINE = 'Боловсруулагчийг ачаалж байна… (анх удаа ~30MB, түр хүлээнэ үү)';

let busyJob = 0; // цуцалсан хуучин ажил шинэ ажлын цонхыг хаахгүйн тулд
async function withBusy(label, fn) {
  const job = ++busyJob;
  cancelled = false;
  $('#busyLabel').textContent = label;
  setBar(null);
  $('#busy').hidden = false;
  try {
    return await fn();
  } catch (err) {
    if (!cancelled && job === busyJob) {
      console.error(err);
      const msg = String(err && err.message ? err.message : err);
      if (/memory|allocation|RangeError|OOM/i.test(msg)) {
        resetFFmpeg();
        toast('Үр дүнгийн файл хэт том болж хөтөчийн санах ой хүрсэнгүй. Арай богино хэсэг сонгоод дахин оролдоно уу.', true);
      } else if (/ffmpeg failed/.test(msg)) {
        resetFFmpeg();
        toast('Боловсруулалт амжилтгүй боллоо. Өөр файл эсвэл MP4 хэлбэртэй видеогоор оролдоно уу.', true);
      } else {
        toast('Алдаа гарлаа: ' + String(err && err.message ? err.message : err), true);
      }
    }
    return null;
  } finally {
    if (job === busyJob) {
      progressCb = null;
      $('#busy').hidden = true;
    }
  }
}
$('#busyCancel').addEventListener('click', () => {
  cancelled = true;
  busyJob++;
  resetFFmpeg();
  $('#busy').hidden = true;
  toast('Цуцаллаа');
});

/** Файлыг санах ой руу хуулалгүй (хэдэн GB ч байсан) ffmpeg-д дискнээс нь шууд уншуулна. */
let mountSeq = 0;
async function withInputs(ff, files, fn) {
  const dir = '/in' + ++mountSeq;
  await ff.createDir(dir);
  await ff.mount('WORKERFS', { files }, dir);
  try {
    return await fn(files.map((f) => `${dir}/${f.name}`));
  } finally {
    try { await ff.unmount(dir); } catch {}
    try { await ff.deleteDir(dir); } catch {}
  }
}
const withInput = (ff, file, fn) => withInputs(ff, [file], ([p]) => fn(p));

/** Дуу/видеоны урт: эхлээд <audio> элементээр (хурдан), болохгүй бол ffmpeg-ээр. */
async function mediaDuration(file, el) {
  const d = await new Promise((res) => {
    const a = el || document.createElement('audio');
    a.preload = 'metadata';
    a.onloadedmetadata = () => res(a.duration);
    a.onerror = () => res(NaN);
    a.src = URL.createObjectURL(file);
    setTimeout(() => res(NaN), 8000);
  });
  if (isFinite(d) && d > 0) return d;
  const info = await withBusy('Дууны уртыг уншиж байна…', () => probeMedia(file));
  return (info && info.duration) || 0;
}

/** Видео/дууны урт, кодекийг ffmpeg-ээр уншина. */
async function probeMedia(file) {
  const ff = await getFFmpeg();
  return withInput(ff, file, async (path) => {
    ffLog.length = 0;
    await ff.exec(['-hide_banner', '-i', path, '-t', '0', '-f', 'null', '-']);
    const log = ffLog.join('\n');
    const dm = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
    const vm = /Stream #[^\n]*?Video:\s*([a-z0-9_]+)([^\n]*)/i.exec(log);
    const am = /Stream #[^\n]*?Audio:\s*([a-z0-9_]+)([^\n]*)/i.exec(log);
    const res = vm && /\b(\d{2,5})x(\d{2,5})\b/.exec(vm[2]);
    const abr = am && /(\d+) kb\/s/.exec(am[2]);
    const ar = am && /(\d+) Hz/.exec(am[2]);
    return {
      duration: dm ? +dm[1] * 3600 + +dm[2] * 60 + parseFloat(dm[3]) : 0,
      vcodec: vm ? vm[1].toLowerCase() : null,
      acodec: am ? am[1].toLowerCase() : null,
      width: res ? +res[1] : 0,
      height: res ? +res[2] : 0,
      abitrate: abr ? +abr[1] : 0,
      arate: ar ? +ar[1] : 0,
    };
  });
}

/** Нэг оролтын файл дээр ffmpeg-ийн алхмуудыг дараалан ажиллуулна. 'IN' нь оролтын файл. */
async function runSteps(file, steps, label) {
  const ff = await getFFmpeg();
  const data = await withInput(ff, file, (inPath) => runStepsOn(ff, inPath, steps, label));
  // том файл гаргасны дараа ffmpeg-ийн санах ой дүүрч дараагийн ажил гацдаг байсан
  if (data && data.length > 50 * 1048576) resetFFmpeg();
  return data;
}

/** MP4/MOV файлын видеоны keyframe-үүдийн цагийг (секунд) moov-оос шууд уншина. Бусад форматад null. */
async function mp4Keyframes(file) {
  const rd = async (pos, len) => new DataView(await file.slice(pos, pos + len).arrayBuffer());
  let pos = 0;
  let mv = null;
  while (pos + 8 <= file.size) {
    const h = await rd(pos, 16);
    let len = h.getUint32(0);
    const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
    if (len === 1) len = Number(h.getBigUint64(8));
    else if (len === 0) len = file.size - pos;
    if (len < 8) return null;
    if (type === 'moov') {
      if (len > 300 * 1048576) return null;
      mv = await rd(pos, len);
      break;
    }
    pos += len;
  }
  if (!mv) return null;
  const u32 = (o) => mv.getUint32(o);
  const str4 = (o) => String.fromCharCode(mv.getUint8(o), mv.getUint8(o + 1), mv.getUint8(o + 2), mv.getUint8(o + 3));
  const kids = (a, b) => {
    const out = [];
    for (let o = a; o + 8 <= b; ) {
      let len = u32(o);
      if (len === 1) len = Number(mv.getBigUint64(o + 8));
      if (len < 8 || o + len > b) break;
      out.push({ t: str4(o + 4), a: o, b: o + len });
      o += len;
    }
    return out;
  };
  const pick = (list, t) => list.find((x) => x.t === t);
  const top = kids(8, mv.byteLength);
  const mvhd = pick(top, 'mvhd');
  const movieScale = mvhd ? (mv.getUint8(mvhd.a + 8) === 1 ? u32(mvhd.a + 28) : u32(mvhd.a + 20)) : 0;
  for (const trak of top.filter((x) => x.t === 'trak')) {
    const tk = kids(trak.a + 8, trak.b);
    const mdia = pick(tk, 'mdia');
    if (!mdia) continue;
    const md = kids(mdia.a + 8, mdia.b);
    const hdlr = pick(md, 'hdlr');
    const mdhd = pick(md, 'mdhd');
    if (!hdlr || !mdhd || str4(hdlr.a + 16) !== 'vide') continue;
    const scale = mv.getUint8(mdhd.a + 8) === 1 ? u32(mdhd.a + 28) : u32(mdhd.a + 20);
    const minf = pick(md, 'minf');
    const stbl = minf && pick(kids(minf.a + 8, minf.b), 'stbl');
    if (!stbl || !scale) return null;
    const sb = kids(stbl.a + 8, stbl.b);
    const stts = pick(sb, 'stts');
    const stss = pick(sb, 'stss');
    const ctts = pick(sb, 'ctts');
    if (!stts || !stss) return null; // stss байхгүй = бүх кадр keyframe (тайрахад зөрөхгүй)
    // edit list: эхний хоосон хэсэг ба media_time шилжилт
    let shift = 0;
    const edts = pick(tk, 'edts');
    const elst = edts && pick(kids(edts.a + 8, edts.b), 'elst');
    if (elst) {
      const v1 = mv.getUint8(elst.a + 8) === 1;
      const n = u32(elst.a + 12);
      for (let i = 0, o = elst.a + 16; i < n; i++, o += v1 ? 20 : 12) {
        const segDur = v1 ? Number(mv.getBigUint64(o)) : u32(o);
        const mediaTime = v1 ? Number(mv.getBigInt64(o + 8)) : mv.getInt32(o + 4);
        if (mediaTime === -1) { if (movieScale) shift += segDur / movieScale; continue; }
        shift -= mediaTime / scale;
        break;
      }
    }
    const nKeys = u32(stss.a + 12);
    const keys = [];
    for (let i = 0; i < nKeys; i++) keys.push(u32(stss.a + 16 + i * 4) - 1); // 0-ээс эхэлсэн дугаар
    // кадр бүрийн dts (stts), pts шилжилт (ctts)
    let ki = 0, sample = 0, dts = 0;
    const dtsOf = new Map();
    const nStts = u32(stts.a + 12);
    for (let e = 0; e < nStts && ki < keys.length; e++) {
      const cnt = u32(stts.a + 16 + e * 8);
      const delta = u32(stts.a + 20 + e * 8);
      while (ki < keys.length && keys[ki] < sample + cnt) {
        dtsOf.set(keys[ki], dts + (keys[ki] - sample) * delta);
        ki++;
      }
      sample += cnt;
      dts += cnt * delta;
    }
    const ctOf = new Map();
    if (ctts) {
      const v1 = mv.getUint8(ctts.a + 8) === 1;
      const nC = u32(ctts.a + 12);
      let s0 = 0, kj = 0;
      for (let e = 0; e < nC && kj < keys.length; e++) {
        const cnt = u32(ctts.a + 16 + e * 8);
        const off = v1 ? mv.getInt32(ctts.a + 20 + e * 8) : u32(ctts.a + 20 + e * 8);
        while (kj < keys.length && keys[kj] < s0 + cnt) { ctOf.set(keys[kj], off); kj++; }
        s0 += cnt;
      }
    }
    return keys.filter((k) => dtsOf.has(k)).map((k) => (dtsOf.get(k) + (ctOf.get(k) || 0)) / scale + shift).sort((x, y) => x - y);
  }
  return null;
}
async function runStepsOn(ff, inName, steps, label) {
  const made = [];
  try {
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      if (label) $('#busyLabel').textContent = steps.length > 1 ? `${label} (${i + 1}/${steps.length})` : label;
      setBar(0);
      progressCb = (p) => setBar((i + p) / steps.length);
      ffLog.length = 0;
      if (st.list) await ff.writeFile('list.txt', new TextEncoder().encode(st.list));
      const code = await ff.exec(st.args.map((a) => (a === 'IN' ? inName : a)));
      if (code !== 0) throw new Error('ffmpeg failed.\n' + ffLog.slice(-4).join('\n'));
      if (st.output) made.push(st.output);
    }
    return await ff.readFile(made[made.length - 1]);
  } finally {
    for (const n of [...made, 'list.txt']) {
      try { await ff.deleteFile(n); } catch {}
    }
  }
}

/* ------------------------------------------------------------------ */
/* ВИДЕО                                                               */
/* ------------------------------------------------------------------ */
const vid = { file: null, url: null, duration: 0, start: 0, end: 0, previewing: false, playable: true, info: null, setupFor: null, probing: null, keys: null, w: 0, h: 0 };
const LONG_VIDEO = 10 * 60; // үүнээс урт видеонд «анхны дуугаараа» салгахыг санал болгоно
const vQuality = () => document.querySelector('input[name=vq]:checked').value;
// t-ээс өмнөх (эсвэл яг t дээрх) хамгийн ойрын keyframe
function keyBefore(t) {
  const k = vid.keys;
  if (!k || !k.length) return t;
  let lo = 0, hi = k.length - 1, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (k[mid] <= t + 0.01) { best = k[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return Math.max(0, best);
}
const CODEC_NAMES = { hevc: 'HEVC (H.265)', h265: 'HEVC (H.265)', av1: 'AV1', mpeg4: 'MPEG-4 Part 2', prores: 'ProRes', vp9: 'VP9', h264: 'H.264', mpeg2video: 'MPEG-2', wmv3: 'WMV', msmpeg4v3: 'DivX' };
const player = $('#vPlayer');
const tl = $('#vTimeline');

const vMode = () => document.querySelector('input[name=vmode]:checked').value;

for (const id of ['#vFile', '#vFile2']) {
  $(id).addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) loadVideo(f);
  });
}

function loadVideo(file) {
  if (vid.url) URL.revokeObjectURL(vid.url);
  vid.file = file;
  vid.url = URL.createObjectURL(file);
  vid.duration = 0;
  vid.playable = true;
  vid.info = null;
  vid.setupFor = null;
  vid.probing = null;
  vid.keys = null;
  vid.w = vid.h = 0;
  player.hidden = false;
  $('#vNoPreview').hidden = true;
  $('#vName').textContent = file.name + ' · ' + fmtSize(file.size);
  $('#vResults').innerHTML = '';
  player.src = vid.url;
  player.load();
}
player.addEventListener('loadedmetadata', () => {
  if (!vid.file || vid.setupFor === vid.file || vid.probing === vid.file) return;
  // урт нь тодорхойгүй эсвэл зөвхөн дуу нь тоглож байвал (videoWidth 0) кодекийг шалгана
  if (!isFinite(player.duration) || !player.duration || player.videoWidth === 0) {
    handleUnplayable();
    return;
  }
  vid.playable = true;
  setupVideoEditor(player.duration);
});
player.addEventListener('error', () => {
  if (vid.file && vid.setupFor !== vid.file) handleUnplayable();
});

// Хөтөч тоглуулж чадахгүй видео (ихэвчлэн HEVC/H.265): урьдчилж үзэхгүйгээр засварлана
async function handleUnplayable() {
  const file = vid.file;
  if (vid.probing === file || vid.setupFor === file) return;
  vid.probing = file;
  const info = await withBusy('Видеог шалгаж байна…', () => probeMedia(file));
  if (vid.file !== file) return;
  vid.probing = null;
  if (!info || !info.duration) {
    return toast('Энэ файлыг уншиж чадсангүй. Файл эвдэрсэн эсвэл видео биш байж магадгүй.', true);
  }
  if (!info.vcodec) {
    return toast('Энэ файлд видео алга байна. Дууны файл бол «Дуу» хэсэгт нээнэ үү.', true);
  }
  vid.playable = false;
  vid.info = info;
  setupVideoEditor(info.duration);
}

function setupVideoEditor(duration) {
  vid.setupFor = vid.file;
  vid.duration = duration;
  vid.start = 0;
  vid.end = duration;
  $('#vEmpty').hidden = true;
  $('#vEditor').hidden = false;
  $('#vTotalT').textContent = fmt(duration);
  player.hidden = !vid.playable;
  const np = $('#vNoPreview');
  np.hidden = vid.playable;
  if (!vid.playable) {
    const c = vid.info && vid.info.vcodec;
    const name = CODEC_NAMES[c] || (c ? c.toUpperCase() : 'энэ');
    np.innerHTML = `<b>Энэ хөтөч дээр урьдчилж үзэх боломжгүй</b>` +
      `Видео нь <b style="display:inline">${name}</b> кодектой тул энэ хөтөч тоглуулж чадахгүй байна. ` +
      `Гэхдээ доор минут, секундээ бичээд таслах, дууг нь салгах боломжтой.` +
      `<span class="muted">Урьдчилж үзэх бол Safari (Mac, iPhone) эсвэл Microsoft Edge дээр нээнэ үү.</span>`;
  }
  for (const id of ['#vPreview', '#vSetStart', '#vSetEnd']) $(id).disabled = !vid.playable;
  // 1 цагаас урт бол «цаг» нүдийг харуулна
  document.querySelectorAll('#task-cut .hbox').forEach((el) => (el.hidden = duration < 3600));
  $('#vAudFmt').value = duration > LONG_VIDEO ? 'copy' : 'mp3';
  document.querySelector('input[name=vq][value=copy]').checked = true;
  vid.w = vid.playable ? player.videoWidth : (vid.info && vid.info.width) || 0;
  vid.h = vid.playable ? player.videoHeight : (vid.info && vid.info.height) || 0;
  vRangeError = '';
  updateVideoUI();
  updateMusicUI();
  // keyframe-үүдийг уншаад «анхны чанараар» тайрах бодит цэгийг урьдчилж харуулна
  const file = vid.file;
  mp4Keyframes(file)
    .then((k) => { if (vid.file === file) { vid.keys = k; updateVideoUI(); } })
    .catch((e) => console.warn('keyframes', e));
}
player.addEventListener('pause', () => (vid.previewing = false));

// Таслах / Дуу салгах / Дуугүй болгох
document.querySelectorAll('.seg-btn').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    for (const t of ['cut', 'audio', 'mute', 'music']) $('#task-' + t).hidden = t !== b.dataset.task;
  })
);

const tlPct = (t) => (vid.duration ? (t / vid.duration) * 100 : 0) + '%';

function updateVideoUI() {
  if (!vid.duration) return;
  const { start, end, duration } = vid;
  const mode = vMode();
  tl.classList.toggle('mode-cut', mode === 'cut');
  tl.classList.toggle('mode-keep', mode === 'keep');
  $('#vRange').style.left = tlPct(start);
  $('#vRange').style.width = ((end - start) / duration) * 100 + '%';
  $('#vHS').style.left = tlPct(start);
  $('#vHE').style.left = tlPct(end);
  syncVideoInputs();
  const exact = vQuality() === 'exact';
  // «анхны чанараар» үед бодит тайрах цэг: эхлэл (эсвэл хасах хэсгийн төгсгөл) өмнөх keyframe руу ухарна
  let effStart = start;
  let effEnd = end;
  let snap = '';
  vid.copyImpossible = false;
  if (!exact && vid.keys) {
    if (mode === 'keep') {
      const k = keyBefore(start);
      if (start - k > 0.3) {
        effStart = k;
        snap = `Анхны чанараар гаргахад видео ${mmssText(k)}-ээс эхэлнэ (таны бичсэнээс ${mmssText(start - k)} эрт).`;
      }
    } else {
      const k = keyBefore(end);
      if (end - k > 0.3) {
        if (k <= start + 0.05) {
          vid.copyImpossible = true;
          snap = 'Энэ хэсгийг анхны чанараар хасах боломжгүй (хоёр цэг нэг keyframe-ийн дотор байна). «Яг секундээр»-ийг сонгоно уу.';
        } else {
          effEnd = k;
          snap = `Анхны чанараар гаргахад хасагдах хэсэг ${mmssText(k)}-д дуусна (таны бичсэнээс ${mmssText(end - k)} эрт), тэр хооронд нь үлдэнэ.`;
        }
      }
    }
  }
  const resultLen = mode === 'keep' ? end - effStart : duration - (effEnd - start);
  const sum = $('#vSummary');
  sum.classList.toggle('err', !!vRangeError);
  sum.textContent = vRangeError
    ? vRangeError
    : mode === 'keep'
      ? `Үлдэх хэсэг: ${mmssText(effStart)} → ${mmssText(end)} · үр дүн ${mmssText(resultLen)}`
      : `Хасагдах хэсэг: ${mmssText(start)} → ${mmssText(effEnd)} · үр дүн ${mmssText(resultLen)}`;
  const note = $('#vQNote');
  let text = '';
  if (exact) {
    // 1080p: төхөөрөмжийн кодлогчоор (WebCodecs) бодит хугацаанаас ~8, ffmpeg.wasm-аар ~1.5 дахин хурдан
    const px = (vid.w || 1280) * (vid.h || 720);
    const speed = Math.min(40, ((HAS_WC ? 8 : 1.5) * 1920 * 1080) / px);
    const mins = resultLen / speed / 60;
    text = mins < 1
      ? 'Яг секундээр: ойролцоогоор 1 минутаас бага хугацаа шаардана.'
      : `Яг секундээр: ойролцоогоор ${Math.ceil(mins)} минут шаардана (компьютерийн хурдаас хамаарна).` +
        (mins > 15 ? ' Удаан тул боломжтой бол «Анхны чанараар»-ыг ашиглана уу.' : '');
  } else if (snap) {
    const k = vid.keys;
    const gap = k && k.length > 1 ? (k[k.length - 1] - k[0]) / (k.length - 1) : 0;
    text = snap + (gap > 1 ? ` Энэ видеонд keyframe ойролцоогоор ${Math.round(gap)} секунд тутамд байна.` : '') +
      (vid.copyImpossible ? '' : ' Яг секундээр хүсвэл «Яг секундээр»-ийг сонгоно уу.');
  } else if (!vid.keys) {
    text = '';
  }
  note.hidden = !text || !!vRangeError;
  note.textContent = text;
}
document.querySelectorAll('input[name=vq]').forEach((r) => r.addEventListener('change', updateVideoUI));
document.querySelectorAll('input[name=vmode]').forEach((r) => r.addEventListener('change', updateVideoUI));

// цагийн шугам (хулгана ба хуруу)
let tlDrag = null;
function tlTime(ev) {
  const r = tl.getBoundingClientRect();
  return clamp((ev.clientX - r.left) / r.width, 0, 1) * vid.duration;
}
function tlApply(ev) {
  const t = tlTime(ev);
  if (tlDrag === 's') {
    vid.start = Math.min(t, vid.end - 0.05);
    if (vid.playable) player.currentTime = vid.start;
  } else if (tlDrag === 'e') {
    vid.end = Math.max(t, vid.start + 0.05);
    if (vid.playable) player.currentTime = Math.max(0, vid.end - 0.05);
  } else if (vid.playable) {
    player.currentTime = t;
  }
  updateVideoUI();
}
tl.addEventListener('pointerdown', (ev) => {
  if (!vid.duration) return;
  ev.preventDefault();
  const h = ev.target.closest('.tl-handle');
  if (h) tlDrag = h.id === 'vHS' ? 's' : 'e';
  else {
    // хамгийн ойр бариулыг сонгох (хуруугаар барихад хялбар)
    const t = tlTime(ev);
    const px = (x) => Math.abs(x - t) / vid.duration * tl.getBoundingClientRect().width;
    tlDrag = Math.min(px(vid.start), px(vid.end)) < 14 ? (px(vid.start) < px(vid.end) ? 's' : 'e') : 'seek';
  }
  tl.setPointerCapture(ev.pointerId);
  tlApply(ev);
});
tl.addEventListener('pointermove', (ev) => tlDrag && tlApply(ev));
tl.addEventListener('pointerup', () => (tlDrag = null));
tl.addEventListener('pointercancel', () => (tlDrag = null));

$('#vSetStart').addEventListener('click', () => {
  vid.start = clamp(player.currentTime, 0, vid.duration);
  if (vid.end <= vid.start + 0.05) vid.end = vid.duration;
  updateVideoUI();
});
$('#vSetEnd').addEventListener('click', () => {
  vid.end = clamp(player.currentTime, 0, vid.duration);
  if (vid.start >= vid.end - 0.05) vid.start = 0;
  updateVideoUI();
});

/* ---- видео: «хэдэн мин, сек-ээс хэдэн мин, сек хүртэл» ---- */
// (splitMS, mmssText, readField, writeField нь доорх дууны хэсэгт байгаа ерөнхий функцууд)
const VIN = {
  from: { h: $('#vFromH'), m: $('#vFromM'), s: $('#vFromS') },
  to: { h: $('#vToH'), m: $('#vToM'), s: $('#vToS') },
};
const vInputs = [VIN.from.h, VIN.from.m, VIN.from.s, VIN.to.h, VIN.to.m, VIN.to.s];
let vRangeError = '';
const typingVideoRange = () => vInputs.includes(document.activeElement);

function syncVideoInputs() {
  // хэрэглэгч бичиж байх үед дарж бичихгүй; бичиж дуусахад зөв утгаар нь цэгцэлнэ
  if (typingVideoRange()) return;
  writeField(VIN.from, vid.start);
  writeField(VIN.to, vid.end);
  vRangeError = '';
}
function applyVideoInputs() {
  if (!vid.duration) return;
  const dur = vid.duration;
  let a = readField(VIN.from);
  let b = readField(VIN.to);
  if (a === null) a = 0; // хоосон эхлэх = видеоны эхлэл
  if (b === null) b = dur; // хоосон дуусах = видеоны төгсгөл
  vRangeError = '';
  if (isNaN(a) || isNaN(b)) {
    vRangeError = 'Зөвхөн тоо бичнэ үү. Жишээ нь 1 мин 30 сек.';
  } else if (a >= dur) {
    VIN.from.h.classList.add('bad');
    VIN.from.m.classList.add('bad');
    VIN.from.s.classList.add('bad');
    vRangeError = `Эхлэх цаг видеоны уртаас хэтэрсэн байна. Нийт урт ${mmssText(dur)}.`;
  } else if (b <= a + 0.05) {
    VIN.to.h.classList.add('bad');
    VIN.to.m.classList.add('bad');
    VIN.to.s.classList.add('bad');
    vRangeError = '«Дуусах» нь «Эхлэх»-ээс хойно байх ёстой.';
  } else {
    vid.start = a;
    vid.end = Math.min(dur, b); // уртаас хэтэрвэл төгсгөл хүртэл
  }
  updateVideoUI();
}
vInputs.forEach((el, i) => {
  el.addEventListener('input', applyVideoInputs);
  el.addEventListener('focus', () => el.select());
  el.addEventListener('blur', () => setTimeout(() => {
    if (!typingVideoRange()) {
      vRangeError = ''; // буруу утгыг сүүлийн зөв утгаар нь буцаана
      updateVideoUI();
    }
  }, 0));
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const next = vInputs.slice(i + 1).find((x) => !x.parentElement.hidden);
    if (next) next.focus();
    else el.blur();
  });
});

$('#vPreview').addEventListener('click', () => {
  if (!vid.duration) return;
  player.currentTime = vMode() === 'keep' ? vid.start : Math.max(0, vid.start - 2);
  player.play();
  vid.previewing = true;
});

function tick() {
  if (vid.duration && !$('#tab-video').hidden) {
    const t = player.currentTime;
    $('#vPlayhead').style.left = tlPct(t);
    if (vid.previewing && !player.paused) {
      if (vMode() === 'keep') {
        if (t >= vid.end) player.pause();
      } else if (t >= vid.start && t < vid.end) {
        player.currentTime = vid.end;
      }
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

function addResult(blob, name, kind, extraBtn, target = '#vResults') {
  const url = URL.createObjectURL(blob);
  const card = document.createElement('div');
  card.className = 'card result';
  const media = document.createElement(kind === 'video' ? 'video' : 'audio');
  media.controls = true;
  media.src = url;
  if (kind === 'video') media.playsInline = true;
  const meta = document.createElement('div');
  meta.className = 'meta';
  const info = document.createElement('div');
  info.innerHTML = '<div class="ok">✓ Бэлэн боллоо</div><div><b></b> <span class="muted"></span></div>';
  info.querySelector('b').textContent = name;
  info.querySelector('.muted').textContent = fmtSize(blob.size);
  const actions = document.createElement('div');
  actions.className = 'actions';
  if (extraBtn) actions.appendChild(extraBtn);
  const dl = document.createElement('a');
  dl.className = 'btn dl';
  dl.href = url;
  dl.download = name;
  dl.innerHTML = ICON('download') + ' Татаж авах';
  actions.appendChild(dl);
  meta.append(info, actions);
  card.append(media, meta);
  $(target).prepend(card);
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'];

$('#vExport').addEventListener('click', async () => {
  if (!vid.file) return;
  const { start, end, duration } = vid;
  const mode = vMode();
  const T = (n) => n.toFixed(3);
  const fast = vQuality() === 'copy';
  if (fast && vid.copyImpossible) return toast('Энэ хэсгийг анхны чанараар хасах боломжгүй. «Яг секундээр»-ийг сонгоно уу.', true);
  // анхны чанараар: кодекийг хэвээр хуулна (анхны формат), яг секундээр: H.264 MP4 болгож дахин кодлоно
  const ext = fast ? copyExt(vid.file) : 'mp4';
  const ENC = fast ? ['-c', 'copy', '-avoid_negative_ts', 'make_zero'] : X264;
  let steps;

  if (mode === 'keep') {
    if (end - start < 0.1) return toast('Сонгосон хэсэг хэт богино байна.', true);
    steps = [{ args: ['-ss', T(start), '-i', 'IN', '-t', T(end - start), ...ENC, 'out.' + ext], output: 'out.' + ext }];
  } else {
    const hasA = start > 0.05;
    const hasB = end < duration - 0.05;
    if (!hasA && !hasB) return toast('Юу ч үлдэхгүй байна. Эхлэл эсвэл төгсгөлөө зөөнө үү.', true);
    steps = [];
    if (hasA) steps.push({ args: ['-i', 'IN', '-t', T(start), ...ENC, 'a.' + ext], output: 'a.' + ext });
    if (hasB) steps.push({ args: ['-ss', T(end), '-i', 'IN', ...ENC, 'b.' + ext], output: 'b.' + ext });
    if (hasA && hasB) {
      steps.push({
        args: ['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'out.' + ext],
        output: 'out.' + ext,
        list: `file 'a.${ext}'\nfile 'b.${ext}'\n`,
      });
    } else {
      steps[0].args[steps[0].args.length - 1] = 'out.' + ext;
      steps[0].output = 'out.' + ext;
    }
  }

  // яг секундээр: эхлээд төхөөрөмжийн кодлогчоор (хэд дахин хурдан), болохгүй бол ffmpeg
  const ranges = mode === 'keep'
    ? [[start, end]]
    : [start > 0.05 && [0, start], end < duration - 0.05 && [end, duration]].filter(Boolean);
  const blob = await withBusy(fast ? LOADING_ENGINE : 'Видео үүсгэж байна…', async () => {
    if (!fast) {
      const r = await tryWC(() => wcCut(vid.file, ranges));
      if (r !== FALLBACK) return r;
      $('#busyLabel').textContent = LOADING_ENGINE;
      setBar(null);
    }
    const data = await runSteps(vid.file, steps, 'Видео үүсгэж байна…');
    return data && new Blob([data.buffer], { type: videoMime(ext) });
  });
  const suffix = mode === 'keep' ? '_тайрсан' : '_таслсан';
  if (blob) addResult(blob, baseName(vid.file.name) + suffix + '.' + ext, 'video');
});

const AUD = {
  mp3: { args: ['-c:a', 'libmp3lame', '-b:a', '192k'], mime: 'audio/mpeg' },
  wav: { args: ['-c:a', 'pcm_s16le'], mime: 'audio/wav' },
  m4a: { args: ['-c:a', 'aac', '-b:a', '192k'], mime: 'audio/mp4' },
};

const COPY_AUDIO = {
  aac: ['m4a', 'audio/mp4'], alac: ['m4a', 'audio/mp4'], mp3: ['mp3', 'audio/mpeg'], opus: ['ogg', 'audio/ogg'],
  vorbis: ['ogg', 'audio/ogg'], flac: ['flac', 'audio/flac'], ac3: ['ac3', 'audio/ac3'], eac3: ['eac3', 'audio/eac3'],
};
$('#vExtract').addEventListener('click', async () => {
  if (!vid.file) return;
  const sel = $('#vAudFmt').value;
  let f = sel;
  let mime;
  const data = await withBusy(LOADING_ENGINE, async () => {
    let args;
    if (sel === 'copy') {
      const info = vid.info || (vid.info = await probeMedia(vid.file));
      if (!info.acodec) throw new Error('Энэ видеонд дуу алга байна.');
      const c = info.acodec.startsWith('pcm_') ? ['wav', 'audio/wav'] : COPY_AUDIO[info.acodec] || ['mka', 'audio/x-matroska'];
      [f, mime] = c;
      args = ['-c:a', 'copy'];
    } else {
      args = AUD[sel].args;
      mime = AUD[sel].mime;
    }
    const out = 'out.' + f;
    return runSteps(vid.file, [{ args: ['-i', 'IN', '-vn', '-map', '0:a:0', ...args, out], output: out }], 'Дууг салгаж байна…');
  });
  if (!data) return;
  const blob = new Blob([data.buffer], { type: mime });
  const name = baseName(vid.file.name) + '_дуу.' + f;
  const edit = document.createElement('button');
  edit.className = 'btn';
  edit.textContent = 'Дуу засагчид нээх';
  edit.addEventListener('click', async () => {
    showTab('audio');
    await loadAudioBlob(blob, name);
  });
  addResult(blob, name, 'audio', edit);
});

$('#vMute').addEventListener('click', async () => {
  if (!vid.file) return;
  const ext = copyExt(vid.file);
  const out = 'out.' + ext;
  const data = await withBusy(LOADING_ENGINE, () =>
    runSteps(vid.file, [{ args: ['-i', 'IN', '-c:v', 'copy', '-an', out], output: out }], 'Дууг хасаж байна…')
  );
  if (data) addResult(new Blob([data.buffer], { type: videoMime(ext) }), baseName(vid.file.name) + '_дуугүй.' + ext, 'video');
});

/* ---- Видеоны дууг солих / холих ---- */
const mus = { file: null, dur: 0 };
const mMode = () => document.querySelector('input[name=mMode]:checked').value;
const pct = (el) => +el.value / 100;
function showMusicVolumes() {
  $('#mMusicV').textContent = $('#mMusic').value + '%';
  $('#mOrigV').textContent = $('#mOrig').value + '%';
}
$('#mAudio').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  mus.file = f;
  mus.dur = 0;
  $('#mAudioInfo').hidden = false;
  $('#mAudioName').textContent = f.name;
  $('#mAudioDur').textContent = '';
  $('#mAudioText').textContent = 'Өөр дуу сонгох';
  updateMusicUI();
  const d = await mediaDuration(f, $('#mAudioPlayer'));
  if (mus.file !== f) return;
  mus.dur = d;
  $('#mAudioDur').textContent = d ? '· ' + mmssText(d) : '';
  updateMusicUI();
});
document.querySelectorAll('input[name=mMode]').forEach((r) =>
  r.addEventListener('change', () => {
    const mix = mMode() === 'mix';
    $('#mOrigWrap').hidden = !mix;
    // арын хөгжим ихэвчлэн сулхан байдаг
    if (mix && $('#mMusic').value === '100') $('#mMusic').value = '30';
    if (!mix && $('#mMusic').value === '30') $('#mMusic').value = '100';
    showMusicVolumes();
    updateMusicUI();
  })
);
for (const id of ['#mMusic', '#mOrig']) $(id).addEventListener('input', showMusicVolumes);
$('#mLoop').addEventListener('change', () => updateMusicUI());
showMusicVolumes();

function updateMusicUI() {
  const s = $('#mSummary');
  if (!mus.file) return (s.textContent = 'Эхлээд шинэ дуугаа сонгоно уу.');
  if (!mus.dur) return (s.textContent = 'Дууны уртыг уншиж байна…');
  if (!vid.duration) return (s.textContent = '');
  const D = vid.duration;
  const mix = mMode() === 'mix';
  let t = mix ? 'анхны дуу + шинэ дуу' : 'шинэ дуу';
  if (mus.dur < D - 0.5) {
    t += $('#mLoop').checked
      ? ` · дуу ${mmssText(mus.dur)} урттай тул ${Math.ceil(D / mus.dur)} удаа давтагдана`
      : ` · дуу ${mmssText(mus.dur)}-д дуусаад үлдсэн хэсэг ${mix ? 'зөвхөн анхны дуутай' : 'дуугүй'} болно`;
  } else if (mus.dur > D + 0.5) {
    t += ` · дууны эхний ${mmssText(D)} хэсгийг ашиглана`;
  }
  s.textContent = `Үр дүн: ${mmssText(D)} видео — ${t}.`;
}

$('#mExport').addEventListener('click', async () => {
  if (!vid.file) return;
  if (!mus.file) return toast('Эхлээд шинэ дуугаа сонгоно уу.', true);
  if (!mus.dur) return toast('Дууны уртыг уншиж чадсангүй. Өөр файл сонгоно уу.', true);
  const D = vid.duration;
  const mv = pct($('#mMusic'));
  const ov = pct($('#mOrig'));
  const loop = $('#mLoop').checked && mus.dur < D - 0.05;
  const fade = $('#mFade').checked && D > 3;
  const ext = copyExt(vid.file); // дүрсийг дахин кодлохгүй тул анхны формат хэвээр
  const acodec = ext === 'webm' ? ['-c:a', 'libopus', '-b:a', '160k'] : ['-c:a', 'aac', '-b:a', '192k'];
  let mode = mMode();
  const data = await withBusy(LOADING_ENGINE, async () => {
    const info = vid.info || (vid.info = await probeMedia(vid.file));
    if (mode === 'mix' && !info.acodec) {
      mode = 'replace';
      toast('Видеонд анхны дуу байхгүй тул шинэ дуугаар солилоо');
    }
    const fadeF = fade ? `,afade=t=out:st=${(D - 2).toFixed(3)}:d=2` : '';
    const fc = mode === 'mix'
      ? `[0:a:0]volume=${ov}[a0];[1:a:0]volume=${mv}[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=0:normalize=0${fadeF}[a]`
      : `[1:a:0]volume=${mv}${fadeF}[a]`;
    const music = new File([mus.file], 'newaudio.' + safeExt(mus.file.name, 'm4a'), { type: mus.file.type });
    const ff = await getFFmpeg();
    const out = 'out.' + ext;
    const res = await withInputs(ff, [vid.file, music], ([vp, mp]) =>
      runStepsOn(ff, vp, [{
        args: ['-i', 'IN', ...(loop ? ['-stream_loop', '-1'] : []), '-i', mp, '-filter_complex', fc,
          '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', ...acodec, '-t', D.toFixed(3), out],
        output: out,
      }], 'Дуу тавьж байна…')
    );
    if (res && res.length > 50 * 1048576) resetFFmpeg();
    return res;
  });
  if (data) addResult(new Blob([data.buffer], { type: videoMime(ext) }), baseName(vid.file.name) + '_шинэ_дуу.' + ext, 'video');
});

/* ------------------------------------------------------------------ */
/* ДУУ                                                                 */
/* ------------------------------------------------------------------ */
const actx = new (window.AudioContext || window.webkitAudioContext)();
let abuf = null;
let aname = 'бичлэг';
const undoStack = [];
let sel = null; // {a,b} секундээр
let cursor = 0;
let peaks = null;
let rec = null;

function cloneBuffer(buf) {
  const nb = actx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) nb.copyToChannel(buf.getChannelData(c), c);
  return nb;
}
function updateAudioView() {
  const recording = !!rec;
  $('#recPanel').hidden = !recording;
  $('#aEmpty').hidden = recording || !!abuf;
  $('#aEditor').hidden = recording || !abuf;
}
function setBuffer(nb) {
  if (abuf) {
    undoStack.push(abuf);
    if (undoStack.length > 20) undoStack.shift();
  }
  stopPlayback();
  abuf = nb;
  peaks = null;
  sel = null;
  rangeDraft = false;
  rangeError = '';
  cursor = 0;
  updateAudioView();
  updateAudioUI();
}
function updateAudioUI() {
  $('#aName').textContent = aname + (abuf ? ` · ${abuf.numberOfChannels === 1 ? 'моно' : 'стерео'}` : '');
  $('#aLenT').textContent = abuf ? fmt(abuf.duration) : '0:00.00';
  $('#aSelT').textContent = sel ? fmt(sel.b - sel.a) : '—';
  $('#aCurT').textContent = fmt(cursor);
  $('#aUndo').disabled = undoStack.length === 0;
  for (const id of ['aTrim', 'aCut', 'aSilence']) $('#' + id).disabled = !sel;
  syncRangeInputs();
  if (!curSrc) setPlayUI(false); // «Тоглуулах» / «Сонгосныг тоглуулах» бичвэр
  drawWave();
}

/* ---- «хэдэн мин, сек-ээс хэдэн мин, сек хүртэл» талбар ---- */
const RIN = {
  from: { m: $('#aFromM'), s: $('#aFromS') },
  to: { m: $('#aToM'), s: $('#aToS') },
};
const rangeInputs = [RIN.from.m, RIN.from.s, RIN.to.m, RIN.to.s];
let rangeError = '';
let rangeDraft = false; // зөвхөн нэг тал нь бөглөгдсөн (эсвэл алдаатай) үед талбарыг арилгахгүй
const round2 = (t) => Math.round(t * 100) / 100;

function splitMS(t) {
  t = round2(Math.max(0, t));
  let m = Math.floor(t / 60);
  let s = round2(t - m * 60);
  if (s >= 60) { m += 1; s = 0; }
  return [m, s];
}
// 918.5 → "15 мин 18.5 сек", 45 → "45 сек", 5832 → "1 цаг 37 мин 12 сек"
function mmssText(t) {
  const [m, s] = splitMS(t);
  if (m >= 60) return `${Math.floor(m / 60)} цаг ${m % 60} мин ${s} сек`;
  return m > 0 ? `${m} мин ${s} сек` : `${s} сек`;
}
const hoursShown = (f) => f.h && !f.h.parentElement.hidden;
function num(str) {
  const s = String(str).trim().replace(/,/g, '.');
  if (!s) return 0; // хоосон нүд = 0
  return /^\d+(\.\d*)?$|^\.\d+$/.test(s) ? parseFloat(s) : NaN;
}
// талбар → секунд. Хоёр нүд хоёулаа хоосон бол null.
function readField(f) {
  const hs = hoursShown(f);
  const boxes = hs ? [f.h, f.m, f.s] : [f.m, f.s];
  if (boxes.every((b) => !b.value.trim())) {
    boxes.forEach((b) => b.classList.remove('bad'));
    return null;
  }
  const h = hs ? num(f.h.value) : 0;
  const m = num(f.m.value);
  const s = num(f.s.value);
  if (hs) f.h.classList.toggle('bad', isNaN(h));
  f.m.classList.toggle('bad', isNaN(m));
  f.s.classList.toggle('bad', isNaN(s));
  return isNaN(h) || isNaN(m) || isNaN(s) ? NaN : h * 3600 + m * 60 + s;
}
function writeField(f, t) {
  const hs = hoursShown(f);
  for (const b of [f.h, f.m, f.s]) if (b) b.classList.remove('bad');
  if (t == null) {
    for (const b of [f.h, f.m, f.s]) if (b) b.value = '';
    return;
  }
  let [m, s] = splitMS(t);
  if (hs) {
    f.h.value = String(Math.floor(m / 60));
    m %= 60;
  }
  f.m.value = String(m);
  f.s.value = String(s);
}
const typingRange = () => rangeInputs.includes(document.activeElement);

function syncRangeInputs() {
  if (!typingRange()) {
    if (sel) {
      // 0 мин 90 сек → 1 мин 30 сек гэх мэтээр цэгцэлж харуулна
      writeField(RIN.from, sel.a);
      writeField(RIN.to, sel.b);
      rangeDraft = false;
      rangeError = '';
    } else if (!rangeDraft) {
      writeField(RIN.from, null);
      writeField(RIN.to, null);
    }
  }
  const hint = $('#aSelHint');
  hint.classList.toggle('err', !!rangeError);
  if (rangeError) {
    hint.textContent = rangeError;
  } else if (sel) {
    hint.textContent = `Сонгосон: ${mmssText(sel.a)} → ${mmssText(sel.b)} (нийт ${mmssText(sel.b - sel.a)}). «Устгах» дарвал энэ хэсэг хасагдана.`;
  } else if (rangeDraft) {
    const a = readField(RIN.from);
    hint.textContent = a != null
      ? `Эхлэх: ${mmssText(a)}. Одоо «Дуусах»-аа оруулна уу.`
      : `Дуусах: ${mmssText(readField(RIN.to))}. Одоо «Эхлэх»-ээ оруулна уу.`;
  } else {
    hint.textContent = abuf ? `Нийт урт ${mmssText(abuf.duration)}. Хэсэг сонгоно уу.` : 'Эхлээд хэсэг сонгоно уу.';
  }
}

function applyRangeInputs() {
  if (!abuf) return;
  const dur = abuf.duration;
  const a = readField(RIN.from);
  const b = readField(RIN.to);
  rangeError = '';
  rangeDraft = false;
  sel = null;
  if ((a !== null && isNaN(a)) || (b !== null && isNaN(b))) {
    rangeError = 'Зөвхөн тоо бичнэ үү. Жишээ нь 15 мин 18 сек.';
  } else if (a === null && b === null) {
    // хоёулаа хоосон
  } else if (a === null || b === null) {
    rangeDraft = true;
  } else if (a >= dur) {
    RIN.from.m.classList.add('bad');
    RIN.from.s.classList.add('bad');
    rangeError = `Эхлэх цаг дууны уртаас хэтэрсэн байна. Нийт урт ${mmssText(dur)}.`;
  } else if (b <= a) {
    RIN.to.m.classList.add('bad');
    RIN.to.s.classList.add('bad');
    rangeError = '«Дуусах» нь «Эхлэх»-ээс хойно байх ёстой.';
  } else {
    sel = { a, b: Math.min(dur, b) }; // уртаас хэтэрвэл төгсгөл хүртэл
  }
  if (rangeError) rangeDraft = true;
  updateAudioUI();
}

// «Одоогийн цэг»: тоглуулж байгаа бол тоглож буй цэг, үгүй бол долгион дээр товшсон цэг
const nowPoint = () => (playPos != null ? playPos : cursor);
$('#aFromHere').addEventListener('click', () => {
  if (!abuf) return;
  writeField(RIN.from, nowPoint());
  applyRangeInputs();
});
$('#aToHere').addEventListener('click', () => {
  if (!abuf) return;
  writeField(RIN.to, nowPoint());
  applyRangeInputs();
});

rangeInputs.forEach((el, i) => {
  el.addEventListener('input', applyRangeInputs);
  el.addEventListener('focus', () => el.select());
  // бичиж дуусаад гарахад утгыг цэгцэлнэ
  el.addEventListener('blur', () => setTimeout(() => {
    if (!typingRange()) updateAudioUI();
  }, 0));
  // Enter: дараагийн нүд рүү (мин → сек → дуусах мин → дуусах сек)
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (rangeInputs[i + 1]) rangeInputs[i + 1].focus();
    else el.blur();
  });
});

let aSrc = null; // засварын өмнөх эх файл («анхны форматаар» хадгалахад)
let aSrcInfo = null;
async function loadAudioBlob(blob, name) {
  return withBusy('Дууг уншиж байна…', async () => {
    let buf;
    try {
      buf = await actx.decodeAudioData(await blob.arrayBuffer());
    } catch {
      // ffmpeg-ээр хөрвүүлж үзнэ (видео файл, ер бусын кодек)
      $('#busyLabel').textContent = LOADING_ENGINE;
      const file = new File([blob], name || 'input.bin', { type: blob.type });
      const data = await runSteps(file, [{ args: ['-i', 'IN', '-vn', '-ac', '2', '-c:a', 'pcm_s16le', 'out.wav'], output: 'out.wav' }], 'Дууг хөрвүүлж байна…');
      buf = await actx.decodeAudioData(data.buffer.slice(0));
    }
    aname = name || 'бичлэг';
    aSrc = { blob, name: aname };
    aSrcInfo = null;
    undoStack.length = 0; // шинэ файл: «өөрчлөлтгүй» эсэхийг зөв мэдэхийн тулд
    abuf = null;
    setBuffer(buf);
    showTab('audio');
    return true;
  });
}

for (const id of ['#aFile', '#aFile2']) {
  $(id).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) await loadAudioBlob(f, f.name);
  });
}

/* ---- долгион ---- */
const wave = $('#wave');
function computePeaks(w) {
  const n = abuf.length;
  const step = n / w;
  const mins = new Float32Array(w);
  const maxs = new Float32Array(w);
  const chans = [];
  for (let c = 0; c < abuf.numberOfChannels; c++) chans.push(abuf.getChannelData(c));
  for (let x = 0; x < w; x++) {
    const i0 = Math.floor(x * step);
    const i1 = Math.max(i0 + 1, Math.min(n, Math.floor((x + 1) * step)));
    const stride = Math.max(1, Math.floor((i1 - i0) / 48));
    let mn = 0, mx = 0;
    for (const d of chans) {
      for (let i = i0; i < i1; i += stride) {
        const v = d[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
    }
    mins[x] = mn;
    maxs[x] = mx;
  }
  return { w, buf: abuf, mins, maxs };
}
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
let playPos = null;

function drawWave() {
  if ($('#tab-audio').hidden || $('#aEditor').hidden) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, wave.clientWidth);
  const h = wave.clientHeight;
  if (wave.width !== Math.round(w * dpr) || wave.height !== Math.round(h * dpr)) {
    wave.width = Math.round(w * dpr);
    wave.height = Math.round(h * dpr);
  }
  const g = wave.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!abuf) return;
  if (!peaks || peaks.buf !== abuf || peaks.w !== w) peaks = computePeaks(w);
  const mid = h / 2;
  g.fillStyle = cssVar('--wave');
  for (let x = 0; x < w; x++) {
    const y1 = mid - peaks.maxs[x] * mid * 0.95;
    const y2 = mid - peaks.mins[x] * mid * 0.95;
    g.fillRect(x, y1, 1, Math.max(1.5, y2 - y1));
  }
  const px = (t) => (t / abuf.duration) * w;
  if (sel) {
    g.fillStyle = cssVar('--sel');
    g.fillRect(px(sel.a), 0, px(sel.b) - px(sel.a), h);
    g.fillStyle = cssVar('--accent');
    for (const t of [sel.a, sel.b]) {
      g.fillRect(px(t) - 1.5, 0, 3, h);
      g.beginPath();
      g.arc(px(t), h / 2, 9, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.fillStyle = cssVar('--text');
  g.fillRect(px(playPos != null ? playPos : cursor) - 1, 0, 2, h);
}
window.addEventListener('resize', drawWave);

// сонголт: шинээр чирэх эсвэл хоёр захыг нь чирж өөрчлөх
let wDrag = null;
function waveTime(ev) {
  const r = wave.getBoundingClientRect();
  return clamp((ev.clientX - r.left) / r.width, 0, 1) * (abuf ? abuf.duration : 0);
}
wave.addEventListener('pointerdown', (ev) => {
  if (!abuf) return;
  ev.preventDefault();
  wave.setPointerCapture(ev.pointerId);
  const r = wave.getBoundingClientRect();
  const t = waveTime(ev);
  const near = (tt) => Math.abs(((tt - t) / abuf.duration) * r.width) < 20;
  if (sel && near(sel.a) && (!near(sel.b) || Math.abs(sel.a - t) <= Math.abs(sel.b - t))) {
    wDrag = { x0: ev.clientX, fixed: sel.b, edge: true, moved: false };
  } else if (sel && near(sel.b)) {
    wDrag = { x0: ev.clientX, fixed: sel.a, edge: true, moved: false };
  } else {
    wDrag = { x0: ev.clientX, fixed: t, edge: false, moved: false };
  }
});
wave.addEventListener('pointermove', (ev) => {
  if (!wDrag) return;
  if (!wDrag.moved && !wDrag.edge && Math.abs(ev.clientX - wDrag.x0) < 5) return;
  wDrag.moved = true;
  const t = waveTime(ev);
  sel = { a: Math.min(wDrag.fixed, t), b: Math.max(wDrag.fixed, t) };
  updateAudioUI();
});
function endWaveDrag(ev) {
  if (!wDrag) return;
  if (!wDrag.moved && !wDrag.edge) {
    cursor = waveTime(ev);
    sel = null;
  }
  if (sel && sel.b - sel.a < 0.02) sel = null;
  wDrag = null;
  updateAudioUI();
}
wave.addEventListener('pointerup', endWaveDrag);
wave.addEventListener('pointercancel', () => { wDrag = null; });

/* ---- тоглуулах ---- */
let curSrc = null;
let playInfo = null;
let raf = 0;
function setPlayUI(playing) {
  $('#aPlay').innerHTML = (playing ? ICON('stop') : ICON('play')) + `<span>${playing ? 'Зогсоох' : sel ? 'Сонгосныг тоглуулах' : 'Тоглуулах'}</span>`;
}
function stopPlayback() {
  if (curSrc) {
    const s = curSrc;
    curSrc = null;
    try { s.stop(); } catch {}
  }
  cancelAnimationFrame(raf);
  playPos = null;
  setPlayUI(false);
  drawWave();
}
function startPlayback() {
  if (!abuf) return;
  stopPlayback();
  actx.resume();
  let from = cursor;
  let to = abuf.duration;
  if (sel) { from = sel.a; to = sel.b; }
  if (from >= to - 0.01) from = 0;
  const src = actx.createBufferSource();
  src.buffer = abuf;
  src.connect(actx.destination);
  src.start(0, from, to - from);
  curSrc = src;
  playInfo = { t0: actx.currentTime, from, to };
  src.onended = () => {
    if (curSrc === src) {
      curSrc = null;
      stopPlayback();
    }
  };
  setPlayUI(true);
  const loop = () => {
    if (!curSrc) return;
    playPos = Math.min(playInfo.to, playInfo.from + (actx.currentTime - playInfo.t0));
    drawWave();
    raf = requestAnimationFrame(loop);
  };
  loop();
}
$('#aPlay').addEventListener('click', () => (curSrc ? stopPlayback() : startPlayback()));
$('#aSelAll').addEventListener('click', () => {
  if (!abuf) return;
  sel = { a: 0, b: abuf.duration };
  updateAudioUI();
  setPlayUI(!!curSrc);
});
$('#aClearSel').addEventListener('click', () => {
  sel = null;
  rangeDraft = false;
  rangeError = '';
  updateAudioUI();
  setPlayUI(!!curSrc);
});
$('#aUndo').addEventListener('click', () => {
  if (!undoStack.length) return;
  const prev = undoStack.pop();
  stopPlayback();
  abuf = prev;
  peaks = null;
  sel = null;
  cursor = 0;
  updateAudioUI();
});
document.addEventListener('keydown', (e) => {
  if ($('#tab-audio').hidden || !abuf || $('#aEditor').hidden) return;
  if (e.target.matches('input, select, textarea')) return;
  if (e.code === 'Space') {
    e.preventDefault();
    curSrc ? stopPlayback() : startPlayback();
  } else if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
    e.preventDefault();
    $('#aUndo').click();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
    e.preventDefault();
    $('#aCut').click();
  }
});

/* ---- засварууд ---- */
function regionSamples(requireSel) {
  const sr = abuf.sampleRate;
  if (sel) {
    const a = clamp(Math.floor(sel.a * sr), 0, abuf.length);
    const b = clamp(Math.ceil(sel.b * sr), 0, abuf.length);
    return b > a ? [a, b] : null;
  }
  return requireSel ? null : [0, abuf.length];
}
const needSel = () => toast('Эхлээд долгион дээр чирж хэсэг сонгоно уу.', true);
function sliceBuffer(parts) {
  const total = parts.reduce((n, [a, b]) => n + (b - a), 0);
  if (total < 1) return null;
  const nb = actx.createBuffer(abuf.numberOfChannels, total, abuf.sampleRate);
  for (let c = 0; c < abuf.numberOfChannels; c++) {
    const src = abuf.getChannelData(c);
    const dst = nb.getChannelData(c);
    let o = 0;
    for (const [a, b] of parts) {
      dst.set(src.subarray(a, b), o);
      o += b - a;
    }
  }
  return nb;
}
function modify(requireSel, fn, doneMsg) {
  if (!abuf) return;
  const r = regionSamples(requireSel);
  if (!r) return needSel();
  const nb = cloneBuffer(abuf);
  for (let c = 0; c < nb.numberOfChannels; c++) fn(nb.getChannelData(c), r[0], r[1]);
  const keepSel = sel ? { ...sel } : null;
  const keepCursor = cursor;
  setBuffer(nb);
  sel = keepSel;
  cursor = keepCursor;
  updateAudioUI();
  if (doneMsg) toast(doneMsg);
}

$('#aTrim').addEventListener('click', () => {
  const r = abuf && regionSamples(true);
  if (!r) return needSel();
  const nb = sliceBuffer([r]);
  if (nb) { setBuffer(nb); toast('Сонгосон хэсгийг үлдээлээ'); }
});
$('#aCut').addEventListener('click', () => {
  const r = abuf && regionSamples(true);
  if (!r) return needSel();
  const nb = sliceBuffer([[0, r[0]], [r[1], abuf.length]]);
  if (!nb) return toast('Юу ч үлдэхгүй байна.', true);
  const at = r[0] / abuf.sampleRate;
  setBuffer(nb);
  cursor = Math.min(at, nb.duration);
  updateAudioUI();
  toast('Сонгосон хэсгийг устгалаа');
});
$('#aSilence').addEventListener('click', () => modify(true, (d, a, b) => d.fill(0, a, b), 'Сонгосон хэсэг дуугүй боллоо'));

const gainSlider = $('#aGain');
function showGain() {
  const v = +gainSlider.value;
  $('#aGainV').textContent = (v > 0 ? '+' : '') + v + ' дБ';
}
gainSlider.addEventListener('input', showGain);
showGain();
$('#aVolume').addEventListener('click', () => {
  const g = Math.pow(10, +gainSlider.value / 20);
  modify(false, (d, a, b) => {
    for (let i = a; i < b; i++) d[i] = clamp(d[i] * g, -1, 1);
  }, 'Дууны хэмжээг өөрчиллөө');
});
$('#aNormalize').addEventListener('click', () => {
  if (!abuf) return;
  const r = regionSamples(false);
  let peak = 0;
  for (let c = 0; c < abuf.numberOfChannels; c++) {
    const d = abuf.getChannelData(c);
    for (let i = r[0]; i < r[1]; i++) peak = Math.max(peak, Math.abs(d[i]));
  }
  if (peak < 1e-5) return toast('Энэ хэсэг чимээгүй байна.', true);
  const g = Math.pow(10, -1 / 20) / peak;
  modify(false, (d, a, b) => {
    for (let i = a; i < b; i++) d[i] = clamp(d[i] * g, -1, 1);
  }, 'Дууг тэгшлэлээ');
});
function fadeLenSamples(a, b) {
  const s = parseFloat($('#aFadeLen').value) || 1;
  return Math.max(1, Math.min(b - a, Math.round(s * abuf.sampleRate)));
}
$('#aFadeIn').addEventListener('click', () => {
  if (!abuf) return;
  modify(false, (d, a, b) => {
    const n = fadeLenSamples(a, b);
    for (let i = 0; i < n; i++) d[a + i] *= i / n;
  }, 'Аажим эхлэх болголоо');
});
$('#aFadeOut').addEventListener('click', () => {
  if (!abuf) return;
  modify(false, (d, a, b) => {
    const n = fadeLenSamples(a, b);
    for (let i = 0; i < n; i++) d[b - 1 - i] *= i / n;
  }, 'Аажим дуусах болголоо');
});
$('#aAutoTrim').addEventListener('click', () => {
  if (!abuf) return;
  const thr = Math.pow(10, -45 / 20);
  const n = abuf.length;
  let first = n, last = -1;
  for (let c = 0; c < abuf.numberOfChannels; c++) {
    const d = abuf.getChannelData(c);
    for (let i = 0; i < n; i++) if (Math.abs(d[i]) > thr) { first = Math.min(first, i); break; }
    for (let i = n - 1; i >= 0; i--) if (Math.abs(d[i]) > thr) { last = Math.max(last, i); break; }
  }
  if (last < 0) return toast('Бүх дуу чимээгүй байна.', true);
  const pad = Math.round(0.1 * abuf.sampleRate);
  const a = Math.max(0, first - pad);
  const b = Math.min(n, last + pad);
  if (a === 0 && b === n) return toast('Эхлэл, төгсгөлд хасах чимээгүй хэсэг алга.');
  setBuffer(sliceBuffer([[a, b]]));
  toast('Чимээгүй хэсгийг хаслаа');
});

/* ---- хураалт ---- */
function micError(err) {
  if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
    return 'Микрофоны зөвшөөрөл өгөөгүй байна. Хөтчийн хаягийн мөрний тохиргооноос микрофоныг зөвшөөрөөд дахин оролдоно уу.';
  }
  if (err && err.name === 'NotFoundError') return 'Микрофон олдсонгүй.';
  return 'Микрофоныг ашиглаж чадсангүй: ' + ((err && err.message) || err);
}
async function startRecording() {
  if (rec) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    return toast('Энэ хөтөч дээр хураах боломжгүй байна. Chrome, Safari эсвэл Firefox ашиглана уу.', true);
  }
  let stream;
  try {
    await actx.resume();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { noiseSuppression: $('#recNS').checked, echoCancellation: $('#recEC').checked, autoGainControl: false },
    });
  } catch (err) {
    return toast(micError(err), true);
  }
  stopPlayback();
  const mr = new MediaRecorder(stream);
  const chunks = [];
  const src = actx.createMediaStreamSource(stream);
  const an = actx.createAnalyser();
  an.fftSize = 512;
  src.connect(an);
  const data = new Uint8Array(an.fftSize);
  const t0 = performance.now();
  let frame = 0;
  const meter = () => {
    an.getByteTimeDomainData(data);
    let pk = 0;
    for (const v of data) pk = Math.max(pk, Math.abs(v - 128));
    $('#recLevel').style.width = Math.min(100, (pk / 128) * 140) + '%';
    const s = Math.floor((performance.now() - t0) / 1000);
    $('#recTime').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    frame = requestAnimationFrame(meter);
  };
  rec = { mr, cancelled: false };
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  mr.onstop = async () => {
    cancelAnimationFrame(frame);
    stream.getTracks().forEach((t) => t.stop());
    src.disconnect();
    const cancel = rec && rec.cancelled;
    rec = null;
    updateAudioView();
    if (!cancel && chunks.length) {
      const now = new Date();
      const hhmm = String(now.getHours()).padStart(2, '0') + '-' + String(now.getMinutes()).padStart(2, '0');
      await loadAudioBlob(new Blob(chunks, { type: mr.mimeType }), 'Бичлэг ' + hhmm);
    }
  };
  mr.start();
  showTab('audio');
  updateAudioView();
  meter();
}
$('#recBtn').addEventListener('click', startRecording);
$('#recBtn2').addEventListener('click', startRecording);
$('#recStop').addEventListener('click', () => rec && rec.mr.state !== 'inactive' && rec.mr.stop());
$('#recCancel').addEventListener('click', () => {
  if (!rec) return;
  rec.cancelled = true;
  if (rec.mr.state !== 'inactive') rec.mr.stop();
});

/* ---- хадгалах ---- */
function encodeWav(buf) {
  const nch = buf.numberOfChannels, len = buf.length, sr = buf.sampleRate;
  const bytes = 44 + len * nch * 2;
  const ab = new ArrayBuffer(bytes);
  const v = new DataView(ab);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, bytes - 8, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * nch * 2, true); v.setUint16(32, nch * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, len * nch * 2, true);
  const chans = [];
  for (let c = 0; c < nch; c++) chans.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < nch; c++) {
      const s = clamp(chans[c][i], -1, 1);
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return ab;
}
// эх файлын кодекоор дахин хадгалах тохиргоо
function origAudioPlan(info, srcName, srcType) {
  const br = (info.abitrate ? Math.max(32, info.abitrate) : 192) + 'k';
  const ar = info.arate ? ['-ar', String(info.arate)] : [];
  const sx = safeExt(srcName, '') || ((/audio\/(\w+)|video\/(\w+)/.exec(srcType || '') || [])[1] || (/video\/(\w+)/.exec(srcType || '') || [])[1] || '');
  const c = info.acodec || '';
  if (c === 'aac') return { ext: 'm4a', mime: 'audio/mp4', label: 'M4A (AAC)', args: ['-c:a', 'aac', '-b:a', br, ...ar] };
  if (c === 'mp3') return { ext: 'mp3', mime: 'audio/mpeg', label: 'MP3', args: ['-c:a', 'libmp3lame', '-b:a', br, ...ar] };
  if (c === 'opus') {
    const ext = ['webm', 'ogg', 'opus'].includes(sx) ? sx : 'ogg';
    return { ext, mime: ext === 'webm' ? 'audio/webm' : 'audio/ogg', label: 'Opus', args: ['-c:a', 'libopus', '-b:a', br] };
  }
  if (c === 'vorbis') {
    const ext = sx === 'webm' ? 'webm' : 'ogg';
    return { ext, mime: 'audio/' + ext, label: 'Vorbis', args: ['-c:a', 'libvorbis', '-b:a', br, ...ar] };
  }
  if (c === 'flac') return { ext: 'flac', mime: 'audio/flac', label: 'FLAC', args: ['-c:a', 'flac', ...ar] };
  if (c === 'alac') return { ext: 'm4a', mime: 'audio/mp4', label: 'M4A (ALAC)', args: ['-c:a', 'alac', ...ar] };
  if (c.startsWith('pcm_')) {
    const codec = ['pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_u8'].includes(c) ? c : 'pcm_s16le';
    return { ext: 'wav', mime: 'audio/wav', label: 'WAV', args: ['-c:a', codec, ...ar] };
  }
  return { ext: 'm4a', mime: 'audio/mp4', label: 'M4A (AAC)', args: ['-c:a', 'aac', '-b:a', br, ...ar], fallback: c };
}

$('#aExport').addEventListener('click', async () => {
  if (!abuf) return;
  const f = document.querySelector('input[name=afmt]:checked').value;
  const name = baseName(aname) + '_заслаа';
  if (f === 'orig' && aSrc) {
    const src = aSrc;
    const srcFile = new File([src.blob], src.name, { type: src.blob.type });
    const res = await withBusy('Анхны форматыг шалгаж байна…', async () => {
      const info = aSrcInfo || (aSrcInfo = await probeMedia(srcFile));
      if (!info.acodec) throw new Error('Эх файлаас дуу олдсонгүй.');
      // WebM гэх мэт bitrate-аа заадаггүй файлд хэмжээнээс нь тооцно (зөвхөн дуутай файлд)
      if (!info.abitrate && !info.vcodec && info.duration > 0) {
        info.abitrate = Math.round((srcFile.size * 8) / info.duration / 1000);
      }
      const plan = origAudioPlan(info, src.name, src.blob.type);
      if (undoStack.length === 0) {
        // засвар хийгээгүй: дууны файл бол яг тэр файлыг, видео бол дууны замыг нь дахин кодлохгүй хуулна
        if (!info.vcodec && !plan.fallback) return { same: true };
        const ext = plan.fallback ? 'mka' : plan.ext;
        const data = await runSteps(srcFile, [{ args: ['-i', 'IN', '-vn', '-map', '0:a:0', '-c:a', 'copy', 'out.' + ext], output: 'out.' + ext }], 'Дууг хуулж байна…');
        return { data, plan: { ...plan, ext, mime: plan.fallback ? 'audio/x-matroska' : plan.mime }, copied: true };
      }
      const wav = encodeWav(abuf);
      const data = await runSteps(new File([wav], 'in.wav'), [{ args: ['-i', 'IN', ...plan.args, 'out.' + plan.ext], output: 'out.' + plan.ext }], `${plan.label} болгож байна…`);
      return { data, plan };
    });
    if (!res) return;
    if (res.same) {
      const ext = safeExt(src.name, '');
      download(src.blob, ext ? src.name : src.name + '.' + ((/\/(\w+)/.exec(src.blob.type) || [])[1] || 'webm'));
      return toast('Засвар хийгээгүй тул эх файлыг яг тэр чигээр нь татлаа');
    }
    download(new Blob([res.data.buffer], { type: res.plan.mime }), (res.copied ? baseName(aname) + '_дуу' : name) + '.' + res.plan.ext);
    return toast(res.plan.fallback
      ? `Анхны формат (${res.plan.fallback}) дэмжигдэхгүй тул ${res.plan.label} болгож хадгаллаа`
      : `${res.plan.label} хэлбэрээр татаж авч байна`);
  }
  const wav = encodeWav(abuf);
  if (f === 'wav') {
    download(new Blob([wav], { type: 'audio/wav' }), name + '.wav');
    return toast('Татаж авч байна');
  }
  const data = await withBusy(LOADING_ENGINE, () =>
    runSteps(new File([wav], 'in.wav'), [{ args: ['-i', 'IN', '-c:a', 'libmp3lame', '-b:a', '192k', 'out.mp3'], output: 'out.mp3' }], 'MP3 болгож байна…')
  );
  if (data) {
    download(new Blob([data.buffer], { type: 'audio/mpeg' }), name + '.mp3');
    toast('Татаж авч байна');
  }
});

/* ------------------------------------------------------------------ */
/* ЗУРАГ, ВИДЕО + ДУУ → ВИДЕО (монтаж)                                 */
/* ------------------------------------------------------------------ */
// item: { kind: 'image'|'video', file, fid, url, dur, info, trimStart, trimEnd, imgDur, text,
//         look: {f, b, c, s} | null, rot: 0|90|180|270, kb: null(автомат)|'none'|'in'|'out'|'left'|'right', speed }
const imgs = { list: [], audio: null, audioDur: 0 };
const IMG_RE = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i;
const VID_RE = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i;
const isImage = (f) => (f.type || '').startsWith('image/') || IMG_RE.test(f.name);
const isVideoFile = (f) => (f.type || '').startsWith('video/') || VID_RE.test(f.name);
const ASPECTS = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] };
const iAspect = () => ASPECTS[document.querySelector('input[name=iAspect]:checked').value];
const iFit = () => document.querySelector('input[name=iFit]:checked').value;
const durMode = () => document.querySelector('input[name=iDur]:checked').value;
const IMG_FPS = 25; // TikTok, Instagram 24+ fps шаарддаг
const CLIP_SEC = 2; // зураг бүрийн кодлох клипийн урт (давтаж ашиглана)
const MIN_IMG_SEC = 1;
const TRANS_NAMES = { none: 'Байхгүй', fade: 'Уусах', fadeblack: 'Хар руу', fadewhite: 'Цагаан руу', slideleft: 'Гулсах', wipeleft: 'Арчих', circleopen: 'Тойрог' };
let transType = 'fade';
const transDur = () => +$('#iTransDur').value;
let insertAt = null; // «＋» дарсан байрлал

const itemSpeed = (it) => (it.kind === 'video' && it.speed > 0 ? it.speed : 1);
const itemLen = (it, per) =>
  it.kind === 'video'
    ? Math.max(0, (it.trimEnd == null ? it.dur : it.trimEnd) - it.trimStart) / itemSpeed(it)
    : it.imgDur == null ? per : it.imgDur;
const newFid = () => 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function addItems(files, at = imgs.list.length) {
  const add = [...files].filter((f) => isImage(f) || isVideoFile(f));
  if (!add.length) return toast('Зураг эсвэл видео файл сонгоно уу.', true);
  const items = add.map((f) => ({
    kind: isImage(f) ? 'image' : 'video', file: f, fid: newFid(), url: URL.createObjectURL(f),
    dur: 0, info: null, trimStart: 0, trimEnd: null, imgDur: null, text: null, look: null, rot: 0, kb: null, speed: 1,
  }));
  imgs.list.splice(clamp(at, 0, imgs.list.length), 0, ...items);
  showTab('image');
  renderImages();
  for (const it of items) if (it.kind === 'video') loadItemDuration(it);
}
async function loadItemDuration(it) {
  const d = await mediaDuration(it.file);
  it.dur = d;
  if (!d) toast(`«${it.file.name}» видеоны уртыг уншиж чадсангүй.`, true);
  renderImages();
}
function removeItem(i) {
  const it = imgs.list[i];
  URL.revokeObjectURL(it.url);
  if (it._v) it._v.removeAttribute('src');
  imgs.list.splice(i, 1);
}
for (const id of ['#iFiles', '#iFiles2']) {
  $(id).addEventListener('change', (e) => {
    const fs = [...e.target.files];
    e.target.value = '';
    if (fs.length) addItems(fs);
  });
}
$('#iAddFirst').addEventListener('click', () => {
  insertAt = 0;
  $('#iInsert').click();
});
$('#iInsert').addEventListener('change', (e) => {
  const fs = [...e.target.files];
  e.target.value = '';
  const at = insertAt == null ? imgs.list.length : insertAt;
  insertAt = null;
  if (fs.length) addItems(fs, at);
});

function renderImages() {
  const has = imgs.list.length > 0;
  $('#iEmpty').hidden = has;
  $('#iEditor').hidden = !has;
  const plan = montagePlan();
  const box = $('#iThumbs');
  box.innerHTML = '';
  imgs.list.forEach((it, i) => {
    const d = document.createElement('div');
    d.className = 'thumb';
    d.dataset.i = i;
    const media = it.kind === 'image' ? '<img alt="" />' : '<video muted playsinline preload="metadata"></video>';
    const len = it.kind === 'video' ? (it.dur ? itemLen(it, 0) : 0) : itemLen(it, plan.per);
    const trimmed = it.kind === 'video' && (it.trimStart > 0 || it.trimEnd != null);
    const badge = it.kind === 'video'
      ? `<span class="dur">▶ ${len ? fmt(len).replace(/\.\d+$/, '') : '…'}${trimmed ? ' ✂' : ''}</span>`
      : it.imgDur != null ? `<span class="dur">${mmssText(it.imgDur)}</span>` : '';
    const sp = itemSpeed(it);
    d.innerHTML = `<button type="button" class="tmedia" data-act="edit" aria-label="${i + 1}-р зүйлийг засах">${media}` +
      `<span class="num">${i + 1}</span>${badge}${it.text ? '<span class="tag">T</span>' : ''}` +
      `${sp !== 1 ? `<span class="tag sp">${sp}×</span>` : ''}</button><div class="tools">` +
      '<button type="button" data-act="left" aria-label="Өмнө нь">←</button><button type="button" data-act="right" aria-label="Дараа нь">→</button>' +
      '<button type="button" data-act="add" aria-label="Ард нь нэмэх">＋</button><button type="button" data-act="del" aria-label="Хасах">✕</button></div>';
    const el = d.querySelector(it.kind === 'image' ? 'img' : 'video');
    if (it.kind === 'image') el.src = it.url;
    else el.src = it.url + `#t=${(it.trimStart || 0) + 0.1}`;
    const m = lookMatrix(it.look);
    if (m) el.style.filter = fxUrl(m);
    if (it.rot) el.style.transform = `rotate(${it.rot}deg)`;
    d.querySelector('[data-act=left]').disabled = i === 0;
    d.querySelector('[data-act=right]').disabled = i === imgs.list.length - 1;
    box.appendChild(d);
  });
  updateImageUI();
  pvInvalidate();
}
$('#iThumbs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const i = +b.closest('.thumb').dataset.i;
  const L = imgs.list;
  const act = b.dataset.act;
  if (act === 'edit') return openItemEditor(i);
  if (act === 'add') {
    insertAt = i + 1;
    $('#iInsert').click();
    return;
  }
  if (act === 'left' && i > 0) [L[i - 1], L[i]] = [L[i], L[i - 1]];
  else if (act === 'right' && i < L.length - 1) [L[i + 1], L[i]] = [L[i], L[i + 1]];
  else if (act === 'del') removeItem(i);
  renderImages();
});

/* ---- зураг байрлуулах, текст зурах ---- */
async function loadBitmap(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const im = new Image();
    im.src = URL.createObjectURL(file);
    try {
      await im.decode();
      return im;
    } catch {
      throw new Error(`«${file.name}» зургийг уншиж чадсангүй. HEIC бол JPG болгоод оруулна уу.`);
    }
  }
}
let blurCv = null;
// зураг/видео кадрыг W×H хүрээнд байрлуулна: «бүтэн» бол бүдэг дэвсгэртэй, «дүүргэх» бол тайрна
// rot: эх зураг/кадрыг цагийн зүүний дагуу эргүүлэх өнцөг (0, 90, 180, 270)
function drawRotated(ctx, src, x, y, bw, bh, rot) {
  if (!rot) return ctx.drawImage(src, x, y, bw, bh);
  ctx.save();
  ctx.translate(x + bw / 2, y + bh / 2);
  ctx.rotate((rot * Math.PI) / 180);
  const side = rot % 180 !== 0;
  const dw = side ? bh : bw;
  const dh = side ? bw : bh;
  ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}
function drawComposite(ctx, src, W, H, fit, rot = 0) {
  const sw = src.videoWidth || src.width;
  const sh = src.videoHeight || src.height;
  const side = rot % 180 !== 0;
  const w = side ? sh : sw; // эргүүлсний дараах хэмжээ
  const h = side ? sw : sh;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  if (!w || !h) return;
  const cover = Math.max(W / w, H / h);
  if (fit === 'fit') {
    // бүдэг дэвсгэр: 12 дахин жижиг canvas дээр бүдгэрүүлээд томруулна (кадр бүрт хурдан)
    const bw = Math.max(16, Math.round(W / 12));
    const bh = Math.max(16, Math.round(H / 12));
    if (!blurCv) blurCv = document.createElement('canvas');
    if (blurCv.width !== bw || blurCv.height !== bh) {
      blurCv.width = bw;
      blurCv.height = bh;
    }
    const b = blurCv.getContext('2d');
    const c2 = Math.max(bw / w, bh / h) * 1.15;
    b.fillStyle = '#000';
    b.fillRect(0, 0, bw, bh);
    const hasFilter = 'filter' in b;
    if (hasFilter) b.filter = `blur(${Math.max(2, Math.round(Math.max(bw, bh) / 40))}px) brightness(0.55)`;
    drawRotated(b, src, (bw - w * c2) / 2, (bh - h * c2) / 2, w * c2, h * c2, rot);
    if (hasFilter) b.filter = 'none';
    else { b.fillStyle = 'rgba(0,0,0,0.45)'; b.fillRect(0, 0, bw, bh); }
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(blurCv, 0, 0, W, H);
    ctx.restore();
    const s = Math.min(W / w, H / h);
    drawRotated(ctx, src, (W - w * s) / 2, (H - h * s) / 2, w * s, h * s, rot);
  } else {
    drawRotated(ctx, src, (W - w * cover) / 2, (H - h * cover) / 2, w * cover, h * cover, rot);
  }
}
const TEXT_SIZES = { s: 0.055, m: 0.075, l: 0.1 };
// текстийг canvas дээр зурна (кирилл үсэг системийн фонтоор зөв гарна)
function drawText(ctx, W, H, tx) {
  if (!tx || !tx.text || !tx.text.trim()) return;
  const fs = Math.round(Math.min(W, H) * (TEXT_SIZES[tx.size] || TEXT_SIZES.m));
  ctx.save();
  ctx.font = `800 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const maxW = W * 0.86;
  const lines = [];
  for (const para of tx.text.trim().split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const test = line ? line + ' ' + word : word;
      if (line && ctx.measureText(test).width > maxW) {
        lines.push(line);
        line = word;
      } else line = test;
    }
    lines.push(line);
  }
  const lh = fs * 1.25;
  const blockH = lines.length * lh;
  const cy = tx.pos === 'top' ? H * 0.07 + blockH / 2 : tx.pos === 'middle' ? H / 2 : H * 0.93 - blockH / 2;
  const dark = tx.color === '#111111';
  if (tx.box) {
    const bw = Math.min(W * 0.95, Math.max(...lines.map((l) => ctx.measureText(l).width)) + fs);
    const bh = blockH + fs * 0.5;
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect((W - bw) / 2, cy - bh / 2, bw, bh, fs * 0.3);
    else ctx.rect((W - bw) / 2, cy - bh / 2, bw, bh);
    ctx.fill();
  }
  lines.forEach((l, k) => {
    const y = cy - blockH / 2 + lh * (k + 0.5);
    if (!tx.box) {
      ctx.lineWidth = Math.max(2, fs * 0.12);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.75)';
      ctx.strokeText(l, W / 2, y);
    }
    ctx.fillStyle = tx.color;
    ctx.fillText(l, W / 2, y);
  });
  ctx.restore();
}
/* ---- өнгө, гэрэл (шүүлтүүр) ----
 * Бүгдийг 3×4 матрицаар (RGB + тогтмол, 0..1) илэрхийлнэ. Canvas дээр SVG feColorMatrix-ээр (хурдан),
 * дэмжихгүй хөтөчид пиксел бүрээр, ffmpeg-д colorchannelmixer-ээр яг ижил томьёогоор хэрэглэнэ. */
const LOOK_NAMES = { none: 'Байхгүй', vivid: 'Тод', bw: 'Хар цагаан', sepia: 'Хуучин', warm: 'Дулаан', cool: 'Хүйтэн', fade: 'Бүдэг' };
const MI = () => [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]];
function mmul(A, B) {
  // эхлээд B, дараа нь A
  return A.map((r) => [0, 1, 2, 3].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j] + (j === 3 ? r[3] : 0)));
}
const mDiag = (r, g, b, o = 0) => [[r, 0, 0, o], [0, g, 0, o], [0, 0, b, o]];
const mContrast = (c) => mDiag(c, c, c, 0.5 - 0.5 * c);
function mSat(v) {
  return [
    [0.213 + 0.787 * v, 0.715 - 0.715 * v, 0.072 - 0.072 * v, 0],
    [0.213 - 0.213 * v, 0.715 + 0.285 * v, 0.072 - 0.072 * v, 0],
    [0.213 - 0.213 * v, 0.715 - 0.715 * v, 0.072 + 0.928 * v, 0],
  ];
}
function mSepia(a) {
  const k = 1 - a;
  return [
    [0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k, 0],
    [0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k, 0],
    [0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k, 0],
  ];
}
const LOOK_PRESETS = {
  vivid: () => mmul(mContrast(1.08), mSat(1.45)),
  bw: () => mmul(mContrast(1.12), mSat(0)),
  sepia: () => mmul(mContrast(0.95), mSepia(0.85)),
  warm: () => mmul(mDiag(1.08, 1.0, 0.86), mSat(1.1)),
  cool: () => mmul(mDiag(0.9, 0.98, 1.1), mSat(0.95)),
  fade: () => mmul(mDiag(1, 1, 1, 0.04), mmul(mContrast(0.82), mSat(0.8))),
};
const isPlainLook = (l) => !l || ((l.f || 'none') === 'none' && !l.b && !l.c && !l.s);
// look: { f: шүүлтүүр, b: гэрэл, c: тодрол, s: өнгө (-50..50) } → матриц (өөрчлөлтгүй бол null)
function lookMatrix(l) {
  if (isPlainLook(l)) return null;
  let m = LOOK_PRESETS[l.f] ? LOOK_PRESETS[l.f]() : MI();
  if (l.s) m = mmul(mSat(1 + l.s / 100), m);
  if (l.c) m = mmul(mContrast(1 + l.c / 100), m);
  if (l.b) m = mmul(mDiag(1 + l.b / 100, 1 + l.b / 100, 1 + l.b / 100), m);
  return m;
}
let fxSvg = null;
const fxIds = new Map();
function fxUrl(m) {
  const key = m.map((r) => r.map((v) => v.toFixed(4)).join(' ')).join(',');
  let id = fxIds.get(key);
  if (!id) {
    const NS = 'http://www.w3.org/2000/svg';
    if (!fxSvg) {
      fxSvg = document.createElementNS(NS, 'svg');
      fxSvg.setAttribute('width', '0');
      fxSvg.setAttribute('height', '0');
      fxSvg.setAttribute('aria-hidden', 'true');
      fxSvg.style.position = 'absolute';
      document.body.appendChild(fxSvg);
    }
    id = 'fx' + fxIds.size;
    const f = document.createElementNS(NS, 'filter');
    f.setAttribute('id', id);
    f.setAttribute('color-interpolation-filters', 'sRGB');
    const cm = document.createElementNS(NS, 'feColorMatrix');
    cm.setAttribute('type', 'matrix');
    cm.setAttribute('values', m.map((r) => `${r[0]} ${r[1]} ${r[2]} 0 ${r[3]}`).join(' ') + ' 0 0 0 1 0');
    f.appendChild(cm);
    fxSvg.appendChild(f);
    fxIds.set(key, id);
  }
  return `url(#${id})`;
}
// canvas-ийн шүүлтүүр url(#...) ажилладаг эсэхийг нэг удаа шалгана
let fxCanvasOK = null;
function fxCanvasWorks() {
  if (fxCanvasOK != null) return fxCanvasOK;
  try {
    const a = document.createElement('canvas');
    a.width = a.height = 4;
    const ga = a.getContext('2d');
    ga.fillStyle = '#ff0000';
    ga.fillRect(0, 0, 4, 4);
    const b = document.createElement('canvas');
    b.width = b.height = 4;
    const gb = b.getContext('2d', { willReadFrequently: true });
    gb.filter = fxUrl([[0, 0, 0, 0], [0, 0, 0, 0], [1, 0, 0, 0]]); // улааныг цэнхэр болгоно
    gb.drawImage(a, 0, 0);
    const d = gb.getImageData(1, 1, 1, 1).data;
    fxCanvasOK = d[2] > 200 && d[0] < 50;
  } catch {
    fxCanvasOK = false;
  }
  return fxCanvasOK;
}
function pixelLook(c, m) {
  const g = c.getContext('2d');
  const img = g.getImageData(0, 0, c.width, c.height);
  const a = img.data;
  const [r0, r1, r2, r3] = m[0];
  const [g0, g1, g2, g3] = m[1];
  const [b0, b1, b2, b3] = m[2];
  for (let i = 0; i < a.length; i += 4) {
    const r = a[i], gg = a[i + 1], b = a[i + 2];
    a[i] = r0 * r + r1 * gg + r2 * b + r3 * 255;
    a[i + 1] = g0 * r + g1 * gg + g2 * b + g3 * 255;
    a[i + 2] = b0 * r + b1 * gg + b2 * b + b3 * 255;
  }
  g.putImageData(img, 0, 0);
}
const newCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
// c canvas-д шүүлтүүр хэрэглэсэн шинэ (эсвэл тэр) canvas буцаана
function lookCanvas(c, m) {
  if (!m) return c;
  if (fxCanvasWorks()) {
    const o = newCanvas(c.width, c.height);
    const g = o.getContext('2d');
    g.filter = fxUrl(m);
    g.drawImage(c, 0, 0);
    return o;
  }
  pixelLook(c, m);
  return c;
}
// ffmpeg-ийн шүүлтүүр (тогтмол хэсгийг alpha=255 сувгаар нэмнэ)
function lookFF(m) {
  if (!m) return '';
  const v = (x) => (Math.abs(x) < 1e-6 ? '0' : x.toFixed(4));
  const ch = ['r', 'g', 'b'];
  const parts = [];
  m.forEach((row, i) => {
    ch.forEach((c, j) => parts.push(`${ch[i]}${c}=${v(row[j])}`));
    parts.push(`${ch[i]}a=${v(row[3])}`);
  });
  return `format=rgba,colorchannelmixer=${parts.join(':')}:aa=1,`;
}
const ROT_FF = { 90: 'transpose=1,', 180: 'hflip,vflip,', 270: 'transpose=2,' };

/* ---- Ken Burns (зургийг аажим томруулах, хөдөлгөх) ---- */
const KBZ = 1.15; // хамгийн их томрол
const KB_AUTO = ['in', 'right', 'out', 'left'];
const KB_NAMES = { none: 'Байхгүй', in: 'Томрох', out: 'Холдох', left: 'Зүүн тийш', right: 'Баруун тийш' };
const kbGlobal = () => $('#iKb').checked;
const kbOf = (it, i) => (it.kind !== 'image' ? 'none' : it.kb != null ? it.kb : kbGlobal() ? KB_AUTO[i % KB_AUTO.length] : 'none');
// bw×bh хэмжээтэй (KBZ дахин том) зургийн аль хэсгийг харуулах вэ (p: 0..1)
function kbParams(mode, p) {
  p = clamp(p, 0, 1);
  const m = (1 - 1 / KBZ) / 2;
  if (mode === 'in') return { z: 1 + (KBZ - 1) * p, cx: 0.5 };
  if (mode === 'out') return { z: KBZ - (KBZ - 1) * p, cx: 0.5 };
  if (mode === 'right') return { z: KBZ, cx: 0.5 - m + 2 * m * p };
  if (mode === 'left') return { z: KBZ, cx: 0.5 + m - 2 * m * p };
  return { z: 1, cx: 0.5 };
}
// ffmpeg zoompan-ийн илэрхийлэл (on: гаралтын кадрын дугаар)
function kbFF(mode, off, nf, W, H) {
  const p = `min(1,max(0,(on+${off})/${nf}))`;
  const m = ((1 - 1 / KBZ) / 2).toFixed(5);
  const z = mode === 'in' ? `1+${(KBZ - 1).toFixed(3)}*${p}` : mode === 'out' ? `${KBZ}-${(KBZ - 1).toFixed(3)}*${p}` : `${KBZ}`;
  const cx = mode === 'right' ? `(0.5-${m}+2*${m}*${p})` : mode === 'left' ? `(0.5+${m}-2*${m}*${p})` : '0.5';
  return `zoompan=z='${z}':x='${cx}*iw-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${W}x${H}:fps=${IMG_FPS}`;
}

/* ---- нэг зүйлийг зурах (урьдчилж тоглуулагч ба хурдан export хоёулаа) ---- */
// зургийг шүүлтүүр, эргүүлэлттэй нь нэг удаа бэлтгэнэ; текстийг тусдаа тунгалаг давхаргаар
async function prepItem(it, i, W, H, fit) {
  const out = { kb: kbOf(it, i), base: null, txt: null };
  if (it.text && it.text.text && it.text.text.trim()) {
    out.txt = newCanvas(W, H);
    drawText(out.txt.getContext('2d'), W, H, it.text);
  }
  if (it.kind === 'image') {
    const k = out.kb === 'none' ? 1 : KBZ;
    const c = newCanvas(Math.round(W * k), Math.round(H * k));
    const bmp = await loadBitmap(it.file);
    drawComposite(c.getContext('2d'), bmp, c.width, c.height, fit, it.rot || 0);
    if (bmp.close) bmp.close();
    out.base = lookCanvas(c, lookMatrix(it.look));
  }
  return out;
}
let frameCv = null;
// видеоны кадрыг (эргүүлж, шүүлтүүртэй) W×H хүрээнд зурна
function paintFrame(g, src, W, H, fit, rot, m) {
  if (!m) return drawComposite(g, src, W, H, fit, rot);
  if (!frameCv) frameCv = newCanvas(W, H);
  if (frameCv.width !== W || frameCv.height !== H) {
    frameCv.width = W;
    frameCv.height = H;
  }
  drawComposite(frameCv.getContext('2d'), src, W, H, fit, rot);
  if (fxCanvasWorks()) {
    g.save();
    g.filter = fxUrl(m);
    g.drawImage(frameCv, 0, 0, W, H);
    g.restore();
  } else {
    pixelLook(frameCv, m);
    g.drawImage(frameCv, 0, 0, W, H);
  }
}
// p: зүйлийн доторх явц (0..1), src: видеоны кадр (эсвэл <video>)
function paintItem(g, W, H, it, prep, src, p, fit) {
  if (it.kind === 'image') {
    const b = prep && prep.base;
    if (!b) {
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
    } else if (prep.kb !== 'none') {
      const { z, cx } = kbParams(prep.kb, p);
      const sw = b.width / z;
      const sh = b.height / z;
      g.drawImage(b, cx * b.width - sw / 2, (b.height - sh) / 2, sw, sh, 0, 0, W, H);
    } else g.drawImage(b, 0, 0, W, H);
  } else if (src) {
    paintFrame(g, src, W, H, fit, it.rot || 0, lookMatrix(it.look));
  } else {
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
  }
  if (prep && prep.txt) g.drawImage(prep.txt, 0, 0, W, H);
}
// видео бичлэгийг ижил W×H болгох шүүлтүүр; sfx нь нэг шүүлтүүрт хоёр удаа орох үеийн нэр давхцахаас сэргийлнэ
function videoFitFilter(W, H, fit, sfx = '') {
  if (fit === 'fill') return `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`;
  const w = W / 10;
  const h = H / 10;
  return `split=2[a${sfx}][b${sfx}];[a${sfx}]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=4:1,` +
    `eq=brightness=-0.25,scale=${W}:${H}[bg${sfx}];[b${sfx}]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg${sfx}];` +
    `[bg${sfx}][fg${sfx}]overlay=(W-w)/2:(H-h)/2,setsar=1`;
}

/* ---- хугацааны төлөвлөгөө ---- */
function montagePlan() {
  const L = imgs.list;
  const n = L.length;
  const T0 = transType === 'none' ? 0 : transDur();
  const vids = L.filter((x) => x.kind === 'video');
  const autoImgs = L.filter((x) => x.kind === 'image' && x.imgDur == null).length;
  const fixedSum = L.reduce((s, x) => s + (x.kind === 'video' ? itemLen(x, 0) : x.imgDur || 0), 0);
  const fixed = !imgs.audio || durMode() === 'fixed';
  const fixedSec = clamp(parseFloat(String($('#iPer').value).replace(',', '.')) || 5, 0.5, 3600);
  let per = fixedSec;
  let short = false;
  if (autoImgs && !fixed) {
    // шилжилтийн үед зүйлс давхцдаг тул нийт уртаас хасагдана
    per = (imgs.audioDur + Math.max(0, n - 1) * T0 - fixedSum) / autoImgs;
    if (per < MIN_IMG_SEC) {
      per = MIN_IMG_SEC;
      short = true;
    }
  }
  const lens = L.map((x) => itemLen(x, per));
  const trans = [];
  for (let i = 0; i < n - 1; i++) trans.push(T0 ? Math.min(T0, lens[i] / 2, lens[i + 1] / 2) : 0);
  const starts = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    starts.push(t);
    t += lens[i] - (trans[i] || 0);
  }
  const total = n ? starts[n - 1] + lens[n - 1] : 0;
  return {
    n, nImg: n - vids.length, nVid: vids.length, vSum: vids.reduce((s, x) => s + itemLen(x, 0), 0),
    per, autoImgs, lens, trans, starts, total, short, pending: vids.some((x) => !x.dur),
  };
}

function updateImageUI() {
  scheduleSave();
  const p = montagePlan();
  const [W, H] = iAspect();
  const s = $('#iSummary');
  $('#iBgVolWrap').hidden = !imgs.audio;
  $('#iLoopWrap').hidden = !imgs.audio;
  $('#iVidSoundWrap').hidden = !p.nVid;
  $('#iDurCard').hidden = !p.autoImgs;
  $('#iDurFitWrap').hidden = !imgs.audio; // дуугүй бол «дууны уртад тааруулах» утгагүй
  $('#iTransDurWrap').hidden = transType === 'none';
  $('#iKbWrap').hidden = !p.nImg;
  if (!imgs.audio) document.querySelector('input[name=iDur][value=fixed]').checked = true;
  if (!imgs.list.length) return (s.textContent = '');
  if (p.pending || (imgs.audio && !imgs.audioDur)) return (s.textContent = 'Уртыг уншиж байна…');
  const parts = [];
  if (p.nImg) parts.push(`${p.nImg} зураг`);
  if (p.nVid) parts.push(`${p.nVid} видео`);
  let t = `${parts.join(', ')} → ${mmssText(p.total)} видео (${W}×${H})`;
  if (p.autoImgs) t += ` · ${p.autoImgs < p.nImg ? 'бусад ' : ''}зураг бүр ${mmssText(p.per)}`;
  if (p.n > 1 && transType !== 'none') t += ` · шилжилт: ${TRANS_NAMES[transType]}`;
  if (imgs.audio) {
    if (imgs.audioDur < p.total - 0.5) {
      t += $('#iLoop').checked
        ? ` · арын дуу ${Math.ceil(p.total / imgs.audioDur)} удаа давтагдана`
        : ` · арын дуу ${mmssText(imgs.audioDur)}-д дуусна`;
    } else if (imgs.audioDur > p.total + 0.5) {
      t += ` · арын дууны эхний ${mmssText(p.total)}-г ашиглана`;
    }
  } else if (!(p.nVid && $('#iVidSound').checked)) {
    t += ' · дуугүй';
  }
  if (p.nVid) {
    // видео бичлэгүүдийг сонгосон хэлбэрт хөрвүүлнэ (1080p ойролцоогоор бодит хугацаанаас 1.5 дахин хурдан)
    const mins = p.vSum / Math.min(20, (1.5 * 1920 * 1080) / (W * H)) / 60;
    t += mins < 1 ? ' · видео хэсгүүдийг хөрвүүлэхэд 1 минут хүрэхгүй' : ` · видео хэсгүүдийг хөрвүүлэхэд ~${Math.ceil(mins)} минут`;
  }
  if (p.short) t += '. Арын дуу видео бичлэгүүдээс богино тул зураг бүрийг 1 секунд болголоо.';
  s.textContent = t;
}

// тохиргооны өөрчлөлт
document.querySelectorAll('input[name=iAspect], input[name=iFit], input[name=iDur]').forEach((r) =>
  r.addEventListener('change', () => {
    updateImageUI();
    pvInvalidate();
  })
);
$('#iPer').addEventListener('input', () => {
  document.querySelector('input[name=iDur][value=fixed]').checked = true;
  updateImageUI();
  pvInvalidate();
});
$('#iLoop').addEventListener('change', () => updateImageUI());
$('#iVidSound').addEventListener('change', () => {
  updateImageUI();
  pvInvalidate();
});
$('#iBgVol').addEventListener('input', () => {
  $('#iBgVolV').textContent = $('#iBgVol').value + '%';
  if (pv.music) pv.music.volume = Math.min(1, +$('#iBgVol').value / 100);
});
$('#iTrans').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-t]');
  if (!b) return;
  transType = b.dataset.t;
  $('#iTrans').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  updateImageUI();
  pvInvalidate();
});
$('#iKb').addEventListener('change', () => {
  updateImageUI();
  pvInvalidate();
});
$('#iTransDur').addEventListener('input', () => {
  $('#iTransDurV').textContent = (+$('#iTransDur').value).toFixed(1) + ' сек';
  updateImageUI();
  pvInvalidate();
});

$('#iAudio').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  imgs.audio = f;
  imgs.audioFid = newFid();
  imgs.audioDur = 0;
  $('#iAudioInfo').hidden = false;
  $('#iAudioName').textContent = f.name;
  $('#iAudioDur').textContent = '';
  $('#iAudioText').textContent = 'Өөр дуу сонгох';
  document.querySelector('input[name=iDur][value=fit]').checked = true;
  updateImageUI();
  const d = await mediaDuration(f);
  if (imgs.audio !== f) return;
  imgs.audioDur = d;
  $('#iAudioDur').textContent = d ? '· ' + mmssText(d) : '';
  if (!d) toast('Дууны уртыг уншиж чадсангүй. Өөр файл сонгоно уу.', true);
  updateImageUI();
  pvSetMusic();
  pvInvalidate();
});
$('#iAudioClear').addEventListener('click', () => {
  imgs.audio = null;
  imgs.audioDur = 0;
  $('#iAudioInfo').hidden = true;
  $('#iAudioText').textContent = 'Дуу сонгох';
  updateImageUI();
  pvSetMusic();
  pvInvalidate();
});

/* ---- урьдчилж тоглуулагч ---- */
const pv = { playing: false, t: 0, t0: 0, raf: 0, plan: null, music: null, musicUrl: null, prepTok: 0 };
const pvCanvas = $('#iPreview');
function pvSize() {
  const [W, H] = iAspect();
  const k = Math.min(1, 640 / Math.max(W, H));
  return [Math.round(W * k), Math.round(H * k)];
}
function pvSetMusic() {
  if (pv.music) pv.music.pause();
  if (pv.musicUrl) URL.revokeObjectURL(pv.musicUrl);
  pv.music = null;
  pv.musicUrl = null;
  if (imgs.audio) {
    pv.musicUrl = URL.createObjectURL(imgs.audio);
    pv.music = new Audio(pv.musicUrl);
    pv.music.preload = 'auto';
  }
}
// зургуудыг урьдчилж харах хэмжээгээр нэг удаа бэлтгэнэ, видеонд тусдаа <video> элемент
async function pvPrepare() {
  const tok = ++pv.prepTok;
  const [w, h] = pvSize();
  pvCanvas.width = w;
  pvCanvas.height = h;
  const fit = iFit();
  for (let i = 0; i < imgs.list.length; i++) {
    const it = imgs.list[i];
    if (tok !== pv.prepTok) return false;
    const key = `${w}x${h}:${fit}:${kbOf(it, i)}:${it.rot}:${JSON.stringify([it.text, it.look])}`;
    if (!(it._pv && it._pvKey === key)) {
      try {
        it._pv = await prepItem(it, i, w, h, fit);
        it._pvKey = key;
      } catch (e) {
        it._pv = null;
        toast(e.message, true);
      }
    }
    if (it.kind === 'video' && !it._v) {
      const v = document.createElement('video');
      v.playsInline = true;
      v.preload = 'auto';
      v.muted = true;
      v.src = it.url;
      v.addEventListener('seeked', () => { if (!pv.playing) pvDraw(pv.t); });
      v.addEventListener('loadeddata', () => { if (!pv.playing) pvDraw(pv.t); });
      it._v = v;
    }
  }
  return tok === pv.prepTok;
}
function pvDrawItem(g, W, H, i, t) {
  const it = imgs.list[i];
  const p = pv.plan.lens[i] ? (t - pv.plan.starts[i]) / pv.plan.lens[i] : 0;
  const v = it._v;
  if (it.kind === 'image' || (v && v.readyState >= 2 && !v.error)) {
    paintItem(g, W, H, it, it._pv, it.kind === 'video' ? v : null, p, iFit());
  } else {
    g.fillStyle = '#111';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#888';
    g.font = `600 ${Math.round(H / 18)}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.fillText(v && v.error ? 'Энэ видеог урьдчилж харах боломжгүй' : '…', W / 2, H / 2);
    if (it._pv && it._pv.txt) g.drawImage(it._pv.txt, 0, 0, W, H);
  }
}
// хоёр зүйлийн хоорондох шилжилт (p: 0 → 1). Урьдчилж тоглуулагч ба хурдан export хоёулаа ашиглана.
// dA, dB: (g) => тухайн зүйлийг 0,0,W,H-д зурна
function drawBlend(g, W, H, t, dA, dB, p) {
  if (t === 'fadeblack' || t === 'fadewhite') {
    (p < 0.5 ? dA : dB)(g);
    g.fillStyle = t === 'fadeblack' ? '#000' : '#fff';
    g.globalAlpha = p < 0.5 ? p * 2 : (1 - p) * 2;
    g.fillRect(0, 0, W, H);
    g.globalAlpha = 1;
  } else if (t === 'slideleft') {
    g.save(); g.translate(-p * W, 0); dA(g); g.restore();
    g.save(); g.translate((1 - p) * W, 0); dB(g); g.restore();
  } else if (t === 'wipeleft') {
    dA(g);
    g.save(); g.beginPath(); g.rect((1 - p) * W, 0, p * W, H); g.clip(); dB(g); g.restore();
  } else if (t === 'circleopen') {
    dA(g);
    g.save(); g.beginPath(); g.arc(W / 2, H / 2, (p * Math.hypot(W, H)) / 2, 0, Math.PI * 2); g.clip(); dB(g); g.restore();
  } else {
    dA(g);
    g.globalAlpha = p;
    dB(g);
    g.globalAlpha = 1;
  }
}
function pvDrawBlend(g, W, H, i, t, p) {
  drawBlend(g, W, H, transType, (gg) => pvDrawItem(gg, W, H, i - 1, t), (gg) => pvDrawItem(gg, W, H, i, t), p);
}
function pvIndexAt(p, t) {
  let i = 0;
  while (i < p.n - 1 && p.starts[i + 1] <= t) i++;
  return i;
}
function pvDraw(t) {
  const g = pvCanvas.getContext('2d');
  const W = pvCanvas.width;
  const H = pvCanvas.height;
  const p = pv.plan;
  if (!p || !p.n) {
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    return;
  }
  const i = pvIndexAt(p, t);
  const local = t - p.starts[i];
  const Tprev = i > 0 ? p.trans[i - 1] : 0;
  if (Tprev > 0 && local < Tprev) pvDrawBlend(g, W, H, i, t, local / Tprev);
  else pvDrawItem(g, W, H, i, t);
  $('#iSeek').value = t;
  $('#iTime').textContent = `${fmt(t).replace(/\.\d+$/, '')} / ${fmt(p.total).replace(/\.\d+$/, '')}`;
}
// видео бүрийг тухайн цагт нь тоглуулж, бусдыг зогсооно
function pvSyncVideos(t, playing) {
  const p = pv.plan;
  const keep = $('#iVidSound').checked;
  imgs.list.forEach((it, j) => {
    if (it.kind !== 'video' || !it._v) return;
    const v = it._v;
    const active = t >= p.starts[j] - 0.05 && t < p.starts[j] + p.lens[j];
    if (!active) {
      if (!v.paused) v.pause();
      return;
    }
    const sp = itemSpeed(it);
    const want = it.trimStart + Math.max(0, t - p.starts[j]) * sp;
    v.muted = !keep;
    if (v.playbackRate !== sp) v.playbackRate = sp;
    if (playing) {
      if (v.paused) {
        v.currentTime = want;
        v.play().catch(() => {});
      } else if (Math.abs(v.currentTime - want) > 0.35 * sp) v.currentTime = want;
    } else if (Math.abs(v.currentTime - want) > 0.04) {
      v.currentTime = want;
    }
  });
}
function pvMusicAt(t) {
  const m = pv.music;
  if (!m || !imgs.audioDur) return;
  const loop = $('#iLoop').checked;
  if (!loop && t >= imgs.audioDur) {
    m.pause();
    return;
  }
  const want = loop ? t % imgs.audioDur : t;
  if (Math.abs(m.currentTime - want) > 0.3) m.currentTime = want;
  let vol = Math.min(1, +$('#iBgVol').value / 100);
  if ($('#iFade').checked) vol *= clamp((pv.plan.total - t) / 2, 0, 1);
  m.volume = vol;
}
function pvSetPlayIcon(playing) {
  $('#iPlay').innerHTML = ICON(playing ? 'stop' : 'play');
  $('#iPlay').setAttribute('aria-label', playing ? 'Зогсоох' : 'Тоглуулах');
}
async function pvPlay() {
  if (!imgs.list.length) return;
  pv.plan = montagePlan();
  if (pv.plan.pending) return toast('Видеоны уртыг уншиж байна, түр хүлээнэ үү.');
  if (!(await pvPrepare())) return;
  if (pv.t >= pv.plan.total - 0.05) pv.t = 0;
  pv.playing = true;
  pv.t0 = performance.now() - pv.t * 1000;
  pvSetPlayIcon(true);
  if (pv.music) {
    pvMusicAt(pv.t);
    pv.music.play().catch(() => {});
  }
  const loop = () => {
    if (!pv.playing) return;
    let t = (performance.now() - pv.t0) / 1000;
    if (t >= pv.plan.total) {
      pv.t = pv.plan.total;
      pvPause();
      pvDraw(pv.t);
      return;
    }
    pv.t = t;
    pvSyncVideos(t, true);
    pvMusicAt(t);
    pvDraw(t);
    pv.raf = requestAnimationFrame(loop);
  };
  loop();
}
function pvPause() {
  pv.playing = false;
  cancelAnimationFrame(pv.raf);
  for (const it of imgs.list) if (it._v && !it._v.paused) it._v.pause();
  if (pv.music) pv.music.pause();
  pvSetPlayIcon(false);
}
// дараалал, тохиргоо өөрчлөгдөхөд дахин бэлтгэнэ
let pvTimer = 0;
function pvInvalidate() {
  if (pv.playing) pvPause();
  clearTimeout(pvTimer);
  pvTimer = setTimeout(async () => {
    if (!imgs.list.length || $('#tab-image').hidden) return;
    pv.plan = montagePlan();
    pv.t = Math.min(pv.t, pv.plan.total);
    $('#iSeek').max = pv.plan.total || 1;
    if (await pvPrepare()) {
      pvSyncVideos(pv.t, false);
      pvDraw(pv.t);
    }
  }, 120);
}
function drawImagePreview() {
  pvInvalidate();
}
$('#iPlay').addEventListener('click', () => (pv.playing ? pvPause() : pvPlay()));
$('#iSeek').addEventListener('input', () => {
  pv.t = +$('#iSeek').value;
  if (!pv.plan) return;
  if (pv.playing) {
    pv.t0 = performance.now() - pv.t * 1000;
    if (pv.music) pvMusicAt(pv.t);
  } else {
    pvSyncVideos(pv.t, false);
    pvDraw(pv.t);
  }
});

/* ---- зураг/видео засах цонх ---- */
const EF = {
  from: { m: $('#eFromM'), s: $('#eFromS') },
  to: { m: $('#eToM'), s: $('#eToS') },
};
const eVideo = $('#eVideo');
let edit = null; // { i, text, look, rot, kb, speed }
function chipsSet(k, v) {
  document.querySelectorAll(`#iEditSheet .chips[data-k=${k}] button`).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
}
function eChipsSet(k, v) {
  document.querySelectorAll(`#iEditSheet .chips[data-e=${k}] button`).forEach((b) => b.classList.toggle('on', b.dataset.v === String(v)));
}
const PLAIN_LOOK = () => ({ f: 'none', b: 0, c: 0, s: 0 });
function showEditLook() {
  const l = edit.look;
  eChipsSet('f', l.f);
  for (const k of ['b', 'c', 's']) {
    $('#e' + k.toUpperCase()).value = l[k];
    $('#e' + k.toUpperCase() + 'V').textContent = (l[k] > 0 ? '+' : '') + l[k];
  }
  $('#eRot').textContent = `↻ Эргүүлэх${edit.rot ? ` (${edit.rot}°)` : ''}`;
}
function showEditMotion() {
  const it = imgs.list[edit.i];
  eChipsSet('kb', edit.kb == null ? 'auto' : edit.kb);
  const auto = kbOf({ kind: 'image', kb: null }, edit.i);
  $('#eKbHint').textContent = edit.kb == null
    ? `Автомат: ${kbGlobal() ? `«${KB_NAMES[auto]}»` : 'хөдөлгөөнгүй'} («Шилжилт» хэсгийн Ken Burns тохиргоог дагана).`
    : '';
  eChipsSet('speed', edit.speed);
  if (it.kind === 'video') {
    const { a, b } = readTrim();
    const src = Math.max(0, Math.min(b, it.dur) - a);
    $('#eSpeedHint').textContent = edit.speed === 1 ? '' : `Клип ${mmssText(src)} → ${mmssText(src / edit.speed)} болно. Дууны өндөр нам өөрчлөгдөхгүй.`;
    eVideo.playbackRate = edit.speed;
  }
}
function openItemEditor(i) {
  pvPause();
  const it = imgs.list[i];
  edit = {
    i, text: it.text ? { ...it.text } : { text: '', pos: 'bottom', size: 'm', color: '#ffffff', box: true },
    look: it.look ? { ...it.look } : PLAIN_LOOK(), rot: it.rot || 0, kb: it.kb, speed: itemSpeed(it),
  };
  $('#eTitle').textContent = `${i + 1}. ${it.kind === 'image' ? 'Зураг' : 'Видео'} засах`;
  $('#eVideoBox').hidden = it.kind !== 'video';
  $('#eSpeedBox').hidden = it.kind !== 'video';
  $('#eImageBox').hidden = it.kind !== 'image';
  if (it.kind === 'video') {
    eVideo.src = it.url;
    writeField(EF.from, it.trimStart);
    writeField(EF.to, it.trimEnd == null ? it.dur : it.trimEnd);
    eVideo.addEventListener('loadedmetadata', () => { eVideo.currentTime = it.trimStart; }, { once: true });
  } else {
    eVideo.removeAttribute('src');
    $('#eImgDur').value = it.imgDur == null ? '' : String(it.imgDur);
    $('#eImgDur').placeholder = `автомат (${mmssText(montagePlan().per)})`;
  }
  $('#eText').value = edit.text.text;
  chipsSet('pos', edit.text.pos);
  chipsSet('size', edit.text.size);
  chipsSet('color', edit.text.color);
  $('#eBox').checked = edit.text.box;
  showEditLook();
  $('#iEditSheet').hidden = false;
  updateEditLen();
  showEditMotion();
  drawEditPreview();
}
function closeItemEditor() {
  $('#iEditSheet').hidden = true;
  eVideo.pause();
  edit = null;
}
function readTrim() {
  const it = imgs.list[edit.i];
  const a = readField(EF.from);
  const b = readField(EF.to);
  return { a: a == null ? 0 : a, b: b == null ? it.dur : b };
}
function updateEditLen() {
  if (!edit) return;
  const it = imgs.list[edit.i];
  if (it.kind !== 'video') return;
  const { a, b } = readTrim();
  const el = $('#eLen');
  const bad = isNaN(a) || isNaN(b) || a >= it.dur || b <= a + 0.3;
  el.classList.toggle('err', bad);
  el.textContent = bad
    ? 'Эхлэх, дуусах цагаа шалгана уу (дуусах нь эхлэхээс хойно байх ёстой).'
    : `Ашиглах хэсэг: ${mmssText(a)} → ${mmssText(Math.min(b, it.dur))} (${mmssText(Math.min(b, it.dur) - a)})`;
}
// засах цонхны урьдчилж харах: зураг эсвэл видеоны одоогийн кадр + текст
let ePrevTok = 0;
async function drawEditPreview() {
  if (!edit) return;
  const it = imgs.list[edit.i];
  const c = $('#ePreview');
  const [W, H] = iAspect();
  const k = Math.min(1, 480 / Math.max(W, H));
  c.width = Math.round(W * k);
  c.height = Math.round(H * k);
  const g = c.getContext('2d');
  const tok = ++ePrevTok;
  // засварын утгуудтай түр зүйл (хөдөлгөөнийг урьдчилж харахад харуулахгүй)
  const tmp = { ...it, text: edit.text, look: edit.look, rot: edit.rot, kb: 'none' };
  try {
    const prep = await prepItem(tmp, edit.i, c.width, c.height, iFit());
    if (tok !== ePrevTok) return;
    paintItem(g, c.width, c.height, tmp, prep, it.kind === 'video' ? eVideo : null, 0, iFit());
  } catch (e) {
    toast(e.message, true);
  }
}
eVideo.addEventListener('seeked', drawEditPreview);
eVideo.addEventListener('loadeddata', drawEditPreview);
eVideo.addEventListener('timeupdate', () => { if (!eVideo.paused) drawEditPreview(); });
for (const el of [EF.from.m, EF.from.s, EF.to.m, EF.to.s]) el.addEventListener('input', () => { updateEditLen(); showEditMotion(); });
$('#eFromHere').addEventListener('click', () => { writeField(EF.from, eVideo.currentTime); updateEditLen(); showEditMotion(); });
$('#eToHere').addEventListener('click', () => { writeField(EF.to, eVideo.currentTime); updateEditLen(); showEditMotion(); });
document.querySelectorAll('#iEditSheet .chips[data-e]').forEach((box) =>
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b || !edit) return;
    const k = box.dataset.e;
    const v = b.dataset.v;
    if (k === 'f') edit.look.f = v;
    else if (k === 'kb') edit.kb = v === 'auto' ? null : v;
    else if (k === 'speed') edit.speed = +v;
    showEditLook();
    showEditMotion();
    drawEditPreview();
  })
);
for (const k of ['b', 'c', 's']) {
  $('#e' + k.toUpperCase()).addEventListener('input', (e) => {
    if (!edit) return;
    edit.look[k] = +e.target.value;
    showEditLook();
    drawEditPreview();
  });
}
$('#eRot').addEventListener('click', () => {
  edit.rot = (edit.rot + 90) % 360;
  showEditLook();
  drawEditPreview();
});
$('#eLookReset').addEventListener('click', () => {
  edit.look = PLAIN_LOOK();
  edit.rot = 0;
  showEditLook();
  drawEditPreview();
});
$('#eLookAll').addEventListener('click', () => {
  const l = isPlainLook(edit.look) ? null : { ...edit.look };
  for (const x of imgs.list) x.look = l ? { ...l } : null;
  toast(l ? `«${LOOK_NAMES[l.f]}» өнгийг бүх ${imgs.list.length} зүйлд хэрэглэлээ.` : 'Бүх зүйлийн өнгийг анхны байдалд нь буцаалаа.');
  renderImages();
});
$('#eText').addEventListener('input', () => { edit.text.text = $('#eText').value; drawEditPreview(); });
$('#eBox').addEventListener('change', () => { edit.text.box = $('#eBox').checked; drawEditPreview(); });
document.querySelectorAll('#iEditSheet .chips[data-k]').forEach((box) =>
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b || !edit) return;
    edit.text[box.dataset.k] = b.dataset.v;
    chipsSet(box.dataset.k, b.dataset.v);
    drawEditPreview();
  })
);
for (const id of ['#eClose', '#eCancel']) $(id).addEventListener('click', closeItemEditor);
$('#iEditSheet').addEventListener('click', (e) => { if (e.target.id === 'iEditSheet') closeItemEditor(); });
$('#eSave').addEventListener('click', () => {
  const it = imgs.list[edit.i];
  if (it.kind === 'video') {
    const { a, b } = readTrim();
    if (isNaN(a) || isNaN(b) || a >= it.dur || b <= a + 0.3) return toast('Эхлэх, дуусах цагаа шалгана уу.', true);
    it.trimStart = clamp(a, 0, it.dur);
    it.trimEnd = b >= it.dur - 0.01 ? null : b;
  } else {
    const raw = $('#eImgDur').value.trim().replace(',', '.');
    if (!raw) it.imgDur = null;
    else {
      const d = parseFloat(raw);
      if (!(d >= 0.5)) return toast('Хугацааг секундээр бичнэ үү (0.5-аас их).', true);
      it.imgDur = d;
    }
  }
  const tx = edit.text;
  it.text = tx.text.trim() ? { ...tx } : null;
  it.look = isPlainLook(edit.look) ? null : { ...edit.look };
  it.rot = edit.rot;
  if (it.kind === 'image') it.kb = edit.kb;
  else it.speed = edit.speed;
  closeItemEditor();
  renderImages();
});

/* ---- видео үүсгэх ---- */
$('#iExport').addEventListener('click', async () => {
  const plan = montagePlan();
  if (!imgs.list.length) return toast('Эхлээд зураг эсвэл видео сонгоно уу.', true);
  if (plan.pending) return toast('Видеоны уртыг уншиж дуусаагүй байна, түр хүлээнэ үү.', true);
  if (imgs.audio && !(imgs.audioDur > 0)) return toast('Дууны уртыг уншиж чадсангүй. Өөр дууны файл сонгоно уу.', true);
  pvPause();
  const [W, H] = iAspect();
  const fit = iFit();
  const list = imgs.list.slice();
  const audio = imgs.audio;
  const { lens, trans, starts, total } = plan;
  const tType = transType;
  const keepVid = $('#iVidSound').checked;
  const bgVol = +$('#iBgVol').value / 100;
  const loop = $('#iLoop').checked;
  const fade = $('#iFade').checked && total > 3;
  const F = (x) => x.toFixed(3);

  const data = await withBusy('Бэлтгэж байна…', async () => {
    // эхлээд төхөөрөмжийн кодлогчоор: урьдчилж тоглуулагчтай яг ижил кадруудыг зурж кодлоно
    const wc = await tryWC(() => wcMontage({
      list, plan, W, H, fit, tType, audio, audioDur: imgs.audioDur, keepVid, bgVol, loop, fade, fps: IMG_FPS,
    }));
    if (wc !== FALLBACK) return wc;
    // 1) зураг бүрийг (шүүлтүүр, эргүүлэлттэй) JPEG болгоно. Хөдөлгөөнгүй зурагт текстийг шууд зурна,
    //    бусад үед текстийг тунгалаг PNG давхарга болгоно. Хөдөлгөөнтэй зураг KBZ дахин том байна.
    const files = new Map();
    const kbs = list.map((it, i) => kbOf(it, i));
    const toBytes = async (c, type, q) => new Uint8Array(await (await new Promise((r) => c.toBlob(r, type, q))).arrayBuffer());
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      $('#busyLabel').textContent = `Бэлтгэж байна… (${i + 1}/${list.length})`;
      setBar(i / list.length);
      const prep = await prepItem(it, i, W, H, fit);
      if (it.kind === 'image') {
        if (kbs[i] === 'none' && prep.txt) prep.base.getContext('2d').drawImage(prep.txt, 0, 0);
        files.set(`img${i}.jpg`, await toBytes(prep.base, 'image/jpeg', 0.92));
        if (kbs[i] !== 'none' && prep.txt) files.set(`txt${i}.png`, await toBytes(prep.txt, 'image/png'));
      } else if (prep.txt) {
        files.set(`txt${i}.png`, await toBytes(prep.txt, 'image/png'));
      }
    }
    // 2) видео бичлэгүүдэд дуу байгаа эсэх
    $('#busyLabel').textContent = LOADING_ENGINE;
    setBar(null);
    for (const it of list) if (it.kind === 'video' && !it.info) it.info = await probeMedia(it.file);
    const ff = await getFFmpeg();
    for (const [name, bytes] of files) await ff.writeFile(name, bytes);
    const vidFiles = list.map((it, i) => (it.kind === 'video' ? new File([it.file], `v${i}.${safeExt(it.file.name, 'mp4')}`, { type: it.file.type }) : null));
    const music = audio ? new File([audio], 'bgm.' + safeExt(audio.name, 'm4a'), { type: audio.type }) : null;
    const mountFiles = [...vidFiles.filter(Boolean), ...(music ? [music] : [])];
    const made = [...files.keys()];

    const run = async (paths) => {
      const pathOf = new Map(mountFiles.map((f, k) => [f, paths[k]]));
      // бүх хэсэг ижил тохиргоотой байх ёстой (дахин кодлохгүй нийлүүлэхийн тулд)
      const ENC = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(IMG_FPS), '-video_track_timescale', '12800', '-an'];
      const nTrans = trans.filter((x) => x > 0).length;
      const steps = list.length + nTrans + 3;
      let s = 0;
      const exec = async (label, args, out) => {
        $('#busyLabel').textContent = label;
        setBar(s / steps);
        progressCb = (p) => setBar((s + p) / steps);
        ffLog.length = 0;
        const code = await ff.exec(args);
        if (code !== 0) throw new Error('ffmpeg failed.\n' + ffLog.slice(-4).join('\n'));
        if (out) made.push(out);
        s++;
      };
      // нэг зүйлийн [from, from+len] хэсгийг оролт + шүүлтүүр болгоно (шилжилтэд)
      const side = (i, from, len, k, label) => {
        const it = list[i];
        const txt = files.has(`txt${i}.png`);
        if (it.kind === 'image' && kbs[i] !== 'none') {
          // Ken Burns: том зургаас кадр бүрт хэсгийг тайрч томруулна (урьдчилж харсантай ижил томьёо)
          const args = ['-framerate', String(IMG_FPS), '-loop', '1', '-t', F(len + 0.5), '-i', `img${i}.jpg`];
          if (txt) args.push('-i', `txt${i}.png`);
          const zp = `[${k}:v]${kbFF(kbs[i], Math.round(from * IMG_FPS), Math.max(1, Math.round(lens[i] * IMG_FPS)), W, H)},format=yuv420p`;
          return {
            args,
            n: txt ? 2 : 1,
            chain: (txt ? `${zp}[${label}m];[${label}m][${k + 1}:v]overlay=0:0,format=yuv420p` : zp) + `,settb=AVTB,setpts=PTS-STARTPTS[${label}]`,
          };
        }
        if (it.kind === 'image') {
          return {
            // xfade гацахаас сэргийлж оролтыг бага зэрэг урт өгнө (гаралтыг кадрын тоогоор таслана)
            args: ['-framerate', String(IMG_FPS), '-loop', '1', '-t', F(len + 0.5), '-i', `img${i}.jpg`],
            n: 1,
            chain: `[${k}:v]format=yuv420p,fps=${IMG_FPS},settb=AVTB,setpts=PTS-STARTPTS[${label}]`,
          };
        }
        const sp = itemSpeed(it);
        const args = ['-ss', F(it.trimStart + from * sp), '-t', F((len + 0.3) * sp), '-i', pathOf.get(vidFiles[i])];
        if (txt) args.push('-i', `txt${i}.png`);
        const pre = (ROT_FF[it.rot] || '') + (sp !== 1 ? `setpts=(PTS-STARTPTS)/${sp},` : '');
        const base = `[${k}:v]${pre}${videoFitFilter(W, H, fit, label)},${lookFF(lookMatrix(it.look))}fps=${IMG_FPS},format=yuv420p`;
        const chain = (txt ? `${base}[${label}m];[${label}m][${k + 1}:v]overlay=0:0,format=yuv420p` : base) +
          `,tpad=stop_mode=clone:stop_duration=0.3,settb=AVTB,setpts=PTS-STARTPTS[${label}]`;
        return { args, n: txt ? 2 : 1, chain };
      };
      let listTxt = '';
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const Tin = i > 0 ? trans[i - 1] : 0;
        const Tout = trans[i] || 0;
        const bodyLen = lens[i] - Tin - Tout;
        const label = `Видео үүсгэж байна… (${i + 1}/${list.length})`;
        if (bodyLen > 0.04) {
          if (it.kind === 'image' && kbs[i] === 'none') {
            // зургийг богино клип болгож нэг удаа кодлоод, шаардлагатай уртаар давтана
            const Lc = Math.min(CLIP_SEC, bodyLen);
            const clip = `clip${i}.mp4`;
            await exec(label, ['-framerate', '1', '-loop', '1', '-i', `img${i}.jpg`, '-vf', `format=yuv420p,fps=${IMG_FPS}`, ...ENC, '-t', F(Lc), clip], clip);
            const full = Math.floor(bodyLen / Lc + 1e-6);
            const rest = bodyLen - full * Lc;
            for (let k = 0; k < full; k++) listTxt += `file '${clip}'\n`;
            if (rest > 0.04) listTxt += `file '${clip}'\noutpoint ${F(rest)}\n`;
          } else {
            const body = `body${i}.mp4`;
            const sd = side(i, Tin, bodyLen, 0, 'x');
            await exec(`${label} — видеог хөрвүүлж байна`,
              [...sd.args, '-filter_complex', sd.chain, '-map', '[x]', ...ENC, '-frames:v', String(Math.round(bodyLen * IMG_FPS)), body], body);
            listTxt += `file '${body}'\n`;
          }
        } else s++;
        if (Tout > 0) {
          // шилжилт: энэ зүйлийн сүүлийн Tout сек + дараагийнх нь эхний Tout сек → xfade
          const tr = `trans${i}.mp4`;
          const A = side(i, lens[i] - Tout, Tout, 0, 'A');
          const B = side(i + 1, 0, Tout, A.n, 'B');
          await exec(`Шилжилт үүсгэж байна… (${i + 1}/${list.length - 1})`,
            [...A.args, ...B.args, '-filter_complex', `${A.chain};${B.chain};[A][B]xfade=transition=${tType}:duration=${F(Tout)}:offset=0,format=yuv420p[v]`,
              '-map', '[v]', ...ENC, '-frames:v', String(Math.round(Tout * IMG_FPS)), tr], tr);
          listTxt += `file '${tr}'\n`;
        }
      }
      await ff.writeFile('list.txt', new TextEncoder().encode(listTxt));
      made.push('list.txt');
      await exec('Нийлүүлж байна…', ['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'v.mp4'], 'v.mp4');

      // дууны зам: чимээгүй суурь + арын дуу + видео бичлэгүүдийн өөрийн дуу (тус тусын байрлалд)
      const vidAudio = keepVid && list.some((it) => it.kind === 'video' && it.info && it.info.acodec);
      let hasAudio = false;
      if (music || vidAudio) {
        const AF = 'aformat=sample_rates=48000:channel_layouts=stereo';
        const inputs = ['-f', 'lavfi', '-t', F(total), '-i', 'anullsrc=r=48000:cl=stereo'];
        const parts = [`[0:a]${AF}[base]`];
        const labels = ['[base]'];
        let idx = 1;
        if (music) {
          if (loop) inputs.push('-stream_loop', '-1');
          inputs.push('-i', pathOf.get(music));
          parts.push(`[${idx}:a:0]${AF},volume=${bgVol},atrim=0:${F(total)}[bg]`);
          labels.push('[bg]');
          idx++;
        }
        if (vidAudio) {
          for (let i = 0; i < list.length; i++) {
            const it = list[i];
            if (it.kind !== 'video' || !it.info || !it.info.acodec) continue;
            inputs.push('-i', pathOf.get(vidFiles[i]));
            const sp = itemSpeed(it);
            parts.push(`[${idx}:a:0]${AF},atrim=${F(it.trimStart)}:${F(it.trimStart + lens[i] * sp)},asetpts=PTS-STARTPTS,` +
              (sp !== 1 ? `atempo=${sp},` : '') + `adelay=delays=${Math.round(starts[i] * 1000)}:all=1[v${i}]`);
            labels.push(`[v${i}]`);
            idx++;
          }
        }
        parts.push(`${labels.join('')}amix=inputs=${labels.length}:duration=first:dropout_transition=0:normalize=0` +
          (fade ? `,afade=t=out:st=${F(total - 2)}:d=2` : '') + '[a]');
        await exec('Дууг бэлтгэж байна…', [...inputs, '-filter_complex', parts.join(';'), '-map', '[a]', '-c:a', 'aac', '-b:a', '192k', '-t', F(total), 'a.m4a'], 'a.m4a');
        hasAudio = true;
      } else s++;
      await exec('Дуусгаж байна…', ['-i', 'v.mp4', ...(hasAudio ? ['-i', 'a.m4a', '-map', '0:v:0', '-map', '1:a:0'] : []),
        '-c', 'copy', '-t', F(total), '-movflags', '+faststart', 'out.mp4'], 'out.mp4');
      return ff.readFile('out.mp4');
    };
    try {
      return mountFiles.length ? await withInputs(ff, mountFiles, run) : await run([]);
    } finally {
      for (const nm of made) {
        try { await ff.deleteFile(nm); } catch {}
      }
    }
  });
  if (!data) return;
  if (data.length > 50 * 1048576) resetFFmpeg();
  addResult(new Blob([data.buffer], { type: 'video/mp4' }), baseName(list[0].file.name) + '_видео.mp4', 'video', null, '#iResults');
});

/* ---- автоматаар хадгалах (IndexedDB): хуудсыг хаасан ч монтаж алга болохгүй ---- */
const SAVE_MAX_FILE = 500 * 1048576; // үүнээс том файлыг хадгалахгүй (дахин оруулна)
const SAVE_MAX_TOTAL = 1500 * 1048576;
let dbp = null;
function idb() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('video-voice-editor', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('files');
      r.result.createObjectStore('meta');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }).catch((e) => {
    dbp = null;
    throw e;
  }));
}
async function idbReq(store, mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    tx.oncomplete = () => res(r && r.result);
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}
const idbGet = (st, k) => idbReq(st, 'readonly', (o) => o.get(k));
const idbPut = (st, k, v) => idbReq(st, 'readwrite', (o) => o.put(v, k));
const idbKeys = (st) => idbReq(st, 'readonly', (o) => o.getAllKeys());
const idbDel = (st, k) => idbReq(st, 'readwrite', (o) => o.delete(k));
const idbClear = async () => {
  await idbReq('files', 'readwrite', (o) => o.clear());
  await idbReq('meta', 'readwrite', (o) => o.clear());
};

let restorePending = false; // хадгалсан ажлыг сэргээх эсэхийг хэрэглэгч шийдээгүй
let restoring = false;
let saveTimer = 0;
let saving = null;
let saveAgain = false;
function scheduleSave() {
  if (restoring || !window.indexedDB) return;
  if (restorePending && !imgs.list.length && !imgs.audio) return; // хоосон хуудас өмнөх ажлыг устгахгүй
  clearTimeout(saveTimer);
  saveTimer = setTimeout(runSave, 800);
}
async function runSave() {
  if (saving) {
    saveAgain = true;
    return;
  }
  saving = saveProject()
    .catch((e) => {
      console.warn('[autosave]', e);
      showSaved('err');
    })
    .finally(() => {
      saving = null;
      if (saveAgain) {
        saveAgain = false;
        runSave();
      }
    });
}
function projectSettings() {
  const radio = (n) => document.querySelector(`input[name=${n}]:checked`).value;
  return {
    aspect: radio('iAspect'), fit: radio('iFit'), dur: radio('iDur'), per: $('#iPer').value,
    trans: transType, transDur: $('#iTransDur').value, bgVol: $('#iBgVol').value,
    loop: $('#iLoop').checked, vidSound: $('#iVidSound').checked, fade: $('#iFade').checked, kb: $('#iKb').checked,
  };
}
async function saveProject() {
  if (!imgs.list.length && !imgs.audio) {
    await idbClear();
    restorePending = false;
    return showSaved(null);
  }
  restorePending = false;
  $('#iRestore').hidden = true;
  showSaved('saving');
  const want = new Map();
  const skipped = [];
  let total = 0;
  const keep = (fid, f) => {
    if (want.has(fid)) return true;
    if (f.size > SAVE_MAX_FILE || total + f.size > SAVE_MAX_TOTAL) {
      skipped.push(f.name);
      return false;
    }
    total += f.size;
    want.set(fid, f);
    return true;
  };
  const items = imgs.list.map((it) => ({
    fid: it.fid, kind: it.kind, saved: keep(it.fid, it.file), name: it.file.name,
    dur: it.dur, trimStart: it.trimStart, trimEnd: it.trimEnd, imgDur: it.imgDur, text: it.text,
    look: it.look, rot: it.rot, kb: it.kb, speed: it.speed,
  }));
  let audio = null;
  if (imgs.audio) {
    imgs.audioFid ||= newFid();
    audio = { fid: imgs.audioFid, saved: keep(imgs.audioFid, imgs.audio), name: imgs.audio.name, dur: imgs.audioDur };
  }
  const have = new Set(await idbKeys('files'));
  for (const [fid, f] of want) {
    if (have.has(fid)) continue;
    try {
      await idbPut('files', fid, { blob: f, name: f.name, type: f.type });
    } catch (e) {
      // санах ой дүүрсэн: энэ файлыг алгасна
      console.warn('[autosave] файл хадгалагдсангүй', f.name, e);
      want.delete(fid);
      skipped.push(f.name);
      for (const x of items) if (x.fid === fid) x.saved = false;
      if (audio && audio.fid === fid) audio.saved = false;
    }
  }
  for (const k of have) if (!want.has(k)) await idbDel('files', k);
  await idbPut('meta', 'project', { v: 1, at: Date.now(), items, audio, settings: projectSettings() });
  showSaved(skipped.length ? skipped : 'ok');
}
function showSaved(st) {
  const el = $('#iSaved');
  el.hidden = !st;
  el.classList.toggle('err', Array.isArray(st) || st === 'err');
  if (st === 'saving') el.textContent = 'Хадгалж байна…';
  else if (st === 'ok') el.textContent = '✓ Энэ төхөөрөмж дээр автоматаар хадгалагдсан. Хуудсыг хаасан ч дараа нь үргэлжлүүлж болно.';
  else if (st === 'err') el.textContent = 'Автоматаар хадгалж чадсангүй (хөтөчийн санах ой хүрэлцэхгүй эсвэл нууц горим).';
  else if (Array.isArray(st)) el.textContent = `Хадгалагдсан, гэхдээ хэт том тул ${st.map((n) => `«${n}»`).join(', ')} хадгалагдаагүй. Дараа нь сэргээхэд дахин оруулах хэрэгтэй.`;
}
function whenText(ms) {
  const d = new Date(ms);
  const p2 = (n) => String(n).padStart(2, '0');
  const today = new Date().toDateString() === d.toDateString();
  return (today ? 'өнөөдөр' : `${d.getMonth() + 1}-р сарын ${d.getDate()}`) + `, ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
async function checkSavedProject() {
  if (!window.indexedDB) return;
  let pr;
  try {
    pr = await idbGet('meta', 'project');
  } catch {
    return;
  }
  if (!pr || !pr.items || (!pr.items.length && !pr.audio) || imgs.list.length) return;
  restorePending = true;
  const nI = pr.items.filter((x) => x.kind === 'image').length;
  const nV = pr.items.length - nI;
  const parts = [];
  if (nI) parts.push(`${nI} зураг`);
  if (nV) parts.push(`${nV} видео`);
  if (pr.audio) parts.push('арын дуу');
  $('#iRestoreInfo').textContent = `${parts.join(', ')} · ${whenText(pr.at)}. Шинээр эхлүүлбэл өмнөхийг дарж хадгална.`;
  $('#iRestore').hidden = false;
  if ($('#tab-image').hidden) toast('Өмнөх монтаж хадгалагдсан байна. «Зураг» хэсэгт орж үргэлжлүүлнэ үү.');
}
async function restoreProject() {
  const pr = await idbGet('meta', 'project');
  if (!pr) return;
  restoring = true;
  const missing = [];
  const fileOf = async (x) => {
    if (!x.saved) {
      missing.push(x.name);
      return null;
    }
    const r = await idbGet('files', x.fid);
    if (!r) {
      missing.push(x.name);
      return null;
    }
    return new File([r.blob], r.name, { type: r.type });
  };
  try {
    const st = pr.settings || {};
    const setRadio = (n, v) => {
      const r = document.querySelector(`input[name=${n}][value="${v}"]`);
      if (r) r.checked = true;
    };
    setRadio('iAspect', st.aspect);
    setRadio('iFit', st.fit);
    if (st.per) $('#iPer').value = st.per;
    if (st.trans && TRANS_NAMES[st.trans]) {
      transType = st.trans;
      $('#iTrans').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.t === st.trans));
    }
    if (st.transDur) {
      $('#iTransDur').value = st.transDur;
      $('#iTransDurV').textContent = (+st.transDur).toFixed(1) + ' сек';
    }
    if (st.bgVol) {
      $('#iBgVol').value = st.bgVol;
      $('#iBgVolV').textContent = st.bgVol + '%';
    }
    for (const [id, k] of [['#iLoop', 'loop'], ['#iVidSound', 'vidSound'], ['#iFade', 'fade'], ['#iKb', 'kb']]) {
      if (typeof st[k] === 'boolean') $(id).checked = st[k];
    }
    const items = [];
    for (const x of pr.items) {
      const f = await fileOf(x);
      if (!f) continue;
      items.push({
        kind: x.kind, file: f, fid: x.fid, url: URL.createObjectURL(f), dur: x.dur || 0, info: null,
        trimStart: x.trimStart || 0, trimEnd: x.trimEnd ?? null, imgDur: x.imgDur ?? null, text: x.text || null,
        look: x.look || null, rot: x.rot || 0, kb: x.kb ?? null, speed: x.speed || 1,
      });
    }
    imgs.list.push(...items);
    if (pr.audio) {
      const f = await fileOf(pr.audio);
      if (f) {
        imgs.audio = f;
        imgs.audioFid = pr.audio.fid;
        imgs.audioDur = pr.audio.dur || (await mediaDuration(f));
        $('#iAudioInfo').hidden = false;
        $('#iAudioName').textContent = f.name;
        $('#iAudioDur').textContent = imgs.audioDur ? '· ' + mmssText(imgs.audioDur) : '';
        $('#iAudioText').textContent = 'Өөр дуу сонгох';
        pvSetMusic();
      }
    }
    setRadio('iDur', st.dur);
    restorePending = false;
    $('#iRestore').hidden = true;
    showTab('image');
    renderImages();
    for (const it of items) if (it.kind === 'video' && !it.dur) loadItemDuration(it);
    if (missing.length) toast(`${missing.map((n) => `«${n}»`).join(', ')} хадгалагдаагүй байсан тул дахин оруулна уу.`, true);
    else toast('Өмнөх ажлаа үргэлжлүүлж байна.');
  } finally {
    restoring = false;
  }
  scheduleSave();
}
$('#iRestoreGo').addEventListener('click', () =>
  restoreProject().catch((e) => {
    restoring = false;
    toast('Сэргээж чадсангүй: ' + e.message, true);
  })
);
$('#iRestoreDrop').addEventListener('click', async () => {
  $('#iRestore').hidden = true;
  restorePending = false;
  try {
    await idbClear();
  } catch {}
  toast('Өмнөх ажлыг устгалаа.');
});
// тохиргооны аливаа өөрчлөлтийг хадгална (дараалал, засварын өөрчлөлт нь updateImageUI-гаар дамжина)
$('#iEditor').addEventListener('change', scheduleSave);
$('#iBgVol').addEventListener('change', scheduleSave);

/* ------------------------------------------------------------------ */
/* Файл чирж оруулах (компьютер)                                       */
/* ------------------------------------------------------------------ */
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.querySelectorAll('.hero:not([hidden])').forEach((h) => h.classList.add('drag'));
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.querySelectorAll('.hero').forEach((h) => h.classList.remove('drag'));
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.querySelectorAll('.hero').forEach((h) => h.classList.remove('drag'));
  const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
  if (!files.length) return;
  // «Зураг» таб нээлттэй бол зураг, видео бүгдийг монтаж руу; бусад үед зургийг монтаж руу
  if (!$('#tab-image').hidden) return addItems(files);
  const pics = files.filter(isImage);
  if (pics.length) return addItems(pics);
  const f = files[0];
  if (f.type.startsWith('audio/')) {
    showTab('audio');
    await loadAudioBlob(f, f.name);
  } else if (f.type.startsWith('video/') || /\.(mkv|mov|mp4|webm|avi)$/i.test(f.name)) {
    // дуу засагч дээр байвал видеоны дууг, эс бөгөөс видеог нээнэ
    if (!$('#tab-audio').hidden) await loadAudioBlob(f, f.name);
    else loadVideo(f);
  } else {
    toast('Видео, зураг эсвэл дууны файл оруулна уу.', true);
  }
});

updateAudioView();
updateAudioUI();
checkSavedProject();
