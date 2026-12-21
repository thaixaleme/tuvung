// Giọng AI Kokoro chạy ở luồng riêng (Web Worker) để app không bị "đứng" trong lúc tạo giọng.
// Nhận lệnh từ index.html:
//   {type:'load', model}                    → nạp thư viện + mô hình, báo % tải ('progress'), xong báo 'ready' hoặc 'error'
//   {type:'gen', id, text, voice, speed}    → tạo giọng, trả về {type:'audio', id, sr, pcm (Int16Array)} hoặc {type:'audio', id, error}
// Các câu được tạo lần lượt từng câu một (mô hình không chạy song song).
import { KokoroTTS } from 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';

let tts = null;
let queue = Promise.resolve();

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'load') {
    if (tts) { self.postMessage({ type: 'ready' }); return; }
    KokoroTTS.from_pretrained(m.model, {
      dtype: 'q8', device: 'wasm',
      progress_callback: p => self.postMessage({ type: 'progress', file: p.file, status: p.status, loaded: p.loaded, total: p.total })
    }).then(t => { tts = t; self.postMessage({ type: 'ready' }); })
      .catch(err => self.postMessage({ type: 'error', msg: String((err && err.message) || err) }));
  } else if (m.type === 'gen') {
    queue = queue.then(async () => {
      try {
        const out = await tts.generate(m.text, { voice: m.voice, speed: m.speed });
        const f = out.audio, pcm = new Int16Array(f.length);
        for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-1, Math.min(1, f[i])) * 32767;
        self.postMessage({ type: 'audio', id: m.id, sr: out.sampling_rate, pcm }, [pcm.buffer]);
      } catch (err) {
        self.postMessage({ type: 'audio', id: m.id, error: String((err && err.message) || err) });
      }
    });
  }
};
