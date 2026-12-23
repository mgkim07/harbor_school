// 저장된 인스타 프로필(~/.playwright-profiles/insta-N)로 "신사 맛집"을 검색해
// profile-N/ 폴더에 화면 캡처, 게시물 이미지, 게시물 목록(posts.json)을 저장한다.
// 사용: NODE_PATH=~/.local/lib/node_modules node search-insta.js 1   (또는 2)
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const n = process.argv[2];
if (!['1', '2'].includes(n)) { console.error('사용법: node search-insta.js 1 또는 2'); process.exit(1); }
const out = path.join(__dirname, `profile-${n}`);
fs.mkdirSync(path.join(out, 'posts'), { recursive: true });

(async () => {
  const ctx = await chromium.launchPersistentContext(
    path.join(os.homedir(), '.playwright-profiles', `insta-${n}`),
    { headless: false, viewport: { width: 1280, height: 1000 } });
  const page = ctx.pages()[0] || (await ctx.newPage());
  try {
    await page.goto('https://www.instagram.com/explore/search/keyword/?q=' + encodeURIComponent('신사 맛집'));
    await page.waitForTimeout(6000);

    if (await page.locator('input[type="password"]').count()) {
      await page.screenshot({ path: path.join(out, 'not-logged-in.png') });
      console.log('NOT_LOGGED_IN');
      return;
    }
    await page.screenshot({ path: path.join(out, 'search-1.png') });
    await page.mouse.wheel(0, 1200);
    await page.waitForTimeout(3000);
    await page.screenshot({ path: path.join(out, 'search-2.png') });

    // 게시물 링크와 썸네일(alt에 설명 글이 들어 있음)
    const posts = await page.$$eval('a[href*="/p/"], a[href*="/reel/"]', (as) =>
      as.map((a) => {
        const img = a.querySelector('img');
        return { url: new URL(a.getAttribute('href'), location.origin).href, alt: img?.alt || '', src: img?.src || '' };
      }).filter((p) => p.src));
    const uniq = [...new Map(posts.map((p) => [p.url, p])).values()].slice(0, 12);

    for (const [i, p] of uniq.entries()) {
      const res = await ctx.request.get(p.src);
      if (res.ok()) {
        p.file = `posts/${String(i + 1).padStart(2, '0')}.jpg`;
        fs.writeFileSync(path.join(out, p.file), await res.body());
      }
      delete p.src; // 서명된 임시 URL이라 저장하지 않음
    }
    fs.writeFileSync(path.join(out, 'posts.json'), JSON.stringify(uniq, null, 2));
    console.log('OK', uniq.length, 'posts');
  } finally {
    await ctx.close();
  }
})();
