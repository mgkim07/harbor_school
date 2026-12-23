// 실행: node capture.cjs  (cards.html → cards/01.png ~ 05.png)
const { chromium } = require(require('os').homedir() + '/.local/lib/node_modules/playwright');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const squash = s => s.replace(/\s+/g, '');

(async () => {
  // 카드 글자가 카드뉴스.md 의 「카드 문구」와 같은지 확인하기 위한 원문
  const script = fs.readFileSync(path.join(__dirname, '카드뉴스.md'), 'utf8').split(/^## /m).slice(1)
    .map(s => squash(s.split('\n').filter(l => l.startsWith('>')).map(l => l.slice(1).replace(/\*\*/g, '')).join('')));

  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
    await page.goto('file://' + path.join(__dirname, 'cards.html'));
    fs.mkdirSync(path.join(__dirname, 'cards'), { recursive: true });
    const cards = await page.locator('.card').all();
    assert.equal(cards.length, script.length, '카드 수와 대본 장 수가 다름');
    for (const [i, card] of cards.entries()) {
      assert.equal(squash(await card.innerText()), script[i], `${i + 1}장 문구가 대본과 다름`);
      assert(await card.evaluate(c => c.scrollHeight <= 1350 && c.scrollWidth <= 1080), `${i + 1}장 글자가 넘침`);
      await card.screenshot({ path: path.join(__dirname, 'cards', `0${i + 1}.png`) });
    }
  } finally {
    await browser.close();
  }
})();
