/**
 * road3 · 站点细化
 *
 * v2 的 buildSites 会把「相距不到 46m、中间只隔着一条短 seg」的节点并成一个
 * 综合体。对绘图层这往往是坏事：两个节点相距 20~40m 时，环绕一圈的弦会被
 * 拉成一块 40×90m 的大沥青板，中间还横着那条「内部短段」的路面 —— 看起来
 * 就是一个糊住整个路口的大黑块（v2 记忆里的"细腰/大板"）。
 *
 * v3 只在**真的重叠**时才想合并：成员节点跨度 ≤ SPLIT_SPAN 才保留综合体，
 * 否则按节点拆开。拆开以后中间那条短 seg 变成正常带子（两端各有自己的弦），
 * 于是得到两个干净的小路口 + 一小段连接路，这才是地图上真实的样子。
 */
import type { Site, SiteLeg } from './sites';
import type { Nd, Role, Topo } from './topo';

/** 超过这个跨度就拆（双幅路中间 12~20m 的连接段仍会保留为一个综合体） */
const SPLIT_SPAN = 15;

const KIND_OF: Record<Role, Site['kind']> = {
  junction: 'junction',
  pass: 'pass',
  deadend: 'deadend',
  ring: 'ring',
  portal: 'pass',
};

export function refineSites(sites: Site[], topo: Topo): Site[] {
  const out: Site[] = [];
  const push = (s: Omit<Site, 'i'>): void => {
    out.push({ ...s, i: out.length });
  };

  for (const s of sites) {
    if (s.nodes.length <= 1) {
      push(s);
      continue;
    }
    let span = 0;
    for (let a = 0; a < s.nodes.length; a++) {
      const A = topo.nodes[s.nodes[a]];
      for (let b = a + 1; b < s.nodes.length; b++) {
        const B = topo.nodes[s.nodes[b]];
        span = Math.max(span, Math.hypot(A.x - B.x, A.z - B.z));
      }
    }
    if (span <= SPLIT_SPAN) {
      push(s);
      continue;
    }

    const byNode = new Map<number, SiteLeg[]>();
    for (const sl of s.legs) {
      const k = sl.node.i;
      const arr = byNode.get(k);
      if (arr) arr.push(sl);
      else byNode.set(k, [sl]);
    }
    byNode.forEach((legs, ni) => {
      const nd: Nd = topo.nodes[ni];
      if (!legs.length) return;
      push({
        nodes: [ni],
        cx: nd.x,
        cz: nd.z,
        legs,
        inner: [],
        kind: KIND_OF[nd.role] ?? 'junction',
        level: nd.level ?? 0,
        ring: nd.entryOf ?? null,
      });
    });
  }
  return out;
}

