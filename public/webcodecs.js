'use strict';
/* ------------------------------------------------------------------ */
/* Хурдан кодлолт: хөтөчийн WebCodecs (төхөөрөмжийн видео кодлогч)      */
/* Mediabunny (MPL-2.0) сангаар файл уншиж, бичнэ.                      */
/* Хөтөч эсвэл кодек дэмжихгүй бол дуудагч нь ffmpeg.wasm руу буцна.    */
/* (app.js-ийн cancelled, setBar, $, drawComposite… зэргийг ашиглана)   */
/* ------------------------------------------------------------------ */

let mbPromise = null;
const getMB = () => (mbPromise ||= import('./vendor/mediabunny.min.js'));
const HAS_WC = typeof VideoEncoder === 'function' && typeof VideoDecoder === 'function';
const FALLBACK = Symbol('fallback');

class NoWC extends Error {}

const AAC_CFG = { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 };
let aacExt = null;
/** Хөтөч AAC кодлож чадахгүй бол (Firefox, хуучин Safari) Mediabunny-ийн WASM AAC кодлогчийг ачаална (~1MB). */
async function ensureAac(M) {
  if (await M.canEncodeAudio('aac', AAC_CFG)) return true;
  try {
    aacExt ||= import('./vendor/mediabunny-aac-encoder.min.js').then((m) => m.registerAacEncoder());
    await aacExt;
  } catch (e) {
    console.warn('[webcodecs] AAC кодлогч ачаалж чадсангүй:', e);
    aacExt = null;
    return false;
  }
  return M.canEncodeAudio('aac', AAC_CFG);
}

/**
 * Дууны өндөр нам (pitch) өөрчлөхгүйгээр хурдасгах/удаашруулах (WSOLA).
 * speed > 1 бол богиносно. Ярианд сайн, хөгжимд бага зэрэг өнгө өөрчлөгдөж болно.
 */
function timeStretch(buf, speed) {
  if (Math.abs(speed - 1) < 1e-3) return buf;
  const N = 2048;
  const HS = N / 2; // гаралтын алхам
  const TOL = 480; // хамгийн сайн давхцлыг хайх хүрээ
  const nch = buf.numberOfChannels;
  const inLen = buf.length;
  const outLen = Math.max(1, Math.round(inLen / speed));
  const ins = [];
  for (let c = 0; c < nch; c++) ins.push(buf.getChannelData(c));
  const out = new AudioBuffer({ numberOfChannels: nch, length: outLen, sampleRate: buf.sampleRate });
  if (inLen < N * 2) return out; // хэт богино: чимээгүй
  const outs = [];
  for (let c = 0; c < nch; c++) outs.push(new Float32Array(outLen + N));
  const norm = new Float32Array(outLen + N);
  const win = new Float32Array(N);
  for (let n = 0; n < N; n++) win[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N);
  // давхцлыг хайхад моно, 4 дахин сийрэг дээж
  const mono = new Float32Array(inLen);
  for (let c = 0; c < nch; c++) for (let n = 0; n < inLen; n++) mono[n] += ins[c][n];
  const maxPos = inLen - N;
  let prev = 0;
  for (let k = 0; k * HS < outLen; k++) {
    let pos = 0;
    if (k > 0) {
      const nominal = Math.round(k * HS * speed);
      const nat = Math.min(maxPos, prev + HS); // өмнөх хэсгийн үргэлжлэл
      const lo = Math.max(0, nominal - TOL);
      const hi = Math.min(maxPos, nominal + TOL);
      if (lo > hi) break;
      let best = -Infinity;
      pos = Math.min(hi, Math.max(lo, nominal));
      for (let q = lo; q <= hi; q += 2) {
        let sum = 0;
        for (let n = 0; n < N; n += 4) sum += mono[q + n] * mono[nat + n];
        if (sum > best) { best = sum; pos = q; }
      }
    }
    const o = k * HS;
    for (let c = 0; c < nch; c++) {
      const src = ins[c];
      const dst = outs[c];
      for (let n = 0; n < N; n++) dst[o + n] += src[pos + n] * win[n];
    }
    for (let n = 0; n < N; n++) norm[o + n] += win[n];
    prev = pos;
  }
  for (let c = 0; c < nch; c++) {
    const d = outs[c];
    for (let n = 0; n < outLen; n++) d[n] = norm[n] > 0.05 ? d[n] / norm[n] : d[n];
    out.copyToChannel(d.subarray(0, outLen), c);
  }
  return out;
}
const CANCELLED = 'cancelled';
// Одоогийн ажилд холбосон шалгагч: цуцалсан эсвэл шинэ ажил эхэлсэн бол зогсооно
function jobCheck() {
  const job = busyJob;
  return () => {
    if (cancelled || busyJob !== job) throw new Error(CANCELLED);
  };
}

/** fn-ийг WebCodecs-ээр оролдоно; дэмжихгүй эсвэл алдаа гарвал FALLBACK буцаана (цуцалсан бол шидэнэ). */
async function tryWC(fn) {
  if (!HAS_WC) return FALLBACK;
  try {
    return await fn();
  } catch (e) {
    if (cancelled || (e && e.message === CANCELLED)) throw e;
    console.warn('[webcodecs] ffmpeg руу шилжлээ:', e);
    return FALLBACK;
  }
}

/** Явцын мөр: «… 42% · ~1 мин үлдлээ» */
function wcProgress(base) {
  const t0 = performance.now();
  let last = 0;
  return (p) => {
    const now = performance.now();
    if (now - last < 200 && p < 1) return;
    last = now;
    setBar(p);
    const el = (now - t0) / 1000;
    let s = `${base} ${Math.floor(p * 100)}%`;
    if (p > 0.03 && el > 3) {
      const left = (el * (1 - p)) / p;
      s += ' · ~' + (left < 60 ? `${Math.max(1, Math.ceil(left))} сек` : `${Math.ceil(left / 60)} мин`) + ' үлдлээ';
    }
    $('#busyLabel').textContent = s;
  };
}

/**
 * Хэдэн GB ч байж болох гаралтыг нэг том ArrayBuffer-т биш, Blob хэсгүүдэд хадгалдаг Target.
 * MP4-ийн толгойг (mdat хэмжээ) төгсгөлд нь буцаж засдаг тул хэсгийг байранд нь шинэчилнэ.
 */
function blobTarget(M) {
  const parts = []; // { pos, len, d: Uint8Array | Blob }
  let end = 0;
  const patch = (part, at, bytes) => {
    if (part.d instanceof Uint8Array) {
      part.d.set(bytes, at);
    } else {
      part.d = new Blob([part.d.slice(0, at), bytes, part.d.slice(at + bytes.length)]);
    }
  };
  const ws = new WritableStream({
    write({ data, position }) {
      let pos = position;
      let bytes = data;
      // өмнө бичсэн хэсгийг засах
      for (const part of parts) {
        if (!bytes.length) break;
        if (pos >= part.pos + part.len || pos + bytes.length <= part.pos) continue;
        const at = pos - part.pos;
        const n = Math.min(bytes.length, part.len - at);
        patch(part, at, bytes.subarray(0, n));
        pos += n;
        bytes = bytes.subarray(n);
      }
      if (!bytes.length) return;
      if (pos > end) {
        parts.push({ pos: end, len: pos - end, d: new Uint8Array(pos - end) });
        end = pos;
      }
      // эхний хэсгүүдийг (толгой) санах ойд, бусдыг Blob болгож хадгална
      parts.push({ pos: end, len: bytes.length, d: parts.length < 2 ? bytes.slice() : new Blob([bytes]) });
      end += bytes.length;
    },
  });
  return {
    target: new M.StreamTarget(ws, { chunked: true, chunkSize: 8 * 1048576 }),
    blob: (type) => new Blob(parts.map((p) => p.d), { type }),
  };
}

/**
 * Видеоны [a, b] хэсгүүдийг дараалуулан нэг MP4 (H.264) болгоно — «Яг секундээр».
 * Дүрсийг дахин кодлоно, дууг аль болох хуулна (AAC/Opus/MP3), эс бөгөөс AAC болгоно.
 */
async function wcCut(file, ranges) {
  const checkCancel = jobCheck();
  const M = await getMB();
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  let output = null;
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt || !(await vt.canDecode())) throw new NoWC('video decode');
    const at = await input.getPrimaryAudioTrack();
    const w = await vt.getCodedWidth();
    const h = await vt.getCodedHeight();
    // эх бичлэгийн битрейтээс бага зэрэг өндөр (чанар алдагдахгүй), гэхдээ хэт өндөр биш
    let src = 0;
    try { src = (await vt.computePacketStats(300)).averageBitrate || 0; } catch {}
    const bitrate = Math.round(clamp(Math.max(src * 1.3, w * h * 1.2), 5e5, 4e7));
    if (!(await M.canEncodeVideo('avc', { width: w, height: h, bitrate }))) throw new NoWC('avc encode');

    const format = new M.Mp4OutputFormat({ fastStart: false });
    let aMode = null;
    if (at) {
      const codec = await at.getCodec();
      if (codec && format.getSupportedAudioCodecs().includes(codec)) aMode = 'copy';
      else if ((await at.canDecode()) && (await ensureAac(M))) aMode = 'aac';
      else throw new NoWC('audio');
    }

    const sink = blobTarget(M);
    output = new M.Output({ format, target: sink.target });
    const vsrc = new M.VideoSampleSource({ codec: 'avc', bitrate, keyFrameInterval: 2, sizeChangeBehavior: 'contain' });
    // эргүүлсэн (утасны босоо) бичлэгийн эргэлтийг метадатаар хадгална
    output.addVideoTrack(vsrc, { rotation: await vt.getRotation() });
    let asrc = null;
    if (aMode === 'copy') asrc = new M.EncodedAudioPacketSource(await at.getCodec());
    if (aMode === 'aac') asrc = new M.AudioSampleSource({ codec: 'aac', bitrate: 192000 });
    if (asrc) output.addAudioTrack(asrc);
    await output.start();

    // дууны хэсгүүдийг шинэ цагийн хамт дарааллаар нь гаргана
    async function* audioItems() {
      let off = 0;
      let meta = { decoderConfig: await at.getDecoderConfig() };
      for (const [a, b] of ranges) {
        if (aMode === 'copy') {
          const ps = new M.EncodedPacketSink(at);
          const first = await ps.getPacket(a);
          for await (const pk of ps.packets(first || undefined)) {
            if (pk.timestamp >= b) break;
            if (pk.timestamp < a - 1e-4) continue;
            const t = off + pk.timestamp - a;
            const m = meta;
            meta = undefined;
            yield { t, add: () => asrc.add(pk.clone({ timestamp: t }), m) };
          }
        } else {
          const ss = new M.AudioSampleSink(at);
          for await (const s of ss.samples(a, b)) {
            if (s.timestamp < a - 1e-3) { s.close(); continue; }
            const t = off + s.timestamp - a;
            s.setTimestamp(t);
            yield { t, add: async () => { await asrc.add(s); s.close(); } };
          }
        }
        off += b - a;
      }
    }
    const aIt = asrc ? audioItems() : null;
    let aNext = aIt ? (await aIt.next()).value : null;
    const pumpAudio = async (upto) => {
      while (aNext && aNext.t <= upto) {
        await aNext.add();
        aNext = (await aIt.next()).value;
      }
    };

    const total = ranges.reduce((s, [a, b]) => s + (b - a), 0);
    const prog = wcProgress('Видео үүсгэж байна…');
    const vs = new M.VideoSampleSink(vt);
    let off = 0;
    let lastT = -1;
    for (const [a, b] of ranges) {
      for await (const s of vs.samples(a, b)) {
        try { checkCancel(); } catch (e) { s.close(); throw e; }
        const t = off + Math.max(0, s.timestamp - a);
        if (t <= lastT) { s.close(); continue; }
        lastT = t;
        s.setTimestamp(t);
        await pumpAudio(t + 0.5);
        await vsrc.add(s);
        s.close();
        prog(Math.min(0.999, t / total));
      }
      off += b - a;
    }
    checkCancel();
    await pumpAudio(Infinity);
    vsrc.close();
    if (asrc) asrc.close();
    $('#busyLabel').textContent = 'Дуусгаж байна…';
    await output.finalize();
    output = null;
    return sink.blob('video/mp4');
  } finally {
    if (output) { try { await output.cancel(); } catch {} }
    try { input.dispose(); } catch {}
  }
}

/** Дууны замын [from, to] хэсгийг нэг AudioBuffer болгож задална. */
async function decodeTrackRange(M, ctx, track, from, to, checkCancel) {
  const sr = await track.getSampleRate();
  const ch = Math.min(2, await track.getNumberOfChannels());
  const out = ctx.createBuffer(ch, Math.max(1, Math.ceil((to - from) * sr)), sr);
  const sink = new M.AudioBufferSink(track);
  for await (const { buffer, timestamp } of sink.buffers(from, to)) {
    checkCancel();
    let off = Math.round((timestamp - from) * sr);
    let skip = 0;
    if (off < 0) { skip = -off; off = 0; }
    const n = Math.min(buffer.length - skip, out.length - off);
    if (n <= 0) continue;
    for (let c = 0; c < ch; c++) {
      out.getChannelData(c).set(buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)).subarray(skip, skip + n), off);
    }
  }
  return out;
}

/** Видео бичлэгийн кадрыг дарааллаар нь (цаг өсөх чиглэлд) уншина. */
function frameReader(M, track, from, to) {
  const sink = new M.CanvasSink(track);
  let it = null;
  let cur = null;
  let nxt = null;
  const pull = async () => {
    const r = await it.next();
    return r.done ? null : r.value;
  };
  return {
    async at(t) {
      if (!it) {
        it = sink.canvases(from, to);
        cur = await pull();
        nxt = cur && (await pull());
      }
      while (nxt && nxt.timestamp <= t + 1e-4) {
        cur = nxt;
        nxt = await pull();
      }
      return cur ? cur.canvas : null;
    },
    async close() {
      if (it) { try { await it.return(); } catch {} }
      it = null;
      cur = nxt = null;
    },
  };
}

/**
 * Монтажийг canvas дээр кадр кадраар зурж (урьдчилж тоглуулагчтай яг ижил) WebCodecs-ээр кодлоно.
 * o: { list, plan, W, H, fit, tType, audio, audioDur, keepVid, bgVol, loop, fade, fps }
 */
async function wcMontage(o) {
  const checkCancel = jobCheck();
  const M = await getMB();
  const { list, plan, W, H, fit, tType, fps } = o;
  const { lens, trans, starts, total } = plan;
  const vBitrate = Math.round(W * H * 4); // 1080p ≈ 8 Mbps
  if (!(await M.canEncodeVideo('avc', { width: W, height: H, bitrate: vBitrate }))) throw new NoWC('avc encode');
  const inputs = [];
  const open = (file) => {
    const inp = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    inputs.push(inp);
    return inp;
  };
  const readers = list.map(() => null);
  let output = null;
  try {
    $('#busyLabel').textContent = 'Бэлтгэж байна…';
    setBar(null);
    // 1) видео бичлэгүүдийг нээж, задалж чадах эсэхийг шалгана
    const vtr = list.map(() => null);
    const atr = list.map(() => null);
    for (let i = 0; i < list.length; i++) {
      if (list[i].kind !== 'video') continue;
      const inp = open(list[i].file);
      const vt = await inp.getPrimaryVideoTrack();
      if (!vt || !(await vt.canDecode())) throw new NoWC('clip decode');
      vtr[i] = vt;
      if (o.keepVid) {
        const at = await inp.getPrimaryAudioTrack();
        if (at) {
          if (!(await at.canDecode())) throw new NoWC('clip audio');
          atr[i] = at;
        }
      }
    }
    let music = null;
    if (o.audio) {
      music = await open(o.audio).getPrimaryAudioTrack();
      if (!music || !(await music.canDecode())) throw new NoWC('music');
    }
    const hasAudio = !!(music || atr.some(Boolean));
    if (hasAudio && !(await ensureAac(M))) throw new NoWC('aac');

    // 2) зураг бүрийг (шүүлтүүр, эргүүлэлттэй нь) бүтэн хэмжээгээр нэг удаа зурна; текстийг тусад нь
    const preps = [];
    for (let i = 0; i < list.length; i++) {
      checkCancel();
      $('#busyLabel').textContent = `Бэлтгэж байна… (${i + 1}/${list.length})`;
      preps.push(await prepItem(list[i], i, W, H, fit));
    }

    // 3) дууг Web Audio-гоор холино: арын дуу + бичлэг бүрийн өөрийн дуу (байрлалд нь)
    const SR = 48000;
    let mix = null;
    if (hasAudio) {
      $('#busyLabel').textContent = 'Дууг бэлтгэж байна…';
      const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(total * SR)), SR);
      const master = oc.createGain();
      master.connect(oc.destination);
      if (o.fade) {
        master.gain.setValueAtTime(1, total - 2);
        master.gain.linearRampToValueAtTime(0, total);
      }
      if (music) {
        const buf = await decodeTrackRange(M, oc, music, 0, Math.min(o.audioDur || total, total), checkCancel);
        const s = oc.createBufferSource();
        s.buffer = buf;
        s.loop = o.loop;
        const g = oc.createGain();
        g.gain.value = o.bgVol;
        s.connect(g).connect(master);
        s.start(0);
      }
      for (let i = 0; i < list.length; i++) {
        if (!atr[i]) continue;
        const ts = list[i].trimStart || 0;
        const sp = itemSpeed(list[i]);
        let buf = await decodeTrackRange(M, oc, atr[i], ts, ts + lens[i] * sp, checkCancel);
        if (sp !== 1) {
          $('#busyLabel').textContent = 'Дууны хурдыг өөрчилж байна…';
          await new Promise((r) => setTimeout(r));
          buf = timeStretch(buf, sp);
        }
        checkCancel();
        const s = oc.createBufferSource();
        s.buffer = buf;
        s.connect(master);
        s.start(starts[i]);
      }
      checkCancel();
      mix = await oc.startRendering();
    }

    // 4) кадр бүрийг зурж кодлоно
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const g = cv.getContext('2d', { alpha: false });
    const target = new M.BufferTarget();
    output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const vsrc = new M.CanvasSource(cv, { codec: 'avc', bitrate: vBitrate, keyFrameInterval: 2 });
    output.addVideoTrack(vsrc, { frameRate: fps });
    let asrc = null;
    if (mix) {
      asrc = new M.AudioBufferSource({ codec: 'aac', bitrate: 192000 });
      output.addAudioTrack(asrc);
    }
    await output.start();

    let aFed = 0;
    const feedAudio = async (upto) => {
      while (mix && aFed < total && aFed < upto) {
        const s0 = Math.round(aFed * SR);
        const s1 = Math.min(mix.length, Math.round((aFed + 1) * SR));
        if (s1 <= s0) break;
        const b = new AudioBuffer({ numberOfChannels: 2, length: s1 - s0, sampleRate: SR });
        for (let c = 0; c < 2; c++) b.copyToChannel(mix.getChannelData(c).subarray(s0, s1), c);
        await asrc.add(b);
        aFed = s1 / SR;
      }
    };
    const frameOf = async (i, local) => {
      if (list[i].kind !== 'video') return null;
      const ts = list[i].trimStart || 0;
      const sp = itemSpeed(list[i]);
      if (!readers[i]) readers[i] = frameReader(M, vtr[i], ts, ts + (lens[i] + 0.5) * sp);
      return readers[i].at(ts + local * sp);
    };
    const paint = (gg, i, frame, local) => paintItem(gg, W, H, list[i], preps[i], frame, local / lens[i], fit);

    const N = Math.max(1, Math.round(total * fps));
    const prog = wcProgress('Видео үүсгэж байна…');
    for (let k = 0; k < N; k++) {
      checkCancel();
      const t = k / fps;
      const i = pvIndexAt(plan, t);
      const local = t - starts[i];
      const Tp = i > 0 ? trans[i - 1] : 0;
      if (Tp > 0 && local < Tp) {
        const fA = await frameOf(i - 1, local + lens[i - 1] - Tp);
        const fB = await frameOf(i, local);
        const lA = local + lens[i - 1] - Tp;
        drawBlend(g, W, H, tType, (gg) => paint(gg, i - 1, fA, lA), (gg) => paint(gg, i, fB, local), local / Tp);
      } else {
        paint(g, i, await frameOf(i, local), local);
      }
      // дууссан бичлэгийн задлагчийг хаана
      for (let j = 0; j < i; j++) {
        if (readers[j] && starts[j] + lens[j] <= t) {
          await readers[j].close();
          readers[j] = false;
        }
      }
      await feedAudio(t + 1);
      await vsrc.add(t, 1 / fps);
      prog(Math.min(0.999, (k + 1) / N));
    }
    await feedAudio(Infinity);
    vsrc.close();
    if (asrc) asrc.close();
    $('#busyLabel').textContent = 'Дуусгаж байна…';
    await output.finalize();
    output = null;
    return new Uint8Array(target.buffer);
  } finally {
    for (const r of readers) if (r) await r.close();
    if (output) { try { await output.cancel(); } catch {} }
    for (const inp of inputs) { try { inp.dispose(); } catch {} }
  }
}
