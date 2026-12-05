/* 打印视口内标线多边形的面积/包围盒（找停止线、找碎片） */
import puppeteer from "puppeteer-core";
import path from "node:path";
import { fileURLToPath } from "node:url";
import devServer from "../lib/dev-server.cjs";

const { ensureDevServer, stopDevServer } = devServer;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const srv = await ensureDevServer({ root: ROOT, label: "probe-area2" });
const BASE = srv.url.replace(/\/$/, "");
const x = process.argv[2] ?? "7006";
const z = process.argv[3] ?? "796";
const w = process.argv[4] ?? "70";
const amin = Number(process.argv[5] ?? 3);
const amax = Number(process.argv[6] ?? 9);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`${BASE}/road3-lab.html?x=${x}&z=${z}&w=${w}`, { waitUntil: "domcontentloaded", timeout: 0 });
  await page.waitForFunction("window.__ready === true", { timeout: 180000 });
  const res = await page.evaluate(() => {
    const sc = globalThis.__scene;
    const rows = [];
    const area = (poly) => {
      let s = 0;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        s += a[0] * b[1] - b[0] * a[1];
      }
      return Math.abs(s) / 2;
    };
    const scan = (key) => {
      sc[key].forEach((poly, i) => {
        let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
        for (const p of poly) {
          x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
          z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
        }
        rows.push({ k: key, i, n: poly.length, a: +area(poly).toFixed(2), w: +(x1 - x0).toFixed(2), h: +(z1 - z0).toFixed(2), x: +((x0 + x1) / 2).toFixed(1), z: +((z0 + z1) / 2).toFixed(1) });
      });
    };
    scan("paint");
    scan("paintY");
    return rows;
  });
  const hit = res.filter((r) => r.a >= amin && r.a <= amax);
  console.log(`paint+py=${res.length} area∈[${amin},${amax}]=${hit.length}`);
  for (const h of hit) console.log(JSON.stringify(h));
} finally {
  await browser.close();
  stopDevServer(srv.child);
}
