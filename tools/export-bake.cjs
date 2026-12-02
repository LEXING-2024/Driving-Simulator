const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PROFILE = process.argv[2] || 'F:/Driving_Simulator/.qa/chrome-boot-timing2-profile-1796189436266';
const OUT = process.argv[3] || 'F:/Driving_Simulator/public/data/road-bake.json.gz';
const RAW = OUT + '.raw';

(async () => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const fd = fs.openSync(RAW, 'w');
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: 'new',
    protocolTimeout: 0,
    userDataDir: PROFILE,
    args: ['--no-sandbox', '--disable-background-networking'],
    defaultViewport: { width: 800, height: 600 },
  });
  try {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    page.on('console', (m) => console.log('[page]', m.text()));
    page.on('pageerror', (e) => console.log('[pageerror]', e.message));
    await page.exposeFunction('writeBakeChunk', (b64, offset) => {
      const buf = Buffer.from(b64, 'base64');
      fs.writeSync(fd, buf, 0, buf.length, offset);
    });
    await page.goto(`http://127.0.0.1:4185/__bake-export.html?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 0 });
    const meta = await page.evaluate(() => window.runExport());
    console.log('META', JSON.stringify(meta));
    fs.closeSync(fd);
    const gz = zlib.gzipSync(fs.readFileSync(RAW), { level: 9 });
    fs.writeFileSync(OUT, gz);
    fs.rmSync(RAW, { force: true });
    console.log('GZ', (gz.length / 1048576).toFixed(1), 'MB');
  } finally {
    try { fs.closeSync(fd); } catch {}
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
