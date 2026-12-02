import * as THREE from 'three';
import { Geo } from '../geo';
import { MeshBuilder } from '../geom';
import { RoadNetwork, shoulderWidthFor, ROAD_LIFT } from '../road/RoadNetwork';
import type { Tokens } from '../types';

export interface PropsBake {
  schema: number;
  version: string;
  /** 生成时对应的路网 bake 版本；路网几何变了必须重算点位。 */
  road: string;
  lights: { x: number; z: number; y: number; a: number }[];
  guardrails: GuardrailPlan[];
}

export interface GuardrailPlan {
  p: number[][];
  e: number[];
  h0: number;
  h1: number;
  /** 0 = 只画波形梁；±1 = 桥梁/路堤规格，额外两道横杆 */
  side: number;
}

export class Props {
  geo: Geo;
  roads: RoadNetwork;
  group = new THREE.Group();
  private streetLights: THREE.InstancedMesh[] = [];
  private streetMat: THREE.MeshStandardMaterial;
  /** 构建期 bake 的输入（路灯点位 / 护栏折线），可在浏览器里导出后复用。 */
  lightPoints: { x: number; z: number; y: number; a: number }[] = [];
  guardrailPlan: GuardrailPlan[] = [];
  private capturePlan: boolean;

  constructor(geo: Geo, roads: RoadNetwork, bake?: PropsBake | null) {
    this.geo = geo;
    this.roads = roads;
    this.streetMat = new THREE.MeshStandardMaterial({
      color: 0x2d2f33,
      roughness: 0.7,
      metalness: 0.6,
      emissive: new THREE.Color(0xffb15c),
      emissiveIntensity: 0,
    });
    this.capturePlan =
      !!bake ||
      (typeof location !== 'undefined' && /(?:\?|&)dumpProps=1(?:&|$)/.test(location.search));
    if (bake) {
      this.lightPoints = bake.lights;
      this.guardrailPlan = bake.guardrails;
      this.applyStreetLights(bake.lights);
      this.applyGuardrails(bake.guardrails);
      this.lightPoints = [];
      this.guardrailPlan = [];
      this.buildBridgePiers();
      this.buildTunnels();
      return;
    }
    const t0 = performance.now();
    this.buildStreetLights(this.capturePlan);
    console.info(`[props] lights ${Math.round(performance.now() - t0)}ms`);
    let t = performance.now();
    this.buildGuardrails(this.capturePlan);
    console.info(`[props] guardrails ${Math.round(performance.now() - t)}ms`);
    t = performance.now();
    this.buildBridgePiers();
    console.info(`[props] piers ${Math.round(performance.now() - t)}ms`);
    t = performance.now();
    this.buildTunnels();
    console.info(`[props] tunnels ${Math.round(performance.now() - t)}ms`);
  }

  private buildStreetLights(capture: boolean) {
    const pts: { x: number; z: number; y: number; a: number }[] = [];
    for (const t of this.roads.tokens) {
      if (!/^(primary|secondary|tertiary)$/.test(t.c)) continue;
      if (t.u || t.d < 80) continue;
      const step = t.c === 'tertiary' ? 44 : 34;
      let side = 1;
      for (let s = 18; s < t.d - 12; s += step) {
        const p = this.pointAt(t, s);
        const n = this.normalAt(t, s);
        const x = p[0] + n[0] * side * (t.w / 2 + 1.4);
        const z = p[1] + n[1] * side * (t.w / 2 + 1.4);
        if (this.roads.sample(x, z).onRoad) {
          side *= -1;
          continue;
        }
        const a = Math.atan2(n[0] * side, n[1] * side);
        pts.push({ x, z, y: this.geo.heightAt(x, z), a });
        side *= -1;
      }
    }
    this.applyStreetLights(pts);
    if (capture) this.lightPoints = pts;
  }

  private applyStreetLights(pts: { x: number; z: number; y: number; a: number }[]) {
    if (!pts.length) return;
    const pole = new THREE.CylinderGeometry(0.09, 0.13, 9.2, 5);
    pole.translate(0, 4.6, 0);
    const arm = new THREE.BoxGeometry(0.09, 0.09, 2.6);
    arm.translate(0, 8.9, 1.2);
    const head = new THREE.BoxGeometry(0.42, 0.16, 1.05);
    head.translate(0, 8.78, 2.35);
    const geo = mergeGeos([pole, arm, head]);
    const inst = new THREE.InstancedMesh(geo, this.streetMat, pts.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      v.set(p.x, p.y, p.z);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.a);
      m.compose(v, q, sc);
      inst.setMatrixAt(i, m);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.group.add(inst);
    this.streetLights.push(inst);
    console.info(`[lights] ${pts.length}`);
  }

  private buildGuardrails(capture: boolean) {
    const plan: GuardrailPlan[] = [];
    const direct = capture ? null : new MeshBuilder();
    for (const t of this.roads.tokens) {
      const bridge = t.b && t.d > 25;
      // 未打 bridge 标签、但路基比原地面高 2.5m 以上：路堤（基围）或高架引道，
      // 临空侧必须有护栏，否则看上去是一块悬空的沥青板。
      const emb =
        !t.b &&
        !t.u &&
        (t.fill ?? 0) > 2.5 &&
        /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified)$/.test(t.c);
      const highway = /^(motorway|trunk)$/.test(t.c);
      if (!bridge && !highway && !emb) continue;
      if (t.u || t.c === 'footway' || t.c === 'pedestrian') continue;
      // 桥 / 高架 / 路堤（基围）都是临空面，护栏按桥的规格做；普通高速用波形梁。
      const h0 = bridge || emb ? 0.75 : 0.42;
      const h1 = bridge || emb ? 1.4 : 0.78;
      // 护栏必须站在路面（含路肩）的外缘，不能扎在路肩中间。
      const grSh = shoulderWidthFor(t.c, t.b, t.u, t.w);
      for (const side of [-1, 1]) {
        // 逐段裁：护栏以前整条画，跨到并行辅路/对向幅上就是一根插进车道里的栏杆。
        for (const run of this.guardrailRuns(t, side * (t.w / 2 + grSh - 0.18))) {
          const s = bridge || emb ? side : 0;
          if (direct) this.applyGuardrailRun(direct, run.p, run.e, h0, h1, s);
          else plan.push({ p: run.p, e: run.e, h0, h1, side: s });
        }
      }
    }
    if (direct) {
      this.finishGuardrails(direct);
    } else {
      this.guardrailPlan = plan;
      this.applyGuardrails(plan);
    }
    console.info(`[guardrails] ${plan.length} 段`);
  }

  private applyGuardrails(plan: GuardrailPlan[]) {
    const b = new MeshBuilder();
    for (const run of plan) {
      this.applyGuardrailRun(b, run.p, run.e, run.h0, run.h1, run.side);
    }
    this.finishGuardrails(b);
  }

  private applyGuardrailRun(b: MeshBuilder, p: number[][], e: number[], h0: number, h1: number, side: number) {
    this.addVerticalRibbon(b, p, e, 0, h0, h1);
    if (side) {
      this.addVerticalRibbon(b, p, e, side * -0.16, 1.0, 1.18);
      this.addVerticalRibbon(b, p, e, 0, 0.08, 0.2);
    }
  }

  private finishGuardrails(b: MeshBuilder) {
    if (!b.count) return;
    const g = b.build();
    const mat = new THREE.MeshStandardMaterial({ color: 0xb9b7ae, roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(g, mat);
    this.group.add(mesh);
  }

  /** 把护栏中心线裁成“不压到别的车行道”的连续段。 */
  private guardrailRuns(t: Tokens, offset: number) {
    const pts = t.p;
    const elev = t.elev;
    const n = pts.length;
    const runs: { p: number[][]; e: number[] }[] = [];
    let cp: number[][] = [];
    let ce: number[] = [];
    const flush = () => {
      if (cp.length >= 2) runs.push({ p: cp, e: ce });
      cp = [];
      ce = [];
    };
    const at = (i: number) => {
      const a = pts[Math.max(0, i - 1)];
      const c = pts[Math.min(n - 1, i + 1)];
      let nx = -(c[1] - a[1]);
      let nz = c[0] - a[0];
      const l = Math.hypot(nx, nz) || 1;
      nx /= l;
      nz /= l;
      return [pts[i][0] + nx * offset, pts[i][1] + nz * offset];
    };
    for (let i = 0; i < n; i++) {
      const q = at(i);
      if (this.roads.isOnOtherCarriageway(q[0], q[1], t)) flush();
      else {
        cp.push(q);
        ce.push(elev[i] ?? 0);
      }
      if (i < n - 1) {
        const qn = at(i + 1);
        if (this.roads.isOnOtherCarriageway((q[0] + qn[0]) / 2, (q[1] + qn[1]) / 2, t)) flush();
      }
    }
    flush();
    return runs;
  }

  private addVerticalRibbon(b: MeshBuilder, pts: number[][], elev: number[], offset: number, y0: number, y1: number) {
    const base = b.count;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)];
      const c = pts[Math.min(n - 1, i + 1)];
      let nx = -(c[1] - a[1]);
      let nz = c[0] - a[0];
      const l = Math.hypot(nx, nz) || 1;
      nx /= l;
      nz /= l;
      const x = pts[i][0] + nx * offset;
      const z = pts[i][1] + nz * offset;
      b.vertex(x, elev[i] + y0, z, 0, 0);
      b.vertex(x, elev[i] + y1, z, 1, 0);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + i * 2;
      b.quad(a, a + 2, a + 3, a + 1);
    }
  }

  private buildBridgePiers() {
    const b = new MeshBuilder();
    let n = 0;
    for (const t of this.roads.tokens) {
      // OSM 里大量立交/高架没有 bridge 标签，只是把 way 画在高于地面的位置。
      // 这类“填方 >6m”的机动车道按高架处理：补桥墩，避免整块沥青悬空。
      const viaduct =
        !t.b && !t.u && (t.fill ?? 0) > 6 && t.d > 120 &&
        /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified)$/.test(t.c);
      if ((!t.b && !viaduct) || t.u || t.d < 60) continue;
      const step = t.b ? 58 : 90;
      for (let s = step * 0.55; s < t.d - 4; s += step) {
        const p = this.pointAt(t, s);
        // 桥面标高取自 sample()（已含 ROAD_LIFT）；旧值 0.36 是旧路面基准，
        // 会让桥墩顶埋进桥面 0.3m，梁底与墩顶之间露出缝隙。
        const deck = this.roads.sample(p[0], p[1]).y - ROAD_LIFT;
        const ground = this.geo.isWater(p[0], p[1])
          ? this.geo.waterLevelAt(p[0], p[1])
          : this.geo.heightAt(p[0], p[1]);
        const bottom = ground - 2.0;
        const h = deck - 0.55 - bottom;
        if (h < 2.0) continue;
        // 墩位落在下层车行道上时直接跳过（高架跨路口的常规做法是把墩摆在中央分隔带，
        // 摆不下就加大跨径）。20m 地形网格与 6m 路基的错位会让「看起来在草地上」的墩
        // 实际压在下面那条路上，所以按真实路面判定而不是按地面高度猜。
        const under = this.roads.sample(p[0], p[1], ground + 1);
        if (under.onRoad && under.token !== t && under.y < deck - 2.5) continue;
        this.addBox(b, p[0], bottom, p[1], 2.4, h, 2.4, this.roads.headingAt(t, 1));
        n++;
      }

      // 桥台：桥面比地面高出 1.5m 以上时，两端补一堵挡土墙。
      // 62m 级的短桥按 58m 间距只有 1 根墩，没有桥台时桥面看起来就是「插进土里」，
      // 立不起来也看不出是桥。
      if (t.b && t.d >= 8) {
        for (const s of [1.2, t.d - 1.2]) {
          const p = this.pointAt(t, s);
          const deck = this.roads.sample(p[0], p[1]).y - ROAD_LIFT;
          const ground = this.geo.isWater(p[0], p[1])
            ? this.geo.waterLevelAt(p[0], p[1])
            : this.geo.heightAt(p[0], p[1]);
          const h = deck - 0.55 - (ground - 1.5);
          if (h < 1.5) continue;
          this.addBox(b, p[0], ground - 1.5, p[1], t.w + 1.0, h, 1.8, this.roads.headingAt(t, 1));
          n++;
        }
      }
    }
    if (!b.count) return;
    const mesh = new THREE.Mesh(
      b.build(),
      new THREE.MeshStandardMaterial({ color: 0x8f8d86, roughness: 0.9, metalness: 0.05 })
    );
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    this.group.add(mesh);
    console.info(`[bridge piers] ${n} 根`);
  }

  private buildTunnels() {
    const wall = new MeshBuilder();
    const ceil = new MeshBuilder();
    const concrete = new MeshBuilder();
    const portal = new MeshBuilder();
    const trim = new MeshBuilder();
    const dark = new MeshBuilder();
    const signs: { x: number; y: number; z: number; rot: number; text: string }[] = [];
    const lampPos: { x: number; z: number; y: number; a: number }[] = [];
    const cover = new MeshBuilder();
    const tunnelTokens = this.roads.tokens.filter((x) => x.u);
    const otherTunnelNear = (x: number, z: number, self: any) => tunnelTokens.some((o) => {
      if (o === self) return false;
      for (const p of o.p) if (Math.hypot(p[0] - x, p[1] - z) < 4.5) return true;
      return false;
    });
    for (const t of this.roads.tokens) {
      if (!t.u || !t.tunnelKind) continue;
      // 洞顶若已经高出口两端地面，说明这条“明挖隧道”实际只是一段普通路基/桥头，
      // 再画箱体、覆土和洞门就会浮在路面旁。直接不画，保留道路本身即可。
      if (t.tunnelKind === 'cut' && t.coverTop != null) {
        const p0 = t.p[0];
        const p1 = t.p[t.p.length - 1];
        const g = Math.min(this.geo.groundAt(p0[0], p0[1]), this.geo.groundAt(p1[0], p1[1]));
        if (t.coverTop > g + 0.35) continue;
      }
      const half = t.w / 2 + 0.35;
      const clearance = t.clearance || 5.6;
      const a = Math.max(0, Math.min(t.d, t.portalA ?? 0));
      const b = Math.max(a + 2, Math.min(t.d, t.portalB ?? t.d));
      const pointAt = (s: number) => this.roads.pointAtDist(t, s);
      const angleAt = (s: number) => {
        const p = pointAt(s);
        const q = pointAt(Math.min(t.d, s + 2.5));
        return Math.atan2(q[0] - p[0], -(q[1] - p[1]));
      };

      // 暗埋段：两侧连续衬砌 + 顶板 + 顶板下的暗色顶棚。
      for (let s = a; s < b - 0.01; s += 18) {
        const s2 = Math.min(b, s + 18);
        const p = pointAt(s);
        const q = pointAt(s2);
        const e1 = this.roads.elevAtDist(t, s);
        const e2 = this.roads.elevAtDist(t, s2);
        const r1 = e1 + clearance;
        const r2 = e2 + clearance;
        let nx = -(q[1] - p[1]);
        let nz = q[0] - p[0];
        const nl = Math.hypot(nx, nz) || 1;
        nx /= nl;
        nz /= nl;
        // 内衬墙
        for (const side of [-1, 1]) {
          const ax = p[0] + nx * half * side;
          const az = p[1] + nz * half * side;
          const bx = q[0] + nx * half * side;
          const bz = q[1] + nz * half * side;
          const v = wall.count;
          wall.vertex(ax, e1 - 0.05, az, 0, 0);
          wall.vertex(ax, r1, az, 0, 1);
          wall.vertex(bx, r2, bz, 1, 1);
          wall.vertex(bx, e2 - 0.05, bz, 1, 0);
          wall.quad(v, v + 1, v + 2, v + 3);
        }
        // 顶棚（暗色，避免从洞内看到天空）
        const cv = ceil.count;
        const ax = p[0] - nx * half;
        const az = p[1] - nz * half;
        const bx = q[0] - nx * half;
        const bz = q[1] - nz * half;
        const cx = q[0] + nx * half;
        const cz = q[1] + nz * half;
        const dx = p[0] + nx * half;
        const dz = p[1] + nz * half;
        ceil.vertex(ax, r1 - 0.02, az);
        ceil.vertex(bx, r2 - 0.02, bz);
        ceil.vertex(cx, r2 - 0.02, cz);
        ceil.vertex(dx, r1 - 0.02, dz);
        ceil.quad(cv, cv + 1, cv + 2, cv + 3);
        // 顶板结构：比洞宽 1.4m 的混凝土板，顶面高出衬砌 0.75m
        const mx = (p[0] + q[0]) / 2;
        const mz = (p[1] + q[1]) / 2;
        const seg = Math.hypot(q[0] - p[0], q[1] - p[1]) + 0.15;
        this.addBox(concrete, mx, (r1 + r2) / 2, mz, half * 2 + 4.0, 0.8, seg, angleAt(s));
        // 明挖段必须有覆土/绿化拱顶，否则从外侧看就是一个放在地面上的混凝土盒子。
        // 覆土顶不压过地面道路：最多到原地面上方 12cm。
        if (t.tunnelKind === 'cut') {
          // 必须读地面场 `groundAt`，不能读原始 DEM `heightAt`：
          // Terrain 用的是 groundAt（城区被道路走廊压过、广场被整平过），
          // 两者能差 1~2m，覆盖层就会在视觉上高出/低于周边地面一条。
          // 取整段（两端 + 中点）的最低地面：只取中点时，洞口附近地面抬高的
          // 那一小段会把覆土顶抬到 7.6m，而上方罗隐路只有 6.8m —— 覆土箱体
          // 直接把十字东臂埋掉。用最低地面封顶，覆土永远不高于它穿过的道路。
          const ground = Math.min(
            this.geo.groundAt(p[0], p[1]),
            this.geo.groundAt(q[0], q[1]),
            this.geo.groundAt(mx, mz)
          );
          const roof = (r1 + r2) / 2 + 0.4;
          let top = Math.max(roof + 0.8, ground - 0.12);
          // 上方有地面道路时，覆土顶必须压在道路路面以下。`groundAt` 在洞口
          // 附近会被地形抬高到 7.6m，而罗隐路只有 6.8m —— 只按地面封顶仍会
          // 把十字东臂埋进绿箱。沿本段采样真实地面路（u=0），取最低路面再降 12cm。
          let roadCap = Infinity;
          // 不只采隧道中心线：覆土还向两侧各放 9m 草坡，罗隐路常常正好从
          // 侧坡上方穿过。中心线采样会漏掉它，绿坡仍会把十字东臂盖住。
          for (let k = 0; k <= 6; k++) {
            const cx = p[0] + (q[0] - p[0]) * (k / 6);
            const cz = p[1] + (q[1] - p[1]) * (k / 6);
            for (const side of [-1, 0, 1]) {
              for (const off of [0, half + 3, half + 8]) {
                const px = cx + nx * side * off;
                const pz = cz + nz * side * off;
                const hit = this.roads.sample(px, pz, 20);
                if (hit.onRoad && !hit.tunnel && hit.y > roof + 0.2) {
                  roadCap = Math.min(roadCap, hit.y);
                }
              }
            }
          }
          if (Number.isFinite(roadCap)) top = Math.min(top, roadCap - 0.12);
          const h = top - roof;
          if (h > 0.25) this.addBox(cover, mx, roof + h / 2, mz, half * 2 + 9.0, h, seg + 0.2, angleAt(s));
          // 覆土两侧的草坡：把混凝土箱体的竖直侧面盖住，外侧看是路堤，不是盒子。
          for (const side of [-1, 1]) {
            const tx1 = p[0] + nx * (half + 4.45) * side;
            const tz1 = p[1] + nz * (half + 4.45) * side;
            const tx2 = q[0] + nx * (half + 4.45) * side;
            const tz2 = q[1] + nz * (half + 4.45) * side;
            const fx1 = p[0] + nx * (half + 9.5) * side;
            const fz1 = p[1] + nz * (half + 9.5) * side;
            const fx2 = q[0] + nx * (half + 9.5) * side;
            const fz2 = q[1] + nz * (half + 9.5) * side;
            const gy1 = Math.min(this.geo.groundAt(fx1, fz1) - 0.06, top - 0.6);
            const gy2 = Math.min(this.geo.groundAt(fx2, fz2) - 0.06, top - 0.6);
            if (top < gy1 + 0.2 || top < gy2 + 0.2) continue;
            const v = cover.count;
            cover.vertex(tx1, top, tz1);
            cover.vertex(tx2, top, tz2);
            cover.vertex(fx2, gy2, fz2);
            cover.vertex(fx1, gy1, fz1);
            cover.quad(v, v + 1, v + 2, v + 3);
          }
        }
        // 顶灯：双排、4.2m 长灯带，沿隧道每 18m 一组，避免洞内一片死黑。
        for (const side of [-1, 1]) {
          lampPos.push({
            x: mx + nx * 2.2 * side,
            z: mz + nz * 2.2 * side,
            y: (r1 + r2) / 2 - 0.16,
            a: angleAt(s),
          });
        }
      }

      // 洞口：端墙不再是一整块平水泥板，拆成门柱、浅色石材门脸、压顶和暗色凹槽。
      for (const end of [0, 1]) {
        const s = end === 0 ? a : b;
        const p = pointAt(s);
        const ang = angleAt(s);
        const e = this.roads.elevAtDist(t, s);
        // OSM 把一条长隧道拆成多个 tunnel=yes 的 way；每个 way 两端都建洞门，
        // 洞内就会每隔几十米出现一道假门。只在没有相邻隧道 way 的真正洞口建门。
        if (otherTunnelNear(p[0], p[1], t)) continue;
        const roof = e + clearance;
        const fw = t.w / 2 + 2.9;
        const ox = Math.sin(ang) * (end === 0 ? -1 : 1);
        const oz = -Math.cos(ang) * (end === 0 ? -1 : 1);
        // 左右门柱
        for (const side of [-1, 1]) {
          const nx = Math.cos(ang) * side;
          const nz = Math.sin(ang) * side;
          const px = p[0] + nx * (half + 1.65);
          const pz = p[1] + nz * (half + 1.65);
          this.addBox(portal, px, e - 0.55, pz, 1.65, clearance + 2.05, 1.55, ang);
        }
        // 端墙主体：压低到 1.9m，宽度只比洞门宽 1.2m，上面再加浅色门脸和压顶。
        this.addBox(portal, p[0], roof + 0.62, p[1], fw * 2, 1.85, 1.35, ang);
        // 浅色石材门脸：凸出端墙 18cm，把洞口上沿压成一条清楚的横带。
        this.addBox(trim, p[0], roof + 0.12, p[1], t.w + 0.7, 0.48, 1.58, ang);
        // 暗色凹槽：洞口上沿的阴影线，近看不再是水泥槽口。
        this.addBox(dark, p[0], roof - 0.06, p[1], t.w - 0.5, 0.14, 0.66, ang);
        // 压顶
        this.addBox(trim, p[0], roof + 1.58, p[1], fw * 2 + 0.35, 0.22, 1.5, ang);
        // 洞门两侧的翼墙：用外扩的斜面挡墙收住路堤，不再做两个方盒子。
        for (const side of [-1, 1]) {
          const nx = Math.cos(ang) * side;
          const nz = Math.sin(ang) * side;
          const t0x = p[0] + nx * (half + 1.65);
          const t0z = p[1] + nz * (half + 1.65);
          const t1x = p[0] + nx * (half + 5.0) + ox * 8.0;
          const t1z = p[1] + nz * (half + 5.0) + oz * 8.0;
          const top0 = e + clearance + 0.75;
          const top1 = e + 1.0;
          const bot = e - 0.5;
          const v = portal.count;
          portal.vertex(t0x, top0, t0z);
          portal.vertex(t0x, bot, t0z);
          portal.vertex(t1x, bot, t1z);
          portal.vertex(t1x, top1, t1z);
          portal.quad(v, v + 1, v + 2, v + 3);
        }
        // 洞门名牌：有名字的隧道都挂，不按长度筛；只有无名短支路才省掉。
        if (t.n || t.d > 150) {
          const raw = (t.n || '隧道').replace(/隧道$/, '');
          signs.push({
            x: p[0] + ox * 0.78,
            y: roof + 1.03,
            z: p[1] + oz * 0.78,
            rot: end === 0 ? -ang : Math.PI - ang,
            text: `${raw}隧道`,
          });
        }
      }

      // 明挖/下沉式：敞开引道两侧连续挡墙，高度跟随原始地面，车在墙内下坡。
      if (t.tunnelKind === 'cut') {
        const spans: [number, number][] = [[0, a], [b, t.d]];
        for (const [s0, s1] of spans) {
          if (s1 - s0 < 2) continue;
          for (let s = s0; s < s1 - 0.01; s += 10) {
            const s2 = Math.min(s1, s + 10);
            const p = pointAt(s);
            const q = pointAt(s2);
            const e1 = this.roads.elevAtDist(t, s);
            const e2 = this.roads.elevAtDist(t, s2);
            let nx = -(q[1] - p[1]);
            let nz = q[0] - p[0];
            const nl = Math.hypot(nx, nz) || 1;
            nx /= nl;
            nz /= nl;
            for (const side of [-1, 1]) {
              const ax = p[0] + nx * (half + 1.15) * side;
              const az = p[1] + nz * (half + 1.15) * side;
              const bx = q[0] + nx * (half + 1.15) * side;
              const bz = q[1] + nz * (half + 1.15) * side;
              const top1 = Math.max(e1 + 1.1, this.geo.groundAt(ax, az) + 0.15);
              const top2 = Math.max(e2 + 1.1, this.geo.groundAt(bx, bz) + 0.15);
              const wt1 = Math.min(e1 + 9, top1);
              const wt2 = Math.min(e2 + 9, top2);
              const v = wall.count;
              wall.vertex(ax, e1 - 0.3, az, 0, 0);
              wall.vertex(ax, wt1, az, 0, 1);
              wall.vertex(bx, wt2, bz, 1, 1);
              wall.vertex(bx, e2 - 0.3, bz, 1, 0);
              wall.quad(v, v + 1, v + 2, v + 3);
              const segLen = Math.hypot(bx - ax, bz - az);
              const top = (wt1 + wt2) / 2;
              const ang = Math.atan2(bx - ax, -(bz - az));
              this.addBox(concrete, (ax + bx) / 2, top + 0.08, (az + bz) / 2, 0.55, 0.18, segLen + 0.12, ang);
              // 挡墙竖向分缝：把整面光水泥墙切成 10m 一块的板，近看不像一条灰槽。
              const jt = Math.min(wt1, wt2);
              this.addBox(dark, ax - nx * 0.02 * side, (e1 + jt) / 2, az - nz * 0.02 * side, 0.055, Math.max(0.3, jt - e1 - 0.12), 0.06, ang);
            }
          }
        }
      }
    }
    // 下沉隧道敞开引道：洞门外的路槽两侧连续挡墙。
    // 旧实现只在隧道 token 内部画敞开段，而 OSM 的 tunnel 范围只覆盖闭口段，
    // 引道落在普通道路 token 上，于是路压低了、两侧却是敞开的地面。
    const trenchAt = (t: any, s: number) => {
      const tr: number[] | undefined = t.trench;
      if (!tr || !tr.length) return 0;
      const f = Math.max(0, Math.min(tr.length - 1, (s / Math.max(1, t.d)) * (tr.length - 1)));
      const i = Math.floor(f);
      const j = Math.min(tr.length - 1, i + 1);
      return tr[i] + (tr[j] - tr[i]) * (f - i);
    };
    for (const t of this.roads.tokens) {
      if (!t.trench) continue;
      const half = t.w / 2 + 1.15;
      for (let s = 0; s < t.d - 0.01; s += 10) {
        const s2 = Math.min(t.d, s + 10);
        const d1 = trenchAt(t, s), d2 = trenchAt(t, s2);
        if (d1 < 0.25 && d2 < 0.25) continue;
        const p = this.roads.pointAtDist(t, s);
        const q = this.roads.pointAtDist(t, s2);
        const e1 = this.roads.elevAtDist(t, s);
        const e2 = this.roads.elevAtDist(t, s2);
        let nx = -(q[1] - p[1]);
        let nz = q[0] - p[0];
        const nl = Math.hypot(nx, nz) || 1;
        nx /= nl; nz /= nl;
        const ang = Math.atan2(q[0] - p[0], -(q[1] - p[1]));
        const segLen = Math.hypot(q[0] - p[0], q[1] - p[1]);
        for (const side of [-1, 1]) {
          const ax = p[0] + nx * half * side;
          const az = p[1] + nz * half * side;
          const bx = q[0] + nx * half * side;
          const bz = q[1] + nz * half * side;
          const top1 = Math.min(e1 + 9, Math.max(e1 + 0.9, this.geo.groundAt(ax, az) + 0.15));
          const top2 = Math.min(e2 + 9, Math.max(e2 + 0.9, this.geo.groundAt(bx, bz) + 0.15));
          if (top1 - e1 < 0.35 && top2 - e2 < 0.35) continue;
          const v = wall.count;
          wall.vertex(ax, e1 - 0.3, az, 0, 0);
          wall.vertex(ax, top1, az, 0, 1);
          wall.vertex(bx, top2, bz, 1, 1);
          wall.vertex(bx, e2 - 0.3, bz, 1, 0);
          wall.quad(v, v + 1, v + 2, v + 3);
          const top = (top1 + top2) / 2;
          this.addBox(concrete, (ax + bx) / 2, top + 0.08, (az + bz) / 2, 0.55, 0.18, segLen + 0.12, ang);
          const jt = Math.min(top1, top2);
          this.addBox(dark, ax - nx * 0.02 * side, (e1 + jt) / 2, az - nz * 0.02 * side, 0.055, Math.max(0.3, jt - e1 - 0.12), 0.06, ang);
        }
      }
    }
    if (wall.count) {
      const g = wall.build();
      const m = new THREE.MeshBasicMaterial({ color: 0x777770, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (ceil.count) {
      const g = ceil.build();
      const m = new THREE.MeshBasicMaterial({ color: 0x3b3b37, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      this.group.add(mesh);
    }
    if (concrete.count) {
      const g = concrete.build();
      const m = new THREE.MeshStandardMaterial({ color: 0x8c8b84, roughness: 0.95, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (portal.count) {
      const g = portal.build();
      const m = new THREE.MeshStandardMaterial({ color: 0x7b7971, roughness: 0.92, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (trim.count) {
      const g = trim.build();
      const m = new THREE.MeshStandardMaterial({ color: 0xb8b4a8, roughness: 0.86, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (dark.count) {
      const g = dark.build();
      const m = new THREE.MeshBasicMaterial({ color: 0x22221f, side: THREE.DoubleSide });
      this.group.add(new THREE.Mesh(g, m));
    }
    if (signs.length) {
      // 同一座隧道/同一条路的多块名牌共用一张贴图，合并成一个 mesh；
      // 既保留每条有名隧道的名字，又不为每块牌子单独占一个 draw call。
      const groups = new Map<string, MeshBuilder>();
      for (const s of signs) {
        let b = groups.get(s.text);
        if (!b) {
          b = new MeshBuilder();
          groups.set(s.text, b);
        }
        const c = Math.cos(s.rot), sn = Math.sin(s.rot);
        const w = 5.4, h = 0.95;
        const base = b.count;
        for (const [lx, ly, u, v] of [[-w / 2, -h / 2, 0, 0], [w / 2, -h / 2, 1, 0], [w / 2, h / 2, 1, 1], [-w / 2, h / 2, 0, 1]]) {
          b.vertex(s.x + lx * c, s.y + ly, s.z - lx * sn, u, v, 0, 0, 1);
        }
        b.quad(base, base + 1, base + 2, base + 3);
      }
      for (const [text, b] of groups) {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 96;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#18252c';
        ctx.fillRect(0, 0, 512, 96);
        ctx.strokeStyle = '#cfc9b6';
        ctx.lineWidth = 5;
        ctx.strokeRect(7, 7, 498, 82);
        ctx.fillStyle = '#eee9d9';
        ctx.font = 'bold 46px "Microsoft YaHei", "Noto Sans SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, 256, 50);
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, transparent: false });
        this.group.add(new THREE.Mesh(b.build(), mat));
      }
    }
    if (cover.count) {
      const g = cover.build();
      const m = new THREE.MeshStandardMaterial({ color: 0x3f4a28, roughness: 0.98 });
      const mesh = new THREE.Mesh(g, m);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (lampPos.length) {
      // 灯带不用 PointLight，避免隧道里几十盏实时光把帧率拖死；用自发光小体块表示。
      const lampGeo = new THREE.BoxGeometry(0.25, 0.08, 4.2);
      const lampMat = new THREE.MeshBasicMaterial({ color: 0xffe7b0 });
      const inst = new THREE.InstancedMesh(lampGeo, lampMat, lampPos.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const v = new THREE.Vector3();
      const s = new THREE.Vector3(1, 1, 1);
      for (let i = 0; i < lampPos.length; i++) {
        const p = lampPos[i];
        v.set(p.x, p.y, p.z);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.a);
        m.compose(v, q, s);
        inst.setMatrixAt(i, m);
      }
      this.group.add(inst);
    }
    this.buildRoundabouts();
  }

  private buildRoundabouts() {
    if (!this.roads.roundabouts.length) return;
    const grass = new THREE.MeshStandardMaterial({ color: 0x4a5a28, roughness: 0.98 });
    const curb = new THREE.MeshStandardMaterial({ color: 0x9b9a92, roughness: 0.9 });
    for (const rb of this.roads.roundabouts) {
      const island = rb.r - rb.w / 2 - 0.6;
      if (island < 2.2) continue;
      const inner = rb.r - rb.w / 2;
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(island, island, 0.28, 96), grass);
      disc.position.set(rb.x, rb.y + 0.058, rb.z);
      disc.receiveShadow = true;
      this.group.add(disc);
      // 路缘石从草坡一直铺到环道内边缘，宽度按实际间隙，避免出现一圈悬空缝。
      const ring = new THREE.Mesh(new THREE.RingGeometry(island, inner - 0.02, 96), curb);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(rb.x, rb.y + 0.258, rb.z);
      ring.receiveShadow = true;
      this.group.add(ring);
      // 路缘立面
      const face = new THREE.Mesh(new THREE.CylinderGeometry(inner - 0.02, inner - 0.02, 0.2, 96, 1, true), curb);
      face.position.set(rb.x, rb.y + 0.158, rb.z);
      this.group.add(face);
      // 中心岛灌木，避免所有环岛都是一块空草地
      const bushGeo = new THREE.SphereGeometry(1, 7, 5);
      const bushMat = new THREE.MeshStandardMaterial({ color: 0x37471e, roughness: 1 });
      const count = Math.max(2, Math.min(9, Math.floor(island / 7)));
      const inst = new THREE.InstancedMesh(bushGeo, bushMat, count);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const v = new THREE.Vector3();
      const s = new THREE.Vector3();
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + 0.6;
        const rad = island * (0.28 + 0.42 * ((i * 37) % 100) / 100);
        v.set(rb.x + Math.cos(a) * rad, rb.y + 0.278, rb.z + Math.sin(a) * rad);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
        const sc = 0.8 + ((i * 53) % 100) / 220;
        s.set(sc * 1.25, sc, sc * 1.25);
        m.compose(v, q, s);
        inst.setMatrixAt(i, m);
      }
      inst.castShadow = true;
      this.group.add(inst);
    }
  }

  setTimeOfDay(mode: string) {
    const night = mode === 'night';
    const dusk = mode === 'dusk';
    this.streetMat.emissiveIntensity = night ? 2.2 : dusk ? 0.9 : 0;
    for (const m of this.streetLights) {
      (m.material as THREE.MeshStandardMaterial).needsUpdate = true;
    }
  }

  private addBox(b: MeshBuilder, x: number, y: number, z: number, w: number, h: number, d: number, ry: number) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    const pts = [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [w / 2, d / 2],
      [-w / 2, d / 2],
    ].map(([px, pz]) => [x + px * c - pz * s, z + px * s + pz * c]);
    const base = b.count;
    for (let i = 0; i < 4; i++) b.vertex(pts[i][0], y, pts[i][1]);
    for (let i = 0; i < 4; i++) b.vertex(pts[i][0], y + h, pts[i][1]);
    b.quad(base, base + 1, base + 2, base + 3);
    b.quad(base + 4, base + 7, base + 6, base + 5);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      b.quad(base + i, base + 4 + i, base + 4 + j, base + j);
    }
  }

  private pointAt(t: { p: number[][] }, s: number) {
    let acc = 0;
    for (let i = 1; i < t.p.length; i++) {
      const l = Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
      if (acc + l >= s) {
        const k = (s - acc) / l;
        return [t.p[i - 1][0] + (t.p[i][0] - t.p[i - 1][0]) * k, t.p[i - 1][1] + (t.p[i][1] - t.p[i - 1][1]) * k];
      }
      acc += l;
    }
    return t.p[t.p.length - 1];
  }

  private normalAt(t: { p: number[][] }, s: number) {
    let acc = 0;
    for (let i = 1; i < t.p.length; i++) {
      const dx = t.p[i][0] - t.p[i - 1][0];
      const dz = t.p[i][1] - t.p[i - 1][1];
      const l = Math.hypot(dx, dz);
      if (acc + l >= s) return [-dz / l, dx / l];
      acc += l;
    }
    return [0, 1];
  }
}

function mergeGeos(geos: THREE.BufferGeometry[]) {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let off = 0;
  for (const g of geos) {
    const p = g.attributes.position.array;
    const n = g.attributes.normal.array;
    const u = g.attributes.uv?.array || [];
    for (let i = 0; i < p.length; i++) pos.push(p[i] as number);
    for (let i = 0; i < n.length; i++) nor.push(n[i] as number);
    for (let i = 0; i < u.length; i++) uv.push(u[i] as number);
    const index = g.index;
    if (index) for (let i = 0; i < index.count; i++) idx.push((index.getX(i) as number) + off);
    else for (let i = 0; i < p.length / 3; i++) idx.push(i + off);
    off += p.length / 3;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  if (uv.length) out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setIndex(idx);
  return out;
}
