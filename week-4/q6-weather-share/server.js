// ── Module imports ───────────────────────────
const express = require('express');
const path = require('path');
const fs = require('fs');

// ── App init & config ────────────────────────
const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = (process.env.OPENWEATHER_API_KEY || '').trim();
const OWM_BASE = 'https://api.openweathermap.org/data/2.5';
const CACHE_TTL_MS = 10 * 60 * 1000; // OpenWeatherMap 데이터 갱신 주기(약 10분)에 맞춤

// 클라이언트의 CITIES id와 같은 키를 사용한다
const CITIES = {
  dongtan:   { name: '동탄', region: '경기도 화성시', lat: 37.2005, lon: 127.0958 },
  seoul:     { name: '서울', region: '서울특별시',     lat: 37.5665, lon: 126.9780 },
  incheon:   { name: '인천', region: '인천광역시',     lat: 37.4563, lon: 126.7052 },
  gangneung: { name: '강릉', region: '강원특별자치도', lat: 37.7519, lon: 128.8761 },
  daejeon:   { name: '대전', region: '대전광역시',     lat: 36.3504, lon: 127.3845 },
  daegu:     { name: '대구', region: '대구광역시',     lat: 35.8714, lon: 128.6014 },
  gwangju:   { name: '광주', region: '광주광역시',     lat: 35.1595, lon: 126.8526 },
  busan:     { name: '부산', region: '부산광역시',     lat: 35.1796, lon: 129.0756 },
  jeju:      { name: '제주', region: '제주특별자치도', lat: 33.4996, lon: 126.5312 },
};

// ── In-memory data stores ────────────────────
const cache = new Map(); // cityId -> { at, data }

// ── Helpers ──────────────────────────────────
// OpenWeatherMap 날씨 코드 → 클라이언트 condition 키 (clear | partly | cloudy | rain | snow)
function toCondition(id) {
  if (id >= 200 && id < 600) return 'rain';   // 뇌우·이슬비·비
  if (id >= 600 && id < 700) return 'snow';
  if (id >= 700 && id < 800) return 'cloudy'; // 안개·황사 등
  if (id === 800) return 'clear';
  if (id <= 802) return 'partly';
  return 'cloudy';
}

// 도시 현지 시각(OWM timezone 오프셋 적용). 반환값은 getUTC*로 읽는다
const localDate = (unixSec, tzSec) => new Date((unixSec + tzSec) * 1000);
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const hhmm = (d) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
const round = (n) => Math.round(n);

class UpstreamError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function owm(endpoint, { lat, lon }) {
  const url = `${OWM_BASE}/${endpoint}?lat=${lat}&lon=${lon}&units=metric&lang=kr&appid=${API_KEY}`;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  } catch {
    throw new UpstreamError(504, '날씨 서버 응답이 늦어요. 잠시 후 다시 시도해 주세요.');
  }
  if (res.status === 401) throw new UpstreamError(502, 'OpenWeatherMap API 키가 유효하지 않아요.');
  if (res.status === 429) throw new UpstreamError(503, '요청 한도를 초과했어요. 잠시 후 다시 시도해 주세요.');
  if (!res.ok) throw new UpstreamError(502, `날씨 서버 오류 (${res.status})`);
  return res.json();
}

// 오늘 최고·최저. OpenWeatherMap 무료 예보는 '앞으로'만 줘서 저녁이면 낮 최고기온이 빠진다 → 키가 필요 없는 Open-Meteo로 하루 전체 값을 받는다
async function todayRange({ lat, lon }) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const { daily } = await res.json();
  const range = { date: daily.time[0], hi: daily.temperature_2m_max[0], lo: daily.temperature_2m_min[0] };
  if (!Number.isFinite(range.hi) || !Number.isFinite(range.lo)) throw new Error('Open-Meteo 응답에 기온이 없음');
  return range;
}

// ── 오늘 뭐 입지? ─────────────────────────────
// 내옷장.md 표에서 기온에 맞는 옷을 고른다. 경계는 '이상 ~ 미만' (10도면 10~18도 줄)
function pickClothes(markdown, temp) {
  for (const line of markdown.split('\n')) {
    const [, when, clothes] = line.split('|').map((c) => c.trim());
    if (!clothes) continue;
    const range = when.match(/(-?\d+)\s*~\s*(-?\d+)\s*도/);
    const below = when.match(/(-?\d+)\s*도\s*미만/);
    const from = when.match(/(-?\d+)\s*도\s*이상/);
    if (!range && !below && !from) continue;
    const min = range ? Number(range[1]) : from ? Number(from[1]) : -Infinity;
    const max = range ? Number(range[2]) : below ? Number(below[1]) : Infinity;
    if (temp >= min && temp < max) return clothes;
  }
  return null;
}

// 지금 비·눈이 오거나 앞으로 12시간 안에 올 것 같으면(강수확률 40% 이상) 우산
function needsUmbrella(condition, hourly) {
  return ['rain', 'snow'].includes(condition) || hourly.slice(0, 5).some((h) => h.pop >= 40);
}

// 옷장은 매번 새로 읽어서, 파일을 고치면 바로 반영된다
function buildOutfit({ current, hourly }) {
  let clothes = null;
  try {
    clothes = pickClothes(fs.readFileSync(path.join(__dirname, '내옷장.md'), 'utf8'), current.temp);
  } catch (err) {
    console.error('내옷장.md를 읽지 못했어요:', err.message);
  }
  return { clothes, umbrella: needsUmbrella(current.condition, hourly) };
}

// 하루치 3시간 예보 묶음에서 대표 날씨를 고른다: 강수가 있으면 강수, 아니면 낮 시간대 최빈값
function pickDailyCondition(entries) {
  const conds = entries.map((e) => toCondition(e.weather[0].id));
  if (conds.includes('snow')) return 'snow';
  if (conds.includes('rain')) return 'rain';
  const daytime = entries.filter((e) => e.sys.pod === 'd');
  const pool = (daytime.length ? daytime : entries).map((e) => toCondition(e.weather[0].id));
  const counts = pool.reduce((m, c) => ({ ...m, [c]: (m[c] || 0) + 1 }), {});
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

function buildWeather(cityId, current, forecast, air, range) {
  const city = CITIES[cityId];
  const tz = current.timezone;
  const nowLocal = localDate(current.dt, tz);
  const currentCond = toCondition(current.weather[0].id);

  // 시간별: 현재 + 앞으로 24시간(3시간 간격 8개)
  const hourly = [
    {
      hour: nowLocal.getUTCHours(),
      temp: round(current.main.temp),
      condition: currentCond,
      night: current.weather[0].icon.endsWith('n'),
      pop: round((forecast.list[0]?.pop || 0) * 100),
    },
    ...forecast.list.slice(0, 8).map((e) => ({
      hour: localDate(e.dt, tz).getUTCHours(),
      temp: round(e.main.temp),
      condition: toCondition(e.weather[0].id),
      night: e.sys.pod === 'n',
      pop: round((e.pop || 0) * 100),
    })),
  ];

  // 일별: 현지 날짜로 묶어 최고·최저·대표 날씨·최대 강수확률 (무료 API는 최대 5~6일)
  const byDay = new Map();
  for (const e of forecast.list) {
    const key = ymd(localDate(e.dt, tz));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(e);
  }
  const todayKey = ymd(nowLocal);
  if (!byDay.has(todayKey)) byDay.set(todayKey, []);

  const daily = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, entries]) => {
      const temps = entries.flatMap((e) => [e.main.temp_min, e.main.temp_max]);
      if (date === todayKey) temps.push(current.main.temp);
      if (date === todayKey && range?.date === date) temps.push(range.hi, range.lo);
      return {
        date,
        hi: round(Math.max(...temps)),
        lo: round(Math.min(...temps)),
        condition: entries.length ? pickDailyCondition(entries) : currentCond,
        pop: round(Math.max(0, ...entries.map((e) => e.pop || 0)) * 100),
      };
    })
    .filter((d) => d.date >= todayKey)
    .slice(0, 7);

  return {
    city: {
      id: cityId,
      name: city.name,
      region: city.region,
      sunrise: hhmm(localDate(current.sys.sunrise, tz)),
      sunset: hhmm(localDate(current.sys.sunset, tz)),
    },
    updatedAt: new Date(current.dt * 1000).toISOString(),
    current: {
      temp: round(current.main.temp),
      feelsLike: round(current.main.feels_like),
      condition: currentCond,
      description: current.weather[0].description,
      night: current.weather[0].icon.endsWith('n'),
      humidity: current.main.humidity,
      wind: Math.round(current.wind.speed * 10) / 10,
      uv: null, // 무료 2.5 API에는 자외선 지수가 없음
      pm10: air?.list?.[0] ? round(air.list[0].components.pm10) : null,
      visibility: current.visibility != null ? round(current.visibility / 1000) : null,
    },
    hourly,
    daily,
  };
}

// ── Middleware ───────────────────────────────
app.use(express.json());
app.use(express.static(path.join(__dirname), { dotfiles: 'ignore' }));

// ── API routes ───────────────────────────────
app.get('/api/cities', (_req, res) => {
  const data = Object.entries(CITIES).map(([id, c]) => ({ id, name: c.name, region: c.region }));
  res.json({ success: true, data });
});

app.get('/api/weather', async (req, res, next) => {
  try {
    const cityId = String(req.query.city || '').trim().toLowerCase();
    if (!cityId) {
      return res.status(400).json({ success: false, message: 'city 파라미터가 필요해요. 예: /api/weather?city=dongtan' });
    }
    const city = CITIES[cityId];
    if (!city) {
      return res.status(404).json({ success: false, message: `지원하지 않는 도시예요: ${cityId}` });
    }
    if (!API_KEY) {
      return res.status(500).json({ success: false, message: '서버에 OPENWEATHER_API_KEY가 설정되지 않았어요.' });
    }

    const cached = cache.get(cityId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return res.json({ success: true, data: { ...cached.data, outfit: buildOutfit(cached.data) }, cached: true });
    }

    const [current, forecast, air, range] = await Promise.all([
      owm('weather', city),
      owm('forecast', city),
      owm('air_pollution', city).catch(() => null), // 미세먼지는 없어도 나머지는 보여준다
      todayRange(city).catch((err) => { console.error('오늘 최고·최저 보충 실패:', err.message); return null; }),
    ]);

    const data = buildWeather(cityId, current, forecast, air, range);
    cache.set(cityId, { at: Date.now(), data });
    res.json({ success: true, data: { ...data, outfit: buildOutfit(data) }, cached: false });
  } catch (err) {
    next(err);
  }
});

// 정의되지 않은 API 경로는 index.html 대신 JSON 404
app.use('/api', (_req, res) => {
  res.status(404).json({ success: false, message: 'API 경로를 찾을 수 없어요.' });
});

// ── SPA fallback (Express 5 문법) ─────────────
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ── Error handler ────────────────────────────
app.use((err, _req, res, _next) => {
  if (err instanceof UpstreamError) {
    return res.status(err.status).json({ success: false, message: err.message });
  }
  console.error(err);
  res.status(500).json({ success: false, message: '서버 내부 오류가 발생했어요.' });
});

// ── Startup & export ─────────────────────────
// Local: 서버 시작 / Vercel: app export
if (require.main === module) {
  if (!API_KEY) console.warn('⚠️  OPENWEATHER_API_KEY가 없어요. .env 파일을 확인해 주세요.');
  app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
}
module.exports = app;
module.exports.pickClothes = pickClothes;
module.exports.needsUmbrella = needsUmbrella;
