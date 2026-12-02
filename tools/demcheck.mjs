import { PNG } from 'pngjs'; import fs from 'node:fs';
const Z=13;
function px(lon,lat){const x=(lon+180)/360*2**Z, y=((1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2)*2**Z; const tx=Math.floor(x), ty=Math.floor(y); const p=PNG.sync.read(fs.readFileSync(`data/raw/dem/${Z}_${tx}_${ty}.png`)); const ix=Math.floor((x-tx)*256), iy=Math.floor((y-ty)*256); const i=(iy*256+ix)*4; const h=p.data[i]*256+p.data[i+1]+p.data[i+2]/256-32768; return {tx,ty,ix,iy,h,r:p.data[i],g:p.data[i+1],b:p.data[i+2]};}
console.log('七星岩',px(112.47,23.07));
console.log('鼎湖山',px(112.56,23.17));
console.log('端州市区',px(112.47,23.05));
console.log('北岭山',px(112.48,23.12));
console.log('西江',px(112.47,23.03));
