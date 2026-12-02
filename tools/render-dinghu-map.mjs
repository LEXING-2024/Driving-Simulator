// 生成带注记的烂柯山视域图（读 outputs/dinghu-viewshed/base.png + viewshed.bin）。
// 用法：node tools/render-lanke-map.mjs
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'outputs', 'dinghu-viewshed');
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const stats = JSON.parse(fs.readFileSync(path.join(DIR, 'stats.json'), 'utf8'));
const visBuf = fs.readFileSync(path.join(DIR, 'viewshed.bin'));
const vis = new Int8Array(visBuf.buffer, visBuf.byteOffset, visBuf.byteLength);
const { W, H, step, west, north } = stats.grid;

const X0 = -29000, X1 = 39900, Z0 = -48000, Z1 = 32000;
const CW = 2000, CH = 2322;
const MLON = 102432.60368753257, MLAT = 110540;
const X_WEST = (112.18 - 112.5) * MLON;
const Z_NORTH = -(23.7 - 23.05) * MLAT;
const peak = stats.peak;
const px = (x) => ((x - X0) / (X1 - X0)) * CW;
const py = (z) => ((z - Z0) / (Z1 - Z0)) * CH;
const at = (lon, lat) => [ (lon - 112.5) * MLON, -(lat - 23.05) * MLAT ];

const places = [
  ['端州区', 112.4723, 23.0527, -14, 0, 'right'],
  ['高要城区', 112.4609, 23.0277, -14, 22, 'right'],
  ['鼎湖城区', 112.5653, 23.1558, 14, -4, 'left'],
  ['鼎湖山景区', 112.5360, 23.1640, -14, 22, 'right'],
  ['羚羊峡', 112.5500, 23.1000, -14, 10, 'right'],
  ['沙浦镇', 112.6815, 23.1607, 16, 2, 'left'],
  ['永安镇', 112.6798, 23.1892, -14, -4, 'right'],
  ['大沙镇', 112.7550, 23.2500, 14, -4, 'left'],
  ['莲花镇', 112.6900, 23.2600, 14, -4, 'left'],
  ['四会市', 112.7343, 23.3270, 16, 0, 'left'],
  ['金渡镇', 112.5625, 23.0508, -14, 6, 'right'],
  ['白土镇', 112.5939, 22.9895, 14, 6, 'left'],
  ['蚬岗镇', 112.6804, 23.0414, 14, 6, 'left'],
  ['三水区', 112.8500, 23.1500, -14, 0, 'right'],
].map(([name, lon, lat, dx, dy, align]) => {
  const [x, z] = at(lon, lat);
  const i = Math.round(((lon - west) * MLON) / step);
  const j = Math.round(((north - lat) * MLAT) / step);
  const v = vis[j * W + i];
  return { name, x: px(x), y: py(z), dx, dy, align, visible: v === 1 };
});

const districts = world.districts.map((d) => ({ name: d.name, rings: d.rings }));

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;padding:0;background:#fff} canvas{display:block}
</style></head><body><canvas id="c" width="${CW}" height="${CH}"></canvas>
<script>
const CW=${CW}, CH=${CH};
const PX=${px(peak.x).toFixed(1)}, PY=${py(peak.z).toFixed(1)};
const places=${JSON.stringify(places)};
const districts=${JSON.stringify(districts)};
const X0=${X0},X1=${X1},Z0=${Z0},Z1=${Z1};
const cx=x=>((x-X0)/(X1-X0))*CW, cy=z=>((z-Z0)/(Z1-Z0))*CH;
const c=document.getElementById('c'), ctx=c.getContext('2d');
const img=new Image();
function haloText(t,x,y,size,weight,color,align,halo){
  ctx.save();
  ctx.font=(weight||400)+' '+size+'px "Microsoft YaHei","PingFang SC",sans-serif';
  ctx.textAlign=align||'left'; ctx.textBaseline='middle';
  ctx.lineJoin='round'; ctx.lineWidth=halo||5; ctx.strokeStyle='rgba(255,255,255,0.92)';
  ctx.strokeText(t,x,y); ctx.fillStyle=color||'#1f2933'; ctx.fillText(t,x,y);
  ctx.restore();
}
img.onload=()=>{
  // 底图裁切：base.png 0.62 缩放
  const S=0.62;
  const sx=((X0-(${X_WEST}))/20)*S, sy=((Z0-(${Z_NORTH}))/20)*S;
  const sw=((X1-X0)/20)*S, sh=((Z1-Z0)/20)*S;
  ctx.drawImage(img,sx,sy,sw,sh,0,0,CW,CH);

  // 区县界
  ctx.save(); ctx.setLineDash([9,7]); ctx.lineWidth=1.6; ctx.strokeStyle='rgba(45,60,70,0.42)';
  for(const d of districts) for(const ring of d.rings){
    ctx.beginPath();
    ring.forEach(([x,z],i)=> i?ctx.lineTo(cx(x),cy(z)):ctx.moveTo(cx(x),cy(z)));
    ctx.stroke();
  }
  ctx.restore();

  // 距离环
  const mpp=(X1-X0)/CW;
  ctx.save();
  for(const km of [5,10,20,30]){
    const r=km*1000/mpp;
    ctx.beginPath(); ctx.arc(PX,PY,r,0,Math.PI*2);
    ctx.setLineDash([11,12]); ctx.lineWidth=5; ctx.strokeStyle='rgba(20,30,35,0.18)'; ctx.stroke();
    ctx.lineWidth=2.4; ctx.strokeStyle='rgba(255,255,255,0.8)'; ctx.stroke();
  }
  ctx.restore();
  // 主峰
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(PX,PY-16); ctx.lineTo(PX+15,PY+11); ctx.lineTo(PX-15,PY+11); ctx.closePath();
  ctx.fillStyle='#b8392c'; ctx.fill();
  ctx.lineWidth=3.5; ctx.strokeStyle='#fff'; ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.shadowColor='rgba(0,0,0,0.18)'; ctx.shadowBlur=10; ctx.shadowOffsetY=3;
  ctx.fillStyle='rgba(255,255,255,0.9)';
  ctx.beginPath(); ctx.roundRect(PX-380,PY-58,358,100,8); ctx.fill();
  ctx.restore();
  ctx.fillStyle='#7f2318'; ctx.font='700 25px "Microsoft YaHei",sans-serif'; ctx.textAlign='left'; ctx.textBaseline='middle';
  ctx.fillText('鼎湖山主峰 鸡笼山',PX-364,PY-30);
  ctx.fillStyle='#5b3328'; ctx.font='500 18px "Microsoft YaHei",sans-serif';
  ctx.fillText('965.6 m（DEM 最高点）',PX-364,PY+2);
  ctx.fillStyle='#6b5a4e'; ctx.font='400 16px "Microsoft YaHei",sans-serif';
  ctx.fillText('官方高程 1000.3 m',PX-364,PY+30);

  // 地点
  for(const p of places){
    ctx.beginPath(); ctx.arc(p.x,p.y,5.2,0,Math.PI*2);
    ctx.fillStyle=p.visible?'#136b49':'#7a8288'; ctx.fill();
    ctx.lineWidth=2.2; ctx.strokeStyle='#fff'; ctx.stroke();
    haloText(p.name,p.x+p.dx,p.y+p.dy,21,600,p.visible?'#123f2f':'#3d454b',p.align,5);
  }

  // 西江
  ctx.save();
  ctx.translate(640,1160); ctx.rotate(-0.10);
  ctx.font='italic 500 25px "Microsoft YaHei",sans-serif';
  ctx.textAlign='center'; ctx.lineJoin='round'; ctx.lineWidth=5; ctx.strokeStyle='rgba(255,255,255,0.9)';
  ctx.strokeText('西 江',0,0); ctx.fillStyle='#3f7590'; ctx.fillText('西 江',0,0);
  ctx.restore();

  // 标题卡
  ctx.save();
  ctx.shadowColor='rgba(0,0,0,0.18)'; ctx.shadowBlur=18; ctx.shadowOffsetY=6;
  ctx.fillStyle='rgba(255,255,255,0.94)';
  ctx.beginPath(); ctx.roundRect(46,44,800,148,16); ctx.fill();
  ctx.restore();
  ctx.fillStyle='#1f2933'; ctx.font='700 44px "Microsoft YaHei",sans-serif'; ctx.textAlign='left'; ctx.textBaseline='middle';
  ctx.fillText('鼎湖山主峰可见范围',72,102);
  ctx.fillStyle='#5b6770'; ctx.font='400 21px "Microsoft YaHei",sans-serif';
  ctx.fillText('鸡笼山 965.6 m · 从地面 1.7 m 视高能否看到最高点',72,152);

  // 图例
  const lx=46, ly=CH-300;
  ctx.save();
  ctx.shadowColor='rgba(0,0,0,0.16)'; ctx.shadowBlur=16; ctx.shadowOffsetY=5;
  ctx.fillStyle='rgba(255,255,255,0.94)';
  ctx.beginPath(); ctx.roundRect(lx,ly,338,214,14); ctx.fill();
  ctx.restore();
  ctx.textAlign='left'; ctx.textBaseline='middle';
  const rows=[
    ['#7dbb96','可见主峰'],
    ['#c9c5b1','不可见（被地形挡住）'],
    ['#9fc4d8','水体'],
  ];
  rows.forEach((r,i)=>{
    ctx.fillStyle=r[0]; ctx.beginPath(); ctx.roundRect(lx+20,ly+24+i*40,30,20,4); ctx.fill();
    ctx.strokeStyle='rgba(0,0,0,0.12)'; ctx.lineWidth=1; ctx.stroke();
    ctx.fillStyle='#2b343a'; ctx.font='500 20px "Microsoft YaHei",sans-serif';
    ctx.fillText(r[1],lx+62,ly+34+i*40);
  });
  // 主峰符号
  ctx.save(); ctx.beginPath(); ctx.moveTo(lx+35,ly+146); ctx.lineTo(lx+47,ly+166); ctx.lineTo(lx+23,ly+166); ctx.closePath(); ctx.fillStyle='#b8392c'; ctx.fill(); ctx.strokeStyle='#fff'; ctx.lineWidth=2; ctx.stroke(); ctx.restore();
  ctx.fillStyle='#2b343a'; ctx.font='500 20px "Microsoft YaHei",sans-serif'; ctx.fillText('主峰',lx+62,ly+157);
  // 距离环
  ctx.save(); ctx.setLineDash([6,6]); ctx.lineWidth=2; ctx.strokeStyle='#6b747a'; ctx.beginPath(); ctx.arc(lx+36,ly+188,10,0,Math.PI*2); ctx.stroke(); ctx.restore();
  ctx.fillStyle='#2b343a'; ctx.font='500 20px "Microsoft YaHei",sans-serif'; ctx.fillText('同心圆 5 / 10 / 20 / 30 km',lx+62,ly+188);

  // 比例尺
  const barX=CW-620, barY=CH-160, barW=290;
  ctx.save();
  ctx.fillStyle='rgba(255,255,255,0.85)'; ctx.beginPath(); ctx.roundRect(barX-24,barY-46,barW*2+80,86,10); ctx.fill();
  ctx.fillStyle='#1f2933'; ctx.font='600 18px "Microsoft YaHei",sans-serif'; ctx.textAlign='left'; ctx.textBaseline='middle';
  for(let k=0;k<2;k++){ ctx.fillStyle=k%2?'#ffffff':'#2b343a'; ctx.fillRect(barX+k*barW,barY,barW,10); ctx.strokeStyle='#2b343a'; ctx.lineWidth=1.5; ctx.strokeRect(barX+k*barW,barY,barW,10); }
  ctx.fillStyle='#1f2933'; ctx.textAlign='center';
  ctx.fillText('0',barX,barY-22); ctx.fillText('10 km',barX+barW,barY-22); ctx.fillText('20 km',barX+barW*2,barY-22);
  ctx.restore();

  // 指北
  ctx.save();
  ctx.translate(CW-96,96);
  ctx.beginPath(); ctx.moveTo(0,-34); ctx.lineTo(14,10); ctx.lineTo(0,2); ctx.lineTo(-14,10); ctx.closePath();
  ctx.fillStyle='#1f2933'; ctx.fill(); ctx.strokeStyle='#fff'; ctx.lineWidth=2.5; ctx.stroke();
  ctx.fillStyle='#1f2933'; ctx.font='700 24px "Microsoft YaHei",sans-serif'; ctx.textAlign='center'; ctx.fillText('N',0,-46);
  ctx.restore();

  // 脚注
  ctx.save();
  ctx.textAlign='right'; ctx.textBaseline='middle'; ctx.font='400 16px "Microsoft YaHei",sans-serif';
  ctx.lineJoin='round'; ctx.lineWidth=4; ctx.strokeStyle='rgba(255,255,255,0.9)'; ctx.fillStyle='#3d474d';
  const notes=[
    '数据：public/data/dem.bin（3638×5197，20 m，3×3 平滑）· 东至 112.89°E 数据边界',
    '含地球曲率与大气折射（k=0.13）· 视点与目标均取地面 +1.7 m · 主峰按 DEM 965.6 m，官方 1000.3 m',
    '绿/灰边界附近为临界可见，DEM 误差与雾霾会使其前后摆动'
  ];
  notes.forEach((t,i)=>{ ctx.strokeText(t,CW-24,CH-78+i*24); ctx.fillText(t,CW-24,CH-78+i*24); });
  ctx.restore();

  window.__done=true;
};
img.src='base.png';
</script></body></html>`;

fs.writeFileSync(path.join(DIR, 'render.html'), html);

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--allow-file-access-from-files', '--disable-web-security', '--force-device-scale-factor=1'],
});
const page = await browser.newPage();
await page.setViewport({ width: CW, height: CH, deviceScaleFactor: 1 });
await page.goto('file:///' + path.join(DIR, 'render.html').replace(/\\/g, '/'), { waitUntil: 'load' });
await page.waitForFunction('window.__done === true', { timeout: 60000 });
await page.screenshot({ path: path.join(DIR, '鼎湖山可见范围.png'), type: 'png' });
await page.screenshot({ path: path.join(DIR, '鼎湖山可见范围.jpg'), type: 'jpeg', quality: 92 });
await browser.close();
console.log('done');

