import { MeshBuilder } from '../geom';
import type { Roundabout } from './roadTypes';

/**
 * 环岛铺面与标线。
 *
 * OSM 把一座环岛拆成多条 way，逐条铺带会在进口处留下缺口、错台和穿岛的斜带。
 * 这里按运行时合并出的 `Roundabout` 生成一个完整连续环面，原环岛 way 不再单独铺。
 */
export function emitRoundaboutGeometry(
  roadB: MeshBuilder,
  markB: MeshBuilder,
  roundabouts: readonly Roundabout[],
  contains: (x: number, z: number) => boolean,
  ringMouthAt: (rb: Roundabout, a: number, extra?: number) => boolean
): void {
  for (const rb of roundabouts) {
    if (!contains(rb.x, rb.z)) continue;
    const N = 192;
    const ri = Math.max(0.8, rb.r - rb.w / 2);
    const ro = rb.r + rb.w / 2;
    const y = rb.y + 0.078;
    const attrs = { lanes: rb.lanes, oneway: 1, kind: 0, bridge: 0, width: rb.w };
    const base = roadB.count;
    // 每个顶点都必须补齐 7 个属性；少写内缘会出现半条没有车道语义的怪带。
    const addV = (px: number, pz: number, u: number, v: number) => {
      roadB.vertex(px, y, pz, u, v, 0, 1, 0);
      roadB.attr('aLanes', attrs.lanes);
      roadB.attr('aOneWay', attrs.oneway);
      roadB.attr('aKind', attrs.kind);
      roadB.attr('aBridge', attrs.bridge);
      roadB.attr('aWidth', attrs.width);
      roadB.attr('aLen', 2 * Math.PI * rb.r);
      roadB.attr('aMark', 0);
    };
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const u = i / N;
      addV(rb.x + ca * ro, rb.z + sa * ro, 0, u * 40);
      addV(rb.x + ca * ri, rb.z + sa * ri, 1, u * 40);
    }
    for (let i = 0; i < N; i++) {
      const a = base + i * 2;
      roadB.quad(a, a + 1, a + 3, a + 2);
    }

    // 标线全部手动画：内外各一条白色实线，中间按真实车道画虚线。
    // 外缘线在每个进出口“嘴”处断开，不形成一圈横切进出路的围墙。
    const markY = y + 0.014;
    const band = (rad: number, a0: number, a1: number, thick: number, rad1?: number) => {
      const b = markB.count;
      const pairs: [number, number][] = [[a0, rad], [a1, rad1 ?? rad]];
      for (const [aa, rr] of pairs) {
        const ca = Math.cos(aa), sa = Math.sin(aa);
        markB.vertex(rb.x + ca * (rr - thick / 2), markY, rb.z + sa * (rr - thick / 2), 0, 0, 0, 1, 0);
        markB.vertex(rb.x + ca * (rr + thick / 2), markY, rb.z + sa * (rr + thick / 2), 1, 0, 0, 1, 0);
      }
      markB.quad(b, b + 1, b + 3, b + 2);
    };
    const roofed = (a: number) => ringMouthAt(rb, a, 0.012);
    const edge = (rad: number | ((a: number) => number), breakAtMouth: boolean) => {
      const rf = typeof rad === 'number' ? () => rad : rad;
      const seg = 360;
      for (let i = 0; i < seg; i++) {
        const a0 = (i / seg) * Math.PI * 2;
        const a1 = ((i + 1) / seg) * Math.PI * 2;
        if (breakAtMouth && roofed((a0 + a1) / 2)) continue;
        band(rf(a0), a0, a1, 0.15, rf(a1));
      }
    };
    edge(ri + 0.24, false);
    edge(ro - 0.24, true);
    for (let lane = 1; lane < rb.lanes; lane++) {
      const rad = ri + ((ro - ri) * lane) / rb.lanes;
      const dash = 3.2, gap = 4.2;
      const step = (dash + gap) / rad;
      for (let a0 = 0; a0 < Math.PI * 2; a0 += step) {
        const a1 = Math.min(Math.PI * 2, a0 + dash / rad);
        if (roofed((a0 + a1) / 2)) continue;
        band(rad, a0, a1, 0.13);
      }
    }
  }
}
