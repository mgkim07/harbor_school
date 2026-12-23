// 네이버에서 오늘 날씨·주식·뉴스를 검색해 화면을 캡처하고 본문 글자를 저장한다.
// 실행: NODE_PATH=~/.local/lib/node_modules node search.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const queries = [
  { name: 'weather', q: '오늘 날씨' },
  { name: 'stock', q: '오늘 주식' },
  { name: 'news', q: '오늘 뉴스' },
];
const imgDir = path.join(__dirname, 'images');
fs.mkdirSync(imgDir, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  for (const { name, q } of queries) {
    await page.goto('https://www.naver.com');
    await page.fill('#query', q);
    await page.press('#query', 'Enter');
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(imgDir, `${name}.png`) });
    // 아래쪽 결과까지 한 장 더
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(imgDir, `${name}-2.png`) });
    fs.writeFileSync(path.join(__dirname, `raw-${name}.txt`), await page.innerText('body'));
    console.log('done', name);
  }
  await browser.close();
})();
