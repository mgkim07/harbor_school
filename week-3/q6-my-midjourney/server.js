// ── Module imports ───────────────────────────
const express = require('express');
const path = require('path');
const fs = require('fs/promises');

// ── Config ───────────────────────────────────
// 로컬: 저장소 맨 위 .env 에서 fal_API_KEY 를 읽는다. Vercel: 대시보드 환경변수로 넣는다.
try { process.loadEnvFile(path.join(__dirname, '..', '..', '.env')); } catch { /* .env 없으면 환경변수만 사용 */ }

const app = express();
const PORT = process.env.PORT || 3000;
const FAL_KEY = (process.env.fal_API_KEY || '').trim(); // 키는 서버에서만 쓰고 화면으로 보내지 않는다
const FAL_ENDPOINT = 'https://fal.run/bytedance/seedream/v5.5/text-to-image'; // 한국어 프롬프트도 알아듣는다
const MAX_PROMPT = 1000;
const IMAGES_DIR = path.join(__dirname, 'images'); // 만든 그림 파일이 쌓이는 곳 (/images/파일이름 으로 바로 보인다)

// ── In-memory store ──────────────────────────
// shortcut: 재시작(Vercel은 콜드 스타트)마다 비워진다, 오래 보관하려면 DB로 옮길 것
let gallery = [];
let nextId = 1;

// ── Middleware ───────────────────────────────
app.use(express.json());
app.use(express.static(__dirname, { index: 'index.html', dotfiles: 'ignore' }));

// ── API routes ───────────────────────────────
app.get('/api/gallery', (_req, res) => {
  res.json({ success: true, data: gallery });
});

// 다운로드: images 폴더에 저장된 파일을 내려준다. 저장 못 한 그림(fal 주소)은 서버가 받아서 내려준다
app.get('/api/images/:id/download', async (req, res) => {
  const image = gallery.find((img) => img.id === Number(req.params.id)); // 갤러리에 있는 그림만
  if (!image) return res.status(404).json({ success: false, message: '그림을 찾지 못했어요.' });
  if (image.file) return res.download(path.join(IMAGES_DIR, image.file), image.file);
  try {
    const r = await fetch(image.url, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) return res.status(502).json({ success: false, message: '그림 파일을 받아 오지 못했어요.' });
    res.set({
      'Content-Type': r.headers.get('content-type') || 'image/jpeg',
      'Content-Disposition': `attachment; filename="sanaijourney-${image.id}.jpg"`,
    });
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (err) {
    console.error(err);
    res.status(504).json({ success: false, message: '그림 파일을 받아 오는 데 너무 오래 걸렸어요.' });
  }
});

app.post('/api/imagine', async (req, res) => {
  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  if (!prompt) return res.status(400).json({ success: false, message: '무엇을 그릴지 적어 주세요.' });
  if (prompt.length > MAX_PROMPT) return res.status(400).json({ success: false, message: `프롬프트는 ${MAX_PROMPT}자까지예요.` });
  if (!FAL_KEY) return res.status(500).json({ success: false, message: '서버에 fal_API_KEY가 설정되지 않았어요.' });

  try {
    const r = await fetch(FAL_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Key ${FAL_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        image_size: { width: 1024, height: 1024 },
        num_images: 1,
        output_format: 'jpeg',
        watermark: false,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) {
      const detail = await r.text();
      console.error('fal 오류', r.status, detail.slice(0, 300));
      if (detail.includes('content_policy_violation')) {
        return res.status(422).json({ success: false, message: '그림 서버의 내용 검사에 걸렸어요. 오해받을 만한 표현을 바꿔서 다시 시도해 주세요.' });
      }
      return res.status(502).json({ success: false, message: '그림 서버가 응답하지 않아요. 잠시 후 다시 시도해 주세요.' });
    }
    const url = (await r.json()).images?.[0]?.url;
    if (!url) return res.status(502).json({ success: false, message: '그림을 받지 못했어요.' });

    const id = nextId++;
    const saved = await saveImage(url);
    const image = { id, prompt, url: saved ? `/images/${saved}` : url, file: saved, createdAt: new Date().toISOString() };
    gallery.unshift(image); // 최신 그림이 맨 앞
    res.status(201).json({ success: true, data: image });
  } catch (err) {
    console.error(err);
    res.status(504).json({ success: false, message: '그림을 그리는 데 너무 오래 걸렸어요. 다시 시도해 주세요.' });
  }
});

// fal 주소의 그림을 받아 images 폴더에 저장하고 파일 이름을 돌려준다
// 실패하면(예: 쓰기 금지인 Vercel) null — 그때는 fal 주소를 그대로 쓴다
async function saveImage(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`그림 받기 실패 ${r.status}`);
    const file = `sanaijourney-${Date.now()}.jpg`; // 시간으로 이름을 지어 서버를 다시 켜도 덮어쓰지 않는다
    await fs.mkdir(IMAGES_DIR, { recursive: true });
    await fs.writeFile(path.join(IMAGES_DIR, file), Buffer.from(await r.arrayBuffer()));
    return file;
  } catch (err) {
    console.error('그림 파일 저장 실패', err.message);
    return null;
  }
}

// ── SPA fallback (Express 5 문법) ─────────────
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ── Error handler ────────────────────────────
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ success: false, message: 'Internal server error' });
});

// ── Startup & export ─────────────────────────
if (require.main === module) {
  // Express 5는 포트 충돌 같은 에러를 throw하지 않고 콜백으로 넘긴다
  app.listen(PORT, (err) => {
    if (err) {
      console.error(err.code === 'EADDRINUSE' ? `${PORT}번 포트를 이미 다른 프로그램이 쓰고 있어요. 예: PORT=${Number(PORT) + 1} node server.js` : err);
      process.exit(1);
    }
    console.log(`사나이저니 서버: http://localhost:${PORT}`);
  });
}
module.exports = app;
