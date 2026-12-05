/** 桥墩/边梁离线冒烟：node tools/road2-run.mjs tools/road3/probe-pier.ts */
import { buildVertical } from '../../src/world/road3/vertical3';

const seg: any = {
  id: 1, way: 9, br: 1, tu: 0, ring: 0, w: 7.6, len: 300,
  pts: [[0, 0], [100, 0], [200, 0], [300, 0]] as any,
};
const topo: any = { segs: [seg] };
const rect: any = { minX: -50, minZ: -50, maxX: 350, maxZ: 50 };
const ctx: any = {
  ground: () => 0,
  self: () => 6,
  selfOfWay: () => 6,
  near: () => null,
  onRoad: () => false,
};
const g = buildVertical(topo, rect, ctx) as any;
let meshes = 0, verts = 0;
g.traverse((o: any) => {
  if (!o.isMesh) return;
  meshes++;
  verts += o.geometry.getAttribute('position').count;
  o.geometry.computeBoundingBox();
  const b = o.geometry.boundingBox;
  console.log(`mesh ${o.material.color.getHexString()} verts=${o.geometry.getAttribute('position').count} y=[${b.min.y.toFixed(1)}, ${b.max.y.toFixed(1)}]`);
});
// 墩柱底部应到 -0.8，盖梁顶 6-gd，桥面 6
console.log('meshes', meshes, 'verts', verts);

// 2) 低桥（桥面-地面 <2m）：不应有墩
const seg2: any = { ...seg, id: 2 };
const ctx2: any = { ...ctx, self: () => 1.5, selfOfWay: () => 1.5 };
const g2 = buildVertical({ segs: [seg2] } as any, rect, ctx2) as any;
let v2 = 0;
g2.traverse((o: any) => { if (o.isMesh) v2 += o.geometry.getAttribute('position').count; });
console.log('低桥 verts', v2);

// 3) 墩位压路：墩柱应被跳过（只剩桥面+边梁）
const ctx3: any = { ...ctx, onRoad: () => true };
const g3 = buildVertical({ segs: [seg2] } as any, rect, ctx3) as any;
let v3 = 0;
g3.traverse((o: any) => { if (o.isMesh) v3 += o.geometry.getAttribute('position').count; });
console.log('压路 verts', v3);


