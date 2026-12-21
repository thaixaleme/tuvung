// Giọng AI tiếng Việt (Piper, giọng vi_VN-vais1000-medium) chạy ở luồng riêng (Web Worker) — dùng cho Pocket ở Listen.
// Phiên âm: piper_phonemize (espeak-ng, bản wasm). Mô hình: onnxruntime-web.
// Mô hình (~60 MB) và dữ liệu phiên âm (~16 MB) chỉ tải lần đầu, lưu trong Cache Storage 'myel-piper-v1' để lần sau dùng offline.
// Nhận: {type:'load'} | {type:'gen', id, text, speed}
// Gửi:  {type:'progress', loaded, total} | {type:'ready'} | {type:'error', msg} | {type:'audio', id, sr, pcm (Int16Array)} / {type:'audio', id, error}
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/esm/ort.wasm.min.js';
import { createPiperPhonemize } from 'https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/dist/piper-DeOu3H9E.js';

const HF = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/vi/vi_VN/vais1000/medium/vi_VN-vais1000-medium.onnx';
const PH = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const CACHE = 'myel-piper-v1';

let sess = null, cfg = null, phData = null, phWasm = null, loading = null, queue = Promise.resolve();

// Lấy file: có trong Cache Storage thì lấy ra, chưa có thì tải (báo % qua onProg) rồi lưu lại
async function getFile(url, onProg) {
  const c = await caches.open(CACHE);
  const hit = await c.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const r = await fetch(url);
  if (!r.ok) throw new Error('download failed (' + r.status + ')');
  const total = +(r.headers.get('Content-Length') || 0), parts = [];
  let got = 0;
  const rd = r.body.getReader();
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (onProg) onProg(got, total);
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  try { await c.put(url, new Response(buf)); } catch (e) { /* hết dung lượng: lần sau tải lại */ }
  return buf;
}

async function load() {
  // % tải chung cho 3 file lớn (mô hình, dữ liệu phiên âm, wasm phiên âm)
  const prog = {}, sizes = { m: 63e6, d: 16e6, w: 0.6e6 };
  const step = k => (got, total) => {
    prog[k] = [got, total || sizes[k]];
    const v = Object.values(prog);
    self.postMessage({ type: 'progress', loaded: v.reduce((s, x) => s + x[0], 0), total: Object.keys(sizes).reduce((s, x) => s + (prog[x] ? prog[x][1] : sizes[x]), 0) });
  };
  const [model, json, data, wasm] = await Promise.all([
    getFile(HF, step('m')), getFile(HF + '.json'), getFile(PH + '.data', step('d')), getFile(PH + '.wasm', step('w'))]);
  cfg = JSON.parse(new TextDecoder().decode(json));
  phData = data; phWasm = wasm;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
  sess = await ort.InferenceSession.create(model);
}

// Câu → dãy mã phiên âm (mỗi lần tạo bộ phiên âm mới: bản wasm này chỉ chạy được 1 lần)
function phonemize(text) {
  return new Promise((res, rej) => {
    let got = false;
    createPiperPhonemize({
      print: l => { if (!got) { got = true; res(JSON.parse(l).phoneme_ids); } },
      printErr: l => { if (!got) { got = true; rej(new Error(l)); } },
      locateFile: f => f.endsWith('.wasm') ? PH + '.wasm' : f.endsWith('.data') ? PH + '.data' : f,
      instantiateWasm: (imports, cb) => { WebAssembly.instantiate(phWasm, imports).then(r => cb(r.instance)); return {}; },
      getPreloadedPackage: () => phData.buffer.slice(0)
    }).then(m => m.callMain(['-l', cfg.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']))
      .catch(e => { if (!got) { got = true; rej(e); } });
  });
}

async function gen(text, speed) {
  const ids = await phonemize(text);
  const inf = cfg.inference;
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale, inf.length_scale / (speed || 1), inf.noise_w]), [3])
  };
  const out = (await sess.run(feeds)).output.data;
  const pcm = new Int16Array(out.length);
  for (let i = 0; i < out.length; i++) pcm[i] = Math.max(-1, Math.min(1, out[i])) * 32767;
  return { sr: cfg.audio.sample_rate, pcm };
}

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'load') {
    loading = loading || load();
    loading.then(() => self.postMessage({ type: 'ready' }),
      err => { loading = null; self.postMessage({ type: 'error', msg: String((err && err.message) || err) }); });
  } else if (m.type === 'gen') {
    queue = queue.then(async () => {
      try {
        const a = await gen(m.text, m.speed);
        self.postMessage({ type: 'audio', id: m.id, sr: a.sr, pcm: a.pcm }, [a.pcm.buffer]);
      } catch (err) {
        self.postMessage({ type: 'audio', id: m.id, error: String((err && err.message) || err) });
      }
    });
  }
};
