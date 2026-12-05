import * as THREE from 'three';
import { Geo } from '../geo';
import { MeshBuilder } from '../geom';
import { RoadNetwork, shoulderWidthFor, ROAD_LIFT } from '../road/RoadNetwork';
import { isVehicleTunnelClass } from '../road/roadSpec';
import type { Tokens } from '../types';

export interface PropsBake {
  schema: number;
  version: string;
  /** 生成时对应的路网 bake 版本；路网几何变了必须重算点位。 */
  road: string;
  lights: { x: number; z: number; y: number; a: number }[];
  guardrails: GuardrailPlan[];
}

/** 灯杆分块边长（米）与可见半径（米）。与 ChunkStream 的 1200 同量级。 */
const LIGHT_CELL = 1200;
const LIGHT_RANGE = 1700;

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
  /** 灯杆分块：一张 InstancedMesh 一块，按距离开关，避免全图 10 万根同屏。 */
  private lightCells: { mesh: THREE.InstancedMesh; cx: number; cz: number }[] = [];
  /** 护栏分块：同灯杆，1 万 5 千段合并成一个 Mesh 是 460 万面。 */
  private guardCells: { mesh: THREE.Mesh; cx: number; cz: number }[] = [];
  private guardMat = new THREE.MeshStandardMaterial({
    color: 0xb9b7ae,
    roughness: 0.55,
    metalness: 0.35,
    side: THREE.DoubleSide,
  });
  private streetMat: THREE.MeshStandardMaterial;
  /** 构建期 bake 的输入（路灯点位 / 护栏折线），可在浏览器里导出后复用。 */
  lightPoints: { x: number; z: number; y: number; a: number }[] = [];
  /**
   * 灯头的世界坐标发光点，按 1200m 分块存扁平 Float32Array（3 float/盏）。
   * 供 LampField 按距离取「路面灯光池」与「光晕点云」——不能每盏灯挂一个
   * Sprite（10 万盏 = 10 万个 draw call），也不能用 PointLight（见 applyStreetLights）。
   */
  lampHeads: { cx: number; cz: number; pos: Float32Array }[] = [];
  guardrailPlan: GuardrailPlan[] = [];
  /** 夜雨光效是否开启（默认关）。影响灯杆自发光强度，见 setTimeOfDay。 */
  private fxEnabled = false;
  private lastMode = 'day';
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
      this.buildPedestrianPortals();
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
    this.buildPedestrianPortals();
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
        // `sample()` 的半宽容差是 half+1.8，而灯杆只在 half+1.4 —— 旧写法
        // “onRoad 就跳过”会把每一条路的每一根灯杆都跳过（实测全图 0 盏灯）。
        // 只跳过“压到别的路上”的点；本 token 的路肩是允许的（就是灯位所在）。
        const hit = this.roads.sample(x, z);
        if (hit.onRoad && hit.token && hit.token !== t) {
          side *= -1;
          continue;
        }
        const a = Math.atan2(n[0] * side, n[1] * side);
        // 桥上的灯必须站在桥面（hit.y），拿地形高度会把 9.2m 灯杆埋进谷底。
        pts.push({ x, z, y: hit.onRoad ? hit.y : this.geo.heightAt(x, z), a });
        side *= -1;
      }
    }
    this.applyStreetLights(pts);
    if (capture) this.lightPoints = pts;
  }

  private applyStreetLights(pts: { x: number; z: number; y: number; a: number }[]) {
    if (!pts.length) return;
    // 杆柱无盖（openEnded）：10 万根灯杆按 44 面算就是 446 万三角面，
    // 一根全景图 1080 万面里快一半是路灯。去掉看不见的柱盖，省 20% 面。
    const pole = new THREE.CylinderGeometry(0.09, 0.13, 9.2, 5, 1, true);
    pole.translate(0, 4.6, 0);
    const arm = new THREE.BoxGeometry(0.09, 0.09, 2.6);
    arm.translate(0, 8.9, 1.2);
    const head = new THREE.BoxGeometry(0.42, 0.16, 1.05);
    head.translate(0, 8.78, 2.35);
    const geo = mergeGeos([pole, arm, head]);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    // 按 1200m 网格分块建 InstancedMesh：全图 10 万根一次画完是 446 万面，
    // 分块后只画相机周围 3×3 块（几百根），远处整块 visibility=false。
    const cells = new Map<string, { cx: number; cz: number; pts: typeof pts }>();
    for (const p of pts) {
      const cx = Math.floor(p.x / LIGHT_CELL), cz = Math.floor(p.z / LIGHT_CELL);
      const k = `${cx},${cz}`;
      let c = cells.get(k);
      if (!c) cells.set(k, (c = { cx, cz, pts: [] }));
      c.pts.push(p);
    }
    for (const c of cells.values()) {
      // 灯头世界坐标：灯头几何在本地 +z 2.35m，随灯杆偏航 a 转过来。
      // 路面反射核与光晕都要「灯在哪」，而不是「杆在哪」。
      const heads = new Float32Array(c.pts.length * 3);
      for (let i = 0; i < c.pts.length; i++) {
        const p = c.pts[i];
        const sa = Math.sin(p.a);
        const ca = Math.cos(p.a);
        heads[i * 3] = p.x + sa * 2.35;
        heads[i * 3 + 1] = p.y + 8.72;
        heads[i * 3 + 2] = p.z + ca * 2.35;
      }
      this.lampHeads.push({ cx: c.cx, cz: c.cz, pos: heads });
      const inst = new THREE.InstancedMesh(geo, this.streetMat, c.pts.length);
      for (let i = 0; i < c.pts.length; i++) {
        const p = c.pts[i];
        v.set(p.x, p.y, p.z);
        q.setFromAxisAngle(up, p.a);
        m.compose(v, q, sc);
        inst.setMatrixAt(i, m);
      }
      inst.instanceMatrix.needsUpdate = true;
      // 实例包围球只按 geometry 算，会整块误剔除；可见性自己按距离管。
      inst.frustumCulled = false;
      inst.castShadow = false;
      inst.receiveShadow = false;
      this.group.add(inst);
      this.streetLights.push(inst);
      this.lightCells.push({ mesh: inst, cx: c.cx, cz: c.cz });
    }
    console.info(`[lights] ${pts.length} in ${cells.size} cells`);
  }

  /** 灯杆/护栏分块可见性：只画相机周围一圈（雾之外的本来也看不见）。 */
  updateStream(px: number, pz: number) {
    if (!this.lightCells.length && !this.guardCells.length) return;
    const R = LIGHT_RANGE;
    const near = (cx: number, cz: number) => {
      const x0 = cx * LIGHT_CELL, z0 = cz * LIGHT_CELL;
      const dx = Math.max(x0 - px, 0, px - (x0 + LIGHT_CELL));
      const dz = Math.max(z0 - pz, 0, pz - (z0 + LIGHT_CELL));
      return dx * dx + dz * dz < R * R;
    };
    for (const c of this.lightCells) {
      const vis = near(c.cx, c.cz);
      if (c.mesh.visible !== vis) c.mesh.visible = vis;
    }
    for (const c of this.guardCells) {
      const vis = near(c.cx, c.cz);
      if (c.mesh.visible !== vis) c.mesh.visible = vis;
    }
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
    // 护栏全图合并成一个 Mesh 时是 460 万三角面（实测），而它是细长条，
    // 远处根本看不见。按 1200m 网格切段分块，只画相机周围一圈。
    const cells = new Map<string, MeshBuilder>();
    const get = (k: string) => {
      let b = cells.get(k);
      if (!b) cells.set(k, (b = new MeshBuilder()));
      return b;
    };
    for (const run of plan) {
      let key = '';
      let cur: number[][] = [];
      let ce: number[] = [];
      const flush = () => {
        if (cur.length >= 2) this.applyGuardrailRun(get(key), cur, ce, run.h0, run.h1, run.side);
        cur = [];
        ce = [];
      };
      for (let i = 0; i < run.p.length; i++) {
        const p = run.p[i];
        const k = `${Math.floor(p[0] / LIGHT_CELL)},${Math.floor(p[1] / LIGHT_CELL)}`;
        if (k !== key) {
          const last = cur[cur.length - 1];
          const lastE = ce[ce.length - 1];
          flush();
          key = k;
          if (last) {
            cur.push(last);
            ce.push(lastE);
          }
        }
        cur.push(p);
        ce.push(run.e[i] ?? 0);
      }
      flush();
    }
    for (const [k, b] of cells) {
      if (!b.count) continue;
      const mesh = new THREE.Mesh(b.build(), this.guardMat);
      this.group.add(mesh);
      const [cx, cz] = k.split(',').map(Number);
      this.guardCells.push({ mesh, cx, cz });
    }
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
    const mesh = new THREE.Mesh(b.build(), this.guardMat);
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
    // v3 外观层自己画桥（桥面 + 0.85m 梁肋 + 独立桥墩）。
    // v1 这套会额外贴一条最深 10m 的边梁挡板，桥下看就是一堵连续的土黄高墙。
    if ((this.roads as any).road3) {
      console.info('[props] road3 接管桥梁，跳过 v1 桥墩/边梁');
      return;
    }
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
      // 桥面两侧的边梁/挡板。桥面 ribbon 只有顶面，桥台与护栏之间是空的；
      // 从桥侧或相邻桥跨看过去，会直接看穿到背景，形成一条大黑缝。
      // 边梁深度按桥面与桥下最低地面的高差算，不能固定 1.6m：
      // 万福路 10381 桥面 8.35m、桥下地面 4.6m，固定深度只封住上半截，
      // 下半截仍是黑洞，看起来就像地面塌陷。
      {
        const fasciaHalf = t.w / 2 + 0.55;
        let minGround = Infinity;
        for (const p of t.p) minGround = Math.min(minGround, this.geo.heightAt(p[0], p[1]));
        const maxDeck = Math.max(...t.elev) + ROAD_LIFT;
        const fasciaDepth = Math.min(10, Math.max(1.6, maxDeck - minGround + 0.6));
        for (const side of [-1, 1]) {
          this.addVerticalRibbon(b, t.p, t.elev, side * fasciaHalf, -fasciaDepth, ROAD_LIFT - 0.03);
        }
      }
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
      new THREE.MeshStandardMaterial({ color: 0x8f8d86, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide })
    );
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    this.group.add(mesh);
    console.info(`[bridge piers] ${n} 根`);
  }

  private buildTunnels() {
    // 同上：v3 的 vertical3 画洞身两帮/顶板/洞内路面和洞口门框，v1 再画一遍会重面。
    if ((this.roads as any).road3) return;
    const wall = new MeshBuilder();
    const ceil = new MeshBuilder();
    const concrete = new MeshBuilder();
    const portal = new MeshBuilder();
    const trim = new MeshBuilder();
    const dark = new MeshBuilder();
    const signs: { x: number; y: number; z: number; rot: number; text: string }[] = [];
    const lampPos: { x: number; z: number; y: number; a: number }[] = [];
    const cover = new MeshBuilder();
    const tunnelTokens = this.roads.tokens.filter(
      (x) => x.u && !!x.tunnelKind && isVehicleTunnelClass(x.c)
    );
    const otherTunnelNear = (x: number, z: number, self: any) => tunnelTokens.some((o) => {
      if (o === self) return false;
      for (const p of o.p) if (Math.hypot(p[0] - x, p[1] - z) < 4.5) return true;
      return false;
    });
    for (const t of this.roads.tokens) {
      if (!t.u || !t.tunnelKind) continue;
      // 只有车行隧道才建洞门/箱体/覆土。行人通道、车库坡道、地下公交站没有
      // 车行洞口，给它们立 5.6m 高的洞门只会浮在广场上。
      if (!isVehicleTunnelClass(t.c)) continue;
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

      // 衬砌只建在真正埋进地下的段落：洞门附近覆土还没起来，把 26m 宽的
      // 混凝土顶板和内侧墙画出来，就会有两片灰板从山坡里支出来（广佛肇洞口
      // 两侧那两片就是）。从洞口往里找第一个覆土足够的断面才开始。
      const buriedFrom = (from: number, to: number, stepDir: 1 | -1) => {
        // 山岭隧道头顶是 20m 网格插值出来的坡面，必须留 2.6m 覆土才起衬砌，
        // 否则洞口会露出两块灰板。明挖隧道是人工箱体，1.2m 覆土就够压住顶板；
        // 卡 2.6m 会把 9097 这种实际覆土 2.4m 的下穿隧道整段判成“没有洞身”，
        // 车开进去头顶直接是天空，只剩两座孤零零的洞门。
        const need = t.tunnelKind === 'mountain' ? 2.6 : 1.2;
        for (let s = from; stepDir > 0 ? s < to : s > to; s += stepDir * 4) {
          const pp = pointAt(s);
          const g = this.geo.groundAt(pp[0], pp[1]);
          if (g > this.roads.elevAtDist(t, s) + clearance + need) return s;
        }
        return to;
      };
      const aIn0 = buriedFrom(a, b, 1);
      const bIn0 = buriedFrom(b, a, -1);
      // 只铺「洞顶露在地面之上」的那一段；进山以后交给下面的衬砌。
      const exposedEnd = (from: number, to: number, dir: 1 | -1) => {
        for (let s = from; dir > 0 ? s < to : s > to; s += dir * 3) {
          const pp = pointAt(s);
          if (this.geo.groundAt(pp[0], pp[1]) > this.roads.elevAtDist(t, s) + clearance + 0.3) return s;
        }
        return to;
      };
      // 明洞段补完覆土之后，衬砌就从这个「洞顶刚被埋住」的位置开始，不再留裸洞。
      const mountain = t.tunnelKind === 'mountain';
      const gA = mountain ? exposedEnd(a + 1.7, aIn0, 1) : a;
      const gB = mountain ? exposedEnd(b - 1.7, bIn0, -1) : b;
      // 山岭隧道洞口 26m 是路堑（Terrain.carveTunnelOpenings 挖掉了），但那片
      // 地面 `groundAt` 读的是挖之前的地形场，覆土看着够、实际已经被切平 ——
      // 衬砌和顶板就会顺着路堑伸出来，洞口前面顶着个混凝土盒子（广佛肇对向幅）。
      // 所以衬砌必须从明洞段末尾（gA）直接接上，中间不能留裸洞。
      const aIn = mountain ? Math.min(bIn0, Math.max(gA, a + 1.7)) : aIn0;
      const bIn = mountain ? Math.max(aIn + 2, Math.min(gB, b - 1.7)) : bIn0;

      // ── 明洞断面（2026-12-03） ────────────────────────────────────────────
      // 洞口到真正进山之间，常有几十上百米「洞顶还露在地面之上」的段落
      // （广佛肇对向幅近 300m）。这段只留一根混凝土管，就是搁在平地上的灰箱子；
      // 补一块平顶绿板，又成了硬边的绿色台子 —— 两种都试过，都不成立。
      // 真正的明洞是「管身 + 结构顶板 + 覆土 + 两侧 1:1.5 放坡」的路堤断面，
      // 前端由端墙（挡土墙）收头，顶面接回地形。
      const capHalf = half + 1.05; // 顶面半宽：必须宽出拱圈外缘，土才盖得住墙
      const coverUp = 1.15; // 覆土顶面高出洞顶（顶板 0.4 + 土层 0.75）：留出洞口上方那一道草皮
      const slopeK = 1.2; // 放坡 1:1.2（路堤填方常规值，太缓会把洞口摊成一片草坡）
      // 坡脚：沿法向找「1:1.2 坡面」与真实地面的交点（二分逼近）。
      // 横向最多 8m：地形网格是 20m，放开到 20m 会把端墙摊成一片平缓的斜板
      // （x2 视角那两片「绿翼」就是这么来的）；拿不到就把边放在 8m 处的地面上。
      const footOf = (px: number, pz: number, nx2: number, nz2: number, side: number, topY: number) => {
        let prevOff = capHalf;
        for (let off = capHalf + 1.2; off <= capHalf + 8; off += 1.2) {
          const gy = this.geo.groundAt(px + nx2 * side * off, pz + nz2 * side * off);
          if (gy >= topY - (off - capHalf) / slopeK) {
            let lo = prevOff;
            let hi = off;
            for (let i = 0; i < 6; i++) {
              const mid = (lo + hi) / 2;
              const my = topY - (mid - capHalf) / slopeK;
              const mg = this.geo.groundAt(px + nx2 * side * mid, pz + nz2 * side * mid);
              if (mg >= my) hi = mid;
              else lo = mid;
            }
            return { off: hi, y: topY - (hi - capHalf) / slopeK };
          }
          prevOff = off;
        }
        const g = this.geo.groundAt(px + nx2 * side * prevOff, pz + nz2 * side * prevOff);
        return { off: prevOff, y: g - 0.2 };
      };
      // 四点面：按参考法向自动定绕序。左右放坡、正反两端的朝向一共四种，
      // 手写绕序必错一处（上一版就是这么出现「绿色硬边板」的）。
      const face = (
        b: MeshBuilder,
        a0: number[],
        b0: number[],
        c0: number[],
        d0: number[],
        rx: number,
        ry: number,
        rz: number
      ) => {
        const ux = b0[0] - a0[0];
        const uy = b0[1] - a0[1];
        const uz = b0[2] - a0[2];
        const vx = c0[0] - a0[0];
        const vy = c0[1] - a0[1];
        const vz = c0[2] - a0[2];
        let nx2 = uy * vz - uz * vy;
        let ny2 = uz * vx - ux * vz;
        let nz2 = ux * vy - uy * vx;
        const nl = Math.hypot(nx2, ny2, nz2) || 1;
        nx2 /= nl;
        ny2 /= nl;
        nz2 /= nl;
        const flip = nx2 * rx + ny2 * ry + nz2 * rz < 0;
        const q0 = flip ? d0 : a0;
        const q1 = flip ? c0 : b0;
        const q2 = flip ? b0 : c0;
        const q3 = flip ? a0 : d0;
        const v0 = b.count;
        const k = flip ? -1 : 1;
        b.vertex(q0[0], q0[1], q0[2], 0, 0, nx2 * k, ny2 * k, nz2 * k);
        b.vertex(q1[0], q1[1], q1[2], 1, 0, nx2 * k, ny2 * k, nz2 * k);
        b.vertex(q2[0], q2[1], q2[2], 1, 1, nx2 * k, ny2 * k, nz2 * k);
        b.vertex(q3[0], q3[1], q3[2], 0, 1, nx2 * k, ny2 * k, nz2 * k);
        b.quad(v0, v0 + 1, v0 + 2, v0 + 3);
      };
      // 洞门端墙：明洞前端必须有挡土的墙，否则覆土就是一圈悬空的绿壳。
      // 墙身外轮廓取「覆土断面本身」（上窄下宽），不是一块大矩形板 ——
      // 矩形板会在拱门后面立成一堵纪念碑，这是上一版最刺眼的问题。
      const headWall = (s: number, outDir: 1 | -1, fL: number, fR: number) => {
        const p = pointAt(s);
        const ang = angleAt(s);
        const e = this.roads.elevAtDist(t, s);
        const ox = Math.sin(ang) * outDir;
        const oz = -Math.cos(ang) * outDir;
        const cs = Math.cos(ang);
        const sn = Math.sin(ang);
        const spring = e + Math.min(2.5, Math.max(1.9, clearance * 0.42));
        const arcB = Math.max(1.4, e + clearance + 0.35 - spring);
        // 洞口必须让开石材压边（拱圈外缘 +0.32），否则墙会咬进亮带
        const holeA = half + 0.05 + 0.85 + 0.37;
        const holeB = arcB + 0.85 + 0.37;
        // 覆土断面：与 gallery 用同一套坡脚算法
        const p0 = pointAt(Math.max(0, s - 3));
        const p1 = pointAt(Math.min(t.d, s + 3));
        let nx = -(p1[1] - p0[1]);
        let nz = p1[0] - p0[0];
        const nl = Math.hypot(nx, nz) || 1;
        nx /= nl;
        nz /= nl;
        const top = spring + holeB + 0.5;
        // 墙宽只比拱圈外缘宽 3.2m：端墙是「洞门」，不是把填方整个糊成一面墙。
        // 更宽的部分交给两侧覆土边坡（绿色），从正面看才是「门 + 土堤」而不是纪念碑。
        const W0 = capHalf + 3.2;
        const xAt = (side: number, y: number) => {
          const foot = side < 0 ? fL : fR;
          return side * Math.min(foot + 0.25, W0, capHalf + Math.max(0, top - y) * slopeK);
        };
        const bottom =
          Math.min(
            this.geo.groundAt(p[0], p[1]),
            this.geo.groundAt(p[0] + cs * W0, p[1] + sn * W0),
            this.geo.groundAt(p[0] - cs * W0, p[1] - sn * W0),
            e - 0.3
          ) - 0.8;
        const poly: [number, number][] = [];
        for (let y = top; y > bottom + 0.01; y -= 0.8) poly.push([xAt(-1, y), y]);
        poly.push([xAt(-1, bottom), bottom]);
        poly.push([xAt(1, bottom), bottom]);
        for (let y = bottom; y < top - 0.01; y += 0.8) poly.push([xAt(1, y), y]);
        const P = (u: number, y: number): number[] => [p[0] + cs * u, y, p[1] + sn * u];
        // 从拱心 (0, spring) 出发的射线与外轮廓折线求交
        const rayOut = (dx: number, dy: number): number[] => {
          let best = Infinity;
          const n = poly.length;
          for (let i = 0; i < n; i++) {
            const x1 = poly[i][0];
            const y1 = poly[i][1];
            const x2 = poly[(i + 1) % n][0];
            const y2 = poly[(i + 1) % n][1];
            const ex = x2 - x1;
            const ey = y2 - y1;
            const den = dx * ey - dy * ex;
            if (Math.abs(den) < 1e-9) continue;
            const rx = x1;
            const ry = y1 - spring;
            const tt = (rx * ey - ry * ex) / den;
            const uu = (rx * dy - ry * dx) / den;
            if (tt > 0.01 && uu >= -0.02 && uu <= 1.02) best = Math.min(best, tt);
          }
          if (!Number.isFinite(best)) best = Math.hypot(capHalf, top - spring);
          return P(dx * best, Math.max(bottom + 0.2, Math.min(top, spring + dy * best)));
        };
        const SEG = 20;
        for (let k = 0; k < SEG; k++) {
          const t0 = (Math.PI * k) / SEG;
          const t1 = (Math.PI * (k + 1)) / SEG;
          const a0 = P(holeA * Math.cos(t0), spring + holeB * Math.sin(t0));
          const a1 = P(holeA * Math.cos(t1), spring + holeB * Math.sin(t1));
          face(portal, a0, a1, rayOut(Math.cos(t1), Math.sin(t1)), rayOut(Math.cos(t0), Math.sin(t0)), ox, 0, oz);
        }
        // 起拱线以下：拱脚竖边补到外轮廓的侧坡
        for (const side of [-1, 1]) {
          face(
            portal,
            P(side * holeA, bottom),
            P(side * holeA, spring + 0.02),
            P(xAt(side, spring + 0.02), spring + 0.02),
            P(xAt(side, bottom), bottom),
            ox,
            0,
            oz
          );
        }
      };
      const gallery = (sA: number, sB: number, head: 0 | 1 | -1) => {
        if (sB - sA < 4) return;
        const STEP = 3;
        type St = { p: number[]; e: number; nx: number; nz: number; top: number; ground: number };
        const station = (s: number): St => {
          const p = pointAt(s);
          const e = this.roads.elevAtDist(t, s);
          const p0 = pointAt(Math.max(0, s - 3));
          const p1 = pointAt(Math.min(t.d, s + 3));
          let nx = -(p1[1] - p0[1]);
          let nz = p1[0] - p0[0];
          const nl = Math.hypot(nx, nz) || 1;
          nx /= nl;
          nz /= nl;
          return { p, e, nx, nz, top: e + clearance + coverUp, ground: this.geo.groundAt(p[0], p[1]) };
        };
        const at = (st: St, off: number, y: number) => [st.p[0] + st.nx * off, y, st.p[1] + st.nz * off];
        // 断面宽度只算一次（取洞口那一格），整段保持同一个棱柱断面。
        // 逐段各自求坡脚时，边线会在「地面刚高过洞顶」的那一格突然收进来，
        // 覆土侧坡就变成一片悬空的三角帆（x6 右侧那块）。
        let prev = station(sA);
        const footL = footOf(prev.p[0], prev.p[1], prev.nx, prev.nz, -1, prev.top).off;
        const footR = footOf(prev.p[0], prev.p[1], prev.nx, prev.nz, 1, prev.top).off;
        const yAt = (top: number, off: number) => top - Math.max(0, off - capHalf) / slopeK;
        let last: { st: St; px: number; pz: number } | null = null;
        for (let s = sA + STEP; ; s += STEP) {
          const sn = Math.min(s, sB);
          const cur = station(sn);
          const done = sn >= sB - 0.01;
          // 整段都在地面之下就不再建（地形网格 20m，留 1.2m 余量）
          if (prev.top < prev.ground - 1.2 && cur.top < cur.ground - 1.2) {
            prev = cur;
            if (done) break;
            continue;
          }
          // 管身侧墙（洞内可见）+ 洞底以下延伸到地面，箱体不能悬空
          for (const side of [-1, 1]) {
            const wb1 = Math.min(prev.e - 0.35, this.geo.groundAt(prev.p[0], prev.p[1]) - 1.0);
            const wb2 = Math.min(cur.e - 0.35, this.geo.groundAt(cur.p[0], cur.p[1]) - 1.0);
            face(
              wall,
              at(prev, side * half, wb1),
              at(prev, side * half, prev.e + clearance),
              at(cur, side * half, cur.e + clearance),
              at(cur, side * half, wb2),
              -side * prev.nx,
              0,
              -side * prev.nz
            );
          }
          // 暗色顶棚：没有它，明洞段的「洞内」头顶直接是天空
          face(
            ceil,
            at(prev, -half, prev.e + clearance - 0.02),
            at(prev, half, prev.e + clearance - 0.02),
            at(cur, half, cur.e + clearance - 0.02),
            at(cur, -half, cur.e + clearance - 0.02),
            0,
            -1,
            0
          );
          // 结构顶板：比洞宽，压住两侧墙体
          const mx = (prev.p[0] + cur.p[0]) / 2;
          const mz = (prev.p[1] + cur.p[1]) / 2;
          const seg = Math.hypot(cur.p[0] - prev.p[0], cur.p[1] - prev.p[1]) + 0.25;
          this.addBox(
            concrete,
            mx,
            (prev.e + cur.e) / 2 + clearance,
            mz,
            capHalf * 2 + 0.2,
            0.4,
            seg,
            Math.atan2(-cur.nz, -cur.nx)
          );
          // 覆土断面：坡脚 → 顶面 → 坡脚，四条带拼成一张壳。
          // 每条带显式写「本断面两点 + 下一断面两点」，不经过索引表，避免错位。
          // 洞口 9m 内坡脚从墙宽渐放到全宽 —— 相当于翼墙张开，
          // 端墙外侧就不会突然立起一片齐平的绿墙（10073 双幅洞口那块绿板）。
          const flare = (s: number) => Math.min(1, Math.abs(s - sA) / 9);
          const kPrev = flare(Math.max(sA, sn - STEP));
          const kCur = flare(sn);
          const flP = capHalf + 0.3 + (footL - capHalf - 0.3) * kPrev;
          const flC = capHalf + 0.3 + (footL - capHalf - 0.3) * kCur;
          const frP = capHalf + 0.3 + (footR - capHalf - 0.3) * kPrev;
          const frC = capHalf + 0.3 + (footR - capHalf - 0.3) * kCur;
          const yL1 = yAt(prev.top, flP);
          const yL2 = yAt(cur.top, flC);
          const yR1 = yAt(prev.top, frP);
          const yR2 = yAt(cur.top, frC);
          const pLT = at(prev, -flP, yL1);
          const cLT = at(cur, -flC, yL2);
          const pLB = at(prev, -capHalf, prev.top);
          const cLB = at(cur, -capHalf, cur.top);
          const pC = at(prev, 0, prev.top + 0.12);
          const cC = at(cur, 0, cur.top + 0.12);
          const pRB = at(prev, capHalf, prev.top);
          const cRB = at(cur, capHalf, cur.top);
          const pRT = at(prev, frP, yR1);
          const cRT = at(cur, frC, yR2);
          const bands: [number[], number[], number[], number[], number, number][] = [
            [pLT, cLT, cLB, pLB, -prev.nx, -prev.nz],
            [pLB, cLB, cC, pC, 0, 0],
            [pC, cC, cRB, pRB, 0, 0],
            [pRB, cRB, cRT, pRT, prev.nx, prev.nz],
          ];
          for (const [a0, b0, c0, d0, rx, rz] of bands) face(cover, a0, b0, c0, d0, rx, 1, rz);
          // 坡脚裙边：一直落到真实地面，落差大的地方也不会露出悬空的板边
          for (const side of [-1, 1]) {
            const fP = side < 0 ? flP : frP;
            const fC = side < 0 ? flC : frC;
            const g1 = this.geo.groundAt(prev.p[0] + prev.nx * side * fP, prev.p[1] + prev.nz * side * fP) - 0.4;
            const g2 = this.geo.groundAt(cur.p[0] + cur.nx * side * fC, cur.p[1] + cur.nz * side * fC) - 0.4;
            face(
              cover,
              at(prev, side * fP, yAt(prev.top, fP)),
              at(cur, side * fC, yAt(cur.top, fC)),
              at(cur, side * fC, Math.min(yAt(cur.top, fC) - 1.6, g2)),
              at(prev, side * fP, Math.min(yAt(prev.top, fP) - 1.6, g1)),
              side * prev.nx,
              0,
              side * prev.nz
            );
          }
          if (sn >= sB - 0.01) break;
          last = { st: cur, px: cur.p[0] - prev.p[0], pz: cur.p[1] - prev.p[1] };
          prev = cur;
        }
        // 埋没端收口：覆土棱柱在山体里断头时补一块端面，
        // 否则地形一有凹陷就能从缺口里看到顶板/管身的断面（z9 远端那道灰条）
        if (last) {
          const st = last.st;
          const dl = Math.hypot(last.px, last.pz) || 1;
          const yL = yAt(st.top, footL);
          const yR = yAt(st.top, footR);
          const btm = Math.min(this.geo.groundAt(st.p[0], st.p[1]), st.e - 0.3) - 0.8;
          face(
            cover,
            at(st, -footL, yL),
            at(st, -capHalf, st.top),
            at(st, capHalf, st.top),
            at(st, footR, yR),
            last.px / dl,
            0,
            last.pz / dl
          );
          // 断面下半部（坡脚到路基以下）也封住，否则从缺口能看见箱体内部
          face(
            cover,
            at(st, -footL, btm),
            at(st, -footL, yL),
            at(st, footR, yR),
            at(st, footR, btm),
            last.px / dl,
            0,
            last.pz / dl
          );
        }
        // 端墙只建在洞口那一端：head = -1 是 A 端（sA），+1 是 B 端（sB）
        if (head !== 0) headWall(head > 0 ? sB : sA, head as 1 | -1, footL, footR);
      };
      if (mountain) {
        // head：-1 = A 端（朝洞外方向为 -切向），+1 = B 端
        gallery(a, gA, -1);
        gallery(gB, b, 1);
      }
      // ────────────────────────────────────────────────────────────────────

      // 暗埋段：两侧连续衬砌 + 顶板 + 顶板下的暗色顶棚。
      for (let s = aIn; s < bIn - 0.01; s += 18) {
        const s2 = Math.min(bIn, s + 18);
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
        const mx = (p[0] + q[0]) / 2;
        const mz = (p[1] + q[1]) / 2;
        const seg = Math.hypot(q[0] - p[0], q[1] - p[1]) + 0.15;
        // 顶板结构：比洞宽 1.4m 的混凝土板，顶面高出衬砌 0.75m。
        // 只给明挖隧道补 —— 明挖段上面要覆土绿化，顶板是箱体的顶。
        // 山岭隧道头顶就是岩体，顶板纯粹是多余的：洞门处 26m 路堑一挖开，
        // 它就从坡面上支出来，成了广佛肇洞口那两块悬空的灰板。
        if (t.tunnelKind !== 'mountain') {
          this.addBox(concrete, mx, (r1 + r2) / 2, mz, half * 2 + 4.0, 0.8, seg, angleAt(s));
        }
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

      // 洞口分两类：山岭隧道用半椭圆拱圈；明挖/下沉箱涵用矩形门洞。
      // 明挖段的洞身本身就是平顶箱体，再套一个半圆拱，洞门和洞身对不上。
      for (const end of [0, 1]) {
        const s = end === 0 ? a : b;
        const p = pointAt(s);
        const ang = angleAt(s);
        const e = this.roads.elevAtDist(t, s);
        // OSM 把一条长隧道拆成多个 tunnel=yes 的 way；每个 way 两端都建洞门，
        // 洞内就会每隔几十米出现一道假门。只在没有相邻隧道 way 的真正洞口建门。
        if (otherTunnelNear(p[0], p[1], t)) continue;
        const roof = e + clearance;
        const ox = Math.sin(ang) * (end === 0 ? -1 : 1);
        const oz = -Math.cos(ang) * (end === 0 ? -1 : 1);
        const cs = Math.cos(ang);
        const sn = Math.sin(ang);
        const depth = 1.7; // 门脸进深
        let crown = e + clearance + 0.9;
        if (t.tunnelKind === 'mountain') {
          const spring = e + Math.min(2.5, Math.max(1.9, clearance * 0.42)); // 起拱线
          const arcA = half + 0.05; // 内拱半宽
          const arcB = Math.max(1.4, roof + 0.35 - spring); // 内拱矢高
          const ring = 0.85; // 拱圈厚
          const SEG = 20;
          // u = 横向，v = 沿洞轴（+v 指向洞外）
          const vtx = (
            b: MeshBuilder,
            u: number,
            y: number,
            v: number,
            nx: number,
            ny: number,
            nz: number
          ) => {
            const x = p[0] + cs * u + ox * v;
            const z = p[1] + sn * u + oz * v;
            return b.vertex(x, y, z, u * 0.32, y * 0.32, nx, ny, nz);
          };
          for (let k = 0; k < SEG; k++) {
            const t0 = (Math.PI * k) / SEG;
            const t1 = (Math.PI * (k + 1)) / SEG;
            const c0 = Math.cos(t0), s0 = Math.sin(t0);
            const c1 = Math.cos(t1), s1 = Math.sin(t1);
            const i0u = arcA * c0, i0y = spring + arcB * s0;
            const i1u = arcA * c1, i1y = spring + arcB * s1;
            const o0u = (arcA + ring) * c0, o0y = spring + (arcB + ring) * s0;
            const o1u = (arcA + ring) * c1, o1y = spring + (arcB + ring) * s1;
            // 正面拱圈环带
            let v0 = portal.count;
            vtx(portal, i0u, i0y, 0.02, ox, 0, oz);
            vtx(portal, o0u, o0y, 0.02, ox, 0, oz);
            vtx(portal, o1u, o1y, 0.02, ox, 0, oz);
            vtx(portal, i1u, i1y, 0.02, ox, 0, oz);
            portal.quad(v0, v0 + 1, v0 + 2, v0 + 3);
            // 拱腹（洞内可见）
            v0 = portal.count;
            vtx(portal, i0u, i0y, 0.02, -cs * c0, -s0, -sn * c0);
            vtx(portal, i0u, i0y, -depth, -cs * c0, -s0, -sn * c0);
            vtx(portal, i1u, i1y, -depth, -cs * c1, -s1, -sn * c1);
            vtx(portal, i1u, i1y, 0.02, -cs * c1, -s1, -sn * c1);
            portal.quad(v0, v0 + 1, v0 + 2, v0 + 3);
            // 外弧面（埋进山体，侧面看不穿）
            v0 = portal.count;
            vtx(portal, o0u, o0y, 0.02, cs * c0, s0, sn * c0);
            vtx(portal, o0u, o0y, -depth, cs * c0, s0, sn * c0);
            vtx(portal, o1u, o1y, -depth, cs * c1, s1, sn * c1);
            vtx(portal, o1u, o1y, 0.02, cs * c1, s1, sn * c1);
            portal.quad(v0, v0 + 1, v0 + 2, v0 + 3);
            // 浅色石材压边：拱圈外缘再贴一圈 0.32m 亮带
            const q0u = (arcA + ring + 0.32) * c0, q0y = spring + (arcB + ring + 0.32) * s0;
            const q1u = (arcA + ring + 0.32) * c1, q1y = spring + (arcB + ring + 0.32) * s1;
            v0 = trim.count;
            vtx(trim, o0u, o0y, 0.05, ox, 0, oz);
            vtx(trim, q0u, q0y, 0.05, ox, 0, oz);
            vtx(trim, q1u, q1y, 0.05, ox, 0, oz);
            vtx(trim, o1u, o1y, 0.05, ox, 0, oz);
            trim.quad(v0, v0 + 1, v0 + 2, v0 + 3);
          }
          // 两侧拱脚 / 门柱：从路面以下 0.6m 撑到起拱线
          for (const side of [-1, 1]) {
            const cu = side * (arcA + ring / 2);
            const cx = p[0] + cs * cu;
            const cz = p[1] + sn * cu;
            this.addBox(portal, cx, e - 0.6, cz, ring, spring - (e - 0.6), depth + 0.1, ang);
            this.addBox(trim, cx, spring - 0.16, cz, ring + 0.3, 0.3, depth + 0.22, ang);
          }
          // 拱顶石檐
          crown = spring + arcB + ring;
          this.addBox(trim, p[0], crown + 0.02, p[1], ring * 1.6, 0.22, depth + 0.3, ang);
        } else {
          // 明挖/下沉：矩形门洞。两柱 + 顶梁，内缘和洞内平顶、侧墙对齐。
          const frame = 0.9;
          const innerTop = e + clearance;
          crown = innerTop + frame;
          const fx = p[0] - ox * (depth / 2);
          const fz = p[1] - oz * (depth / 2);
          for (const side of [-1, 1]) {
            const cu = side * (half + frame / 2);
            const cx = p[0] + cs * cu - ox * (depth / 2);
            const cz = p[1] + sn * cu - oz * (depth / 2);
            this.addBox(portal, cx, e - 0.6, cz, frame, crown - (e - 0.6), depth, ang);
          }
          this.addBox(portal, fx, innerTop + frame / 2, fz, half * 2 + frame * 2, frame, depth, ang);
          // 顶梁上沿一条浅色压边，近看能读出门洞轮廓
          this.addBox(trim, fx, innerTop + frame + 0.12, fz, half * 2 + frame * 2 + 0.5, 0.24, depth + 0.2, ang);
        }
        // 洞门两侧的翼墙：只有下沉式需要挡路堤。明挖隧道洞口外已经有连续
        // 挡墙，再补一片从拱顶斜到路面的 8m 翼墙，会在驾驶视角里横切车道。
        if (t.tunnelKind === 'shallow') {
          for (const side of [-1, 1]) {
            const nx = Math.cos(ang) * side;
            const nz = Math.sin(ang) * side;
            const t0x = p[0] + nx * (half + 1.65);
            const t0z = p[1] + nz * (half + 1.65);
            const t1x = p[0] + nx * (half + 5.0) + ox * 8.0;
            const t1z = p[1] + nz * (half + 5.0) + oz * 8.0;
            const top0 = crown + 0.1;
            const top1 = e + 1.0;
            const bot = e - 0.5;
            const v = portal.count;
            portal.vertex(t0x, top0, t0z);
            portal.vertex(t0x, bot, t0z);
            portal.vertex(t1x, bot, t1z);
            portal.vertex(t1x, top1, t1z);
            portal.quad(v, v + 1, v + 2, v + 3);
          }
        }
        // 洞门名牌：有名字的隧道都挂，不按长度筛；只有无名短支路才省掉。
        if (t.n || t.d > 150) {
          const raw = (t.n || '隧道').replace(/隧道$/, '');
          signs.push({
            x: p[0] + ox * 0.78,
            y: crown + 0.78,
            z: p[1] + oz * 0.78,
            rot: end === 0 ? -ang : Math.PI - ang,
            text: `${raw}隧道`,
          });
        }
      }

      // 明挖/下沉式：敞开引道两侧连续挡墙，高度跟随原始地面，车在墙内下坡。
      // 洞身本身也要画：旧写法只画 [0,a]/[b,d]，而 cut 的 a=0、b=d，
      // 两段长度为 0，整个洞身侧边没有墙，地形遮罩一退就露出背景黑洞。
      if (t.tunnelKind === 'cut') {
        const spans: [number, number][] = [[0, t.d]];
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
              // 墙脚必须落到地面以下：洞口/遮罩附近地形被挖掉时，
              // 只到 e-0.3 的墙会悬空，从墙脚直接看到背景。
              const b1 = Math.min(e1 - 0.3, this.geo.groundAt(ax, az) - 1.0);
              const b2 = Math.min(e2 - 0.3, this.geo.groundAt(bx, bz) - 1.0);
              const v = wall.count;
              wall.vertex(ax, b1, az, 0, 0);
              wall.vertex(ax, wt1, az, 0, 1);
              wall.vertex(bx, wt2, bz, 1, 1);
              wall.vertex(bx, b2, bz, 1, 0);
              wall.quad(v, v + 1, v + 2, v + 3);
              const segLen = Math.hypot(bx - ax, bz - az);
              const top = (wt1 + wt2) / 2;
              const ang = Math.atan2(bx - ax, -(bz - az));
              this.addBox(concrete, (ax + bx) / 2, top + 0.1, (az + bz) / 2, 0.9, 0.24, segLen + 0.12, ang);
              // 墙脚压一道通长基座：地形被遮罩/开挖后，墙脚与地面之间
              // 哪怕只差几厘米也会露出一条黑缝，从广场看就是一个坑。
              const gy = (this.geo.groundAt(ax, az) + this.geo.groundAt(bx, bz)) / 2;
              this.addBox(concrete, (ax + bx) / 2 + nx * side * 0.55, gy + 0.12, (az + bz) / 2 + nz * side * 0.55, 1.0, 0.3, segLen + 0.12, ang);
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
          const b1 = Math.min(e1 - 0.3, this.geo.groundAt(ax, az) - 1.0);
          const b2 = Math.min(e2 - 0.3, this.geo.groundAt(bx, bz) - 1.0);
          const v = wall.count;
          wall.vertex(ax, b1, az, 0, 0);
          wall.vertex(ax, top1, az, 0, 1);
          wall.vertex(bx, top2, bz, 1, 1);
          wall.vertex(bx, b2, bz, 1, 0);
          wall.quad(v, v + 1, v + 2, v + 3);
          const top = (top1 + top2) / 2;
          this.addBox(concrete, (ax + bx) / 2, top + 0.1, (az + bz) / 2, 0.9, 0.24, segLen + 0.12, ang);
          const gy = (this.geo.groundAt(ax, az) + this.geo.groundAt(bx, bz)) / 2;
          this.addBox(concrete, (ax + bx) / 2 + nx * side * 0.55, gy + 0.12, (az + bz) / 2 + nz * side * 0.55, 1.0, 0.3, segLen + 0.12, ang);
          const jt = Math.min(top1, top2);
          this.addBox(dark, ax - nx * 0.02 * side, (e1 + jt) / 2, az - nz * 0.02 * side, 0.055, Math.max(0.3, jt - e1 - 0.12), 0.06, ang);
        }
      }
    }
    if (wall.count) {
      const g = wall.build();
      const m = new THREE.MeshBasicMaterial({ color: 0x777770, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.name = 'tun-wall';
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (ceil.count) {
      const g = ceil.build();
      const m = new THREE.MeshBasicMaterial({ color: 0x55534e, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.name = 'tun-ceil';
      this.group.add(mesh);
    }
    if (concrete.count) {
      const g = concrete.build();
      const m = new THREE.MeshStandardMaterial({ color: 0x8c8b84, roughness: 0.95, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.name = 'tun-concrete';
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (portal.count) {
      const g = portal.build();
      // 洞门端墙朝北（背光）时只剩环境光，纯 Standard 会黑成一堵剪影；
      // 给一点自发光把阴影面抬到「阴天混凝土」的灰度
      const m = new THREE.MeshStandardMaterial({
        color: 0x8a8880,
        roughness: 0.92,
        side: THREE.DoubleSide,
        emissive: 0x5a5850,
        emissiveIntensity: 0.85,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.name = 'tun-portal';
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (trim.count) {
      const g = trim.build();
      const m = new THREE.MeshStandardMaterial({ color: 0xb8b4a8, roughness: 0.86, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, m);
      mesh.name = 'tun-trim';
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (dark.count) {
      const g = dark.build();
      const m = new THREE.MeshBasicMaterial({ color: 0x22221f, side: THREE.DoubleSide });
      const dm = new THREE.Mesh(g, m);
      dm.name = 'tun-dark';
      this.group.add(dm);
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
      const m = new THREE.MeshStandardMaterial({ color: 0x7b885e, roughness: 0.98 });
      const mesh = new THREE.Mesh(g, m);
      mesh.name = 'tun-cover';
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

  /** 洞口是否在建筑 footprint 内（含 1.5m 墙脚）。 */
  private portalInBuilding(t: Tokens): boolean {
    if (!this.geo?.world?.buildings?.length) return false;
    const p0 = t.p[0];
    const p1 = t.p[t.p.length - 1];
    return (
      this.geo.isInsideBuilding(p0[0], p0[1], 1.5) ||
      this.geo.isInsideBuilding(p1[0], p1[1], 1.5)
    );
  }

  /** 洞口是否真的接到地面道路（不是草地/站场内部的孤立洞身）。 */
  private portalTouchesSurface(t: Tokens): boolean {
    const internal = t.portalInternal || [false, false];
    const ends: number[] = [];
    if (!internal[0]) ends.push(t.portalA ?? 0);
    if (!internal[1]) ends.push(t.portalB ?? t.d);
    for (const s of ends) {
      if (this.hasStepAt(t, s)) return true;
      const [x, z] = this.roads.pointAtDist(t, s);
      const e = this.roads.elevAtDist(t, s);
      const hit = this.roads.sample(x, z, e + 2.5);
      if (hit.onRoad && !hit.tunnel) return true;
    }
    return false;
  }

  /** 洞口是否接了一段 `steps` 入口（广场地下通道的楼梯口）。 */
  private hasStepAt(t: Tokens, s: number): boolean {
    const [x, z] = this.roads.pointAtDist(t, s);
    for (const q of this.roads.tokens) {
      if (q.c !== 'steps' || q.u || q.p.length < 2) continue;
      const p0 = q.p[0];
      const p1 = q.p[q.p.length - 1];
      if (Math.hypot(p0[0] - x, p0[1] - z) < 1.5) return true;
      if (Math.hypot(p1[0] - x, p1[1] - z) < 1.5) return true;
    }
    return false;
  }

  /**
   * 行人 / 服务 / 自行车 / 公交隧道的洞口框：只做洞门，不做车行箱体、
   * 覆土和绿化拱顶。车行隧道仍由 buildTunnels() 负责。
   */
  private buildPedestrianPortals() {
    const frame = new MeshBuilder();
    const door = new MeshBuilder();
    let built = 0;
    for (const t of this.roads.tokens) {
      if (!t.u || !t.tunnelKind || t.p.length < 2) continue;
      if (isVehicleTunnelClass(t.c)) continue;
      if (t.c === 'busway') continue;
      if (this.portalInBuilding(t)) continue;
      if (!this.portalTouchesSurface(t)) continue;
      const half = t.w / 2 + 0.45;
      const h = t.clearance || 3.0;
      const angleAt = (s: number) => {
        const p = this.roads.pointAtDist(t, s);
        const q = this.roads.pointAtDist(t, Math.min(t.d, s + 2.5));
        return Math.atan2(q[0] - p[0], -(q[1] - p[1]));
      };
      const a = Math.max(0, Math.min(t.d, t.portalA ?? 0));
      const b = Math.max(a, Math.min(t.d, t.portalB ?? t.d));
      const internal = t.portalInternal || [false, false];
      const ends: number[] = [];
      if (!internal[0]) ends.push(a);
      if (!internal[1] && Math.abs(b - a) > 0.5) ends.push(b);
      for (const s of ends) {
        const p = this.roads.pointAtDist(t, s);
        const ang = angleAt(s);
        const e = this.roads.elevAtDist(t, s);
        const cs = Math.cos(ang);
        const sn = Math.sin(ang);
        // 两侧墙 + 顶梁：门洞内侧净宽 2*half，净高 h。
        for (const side of [-1, 1]) {
          this.addBox(
            frame,
            p[0] + cs * side * (half + 0.18),
            e - 0.25,
            p[1] + sn * side * (half + 0.18),
            0.36,
            h + 0.85,
            0.75,
            ang
          );
        }
        this.addBox(frame, p[0], e + h + 0.02, p[1], half * 2 + 0.72, 0.42, 0.75, ang);
        // 服务隧道加一道卷帘门，行人/自行车洞口保持通透。
        if (t.c === 'service') {
          this.addBox(door, p[0], e + 0.04, p[1], half * 2 - 0.28, Math.max(1.2, h - 0.15), 0.08, ang);
        }
        built++;
      }
    }
    if (frame.count) {
      const mesh = new THREE.Mesh(
        frame.build(),
        new THREE.MeshStandardMaterial({ color: 0x9a978e, roughness: 0.92, metalness: 0.02, side: THREE.DoubleSide })
      );
      mesh.name = 'tun-portal-small';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (door.count) {
      const mesh = new THREE.Mesh(
        door.build(),
        new THREE.MeshStandardMaterial({ color: 0x4c4a45, roughness: 0.75, metalness: 0.15, side: THREE.DoubleSide })
      );
      mesh.name = 'tun-portal-door';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (built) console.info(`[props] 非车行洞口 ${built} 个`);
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
    this.lastMode = mode;
    const night = mode === 'night';
    const dusk = mode === 'dusk';
    // 灯杆与灯头是同一个合并几何，emissive 会连杆柱一起点亮。
    // 开着夜雨光效时压到 0.45（亮度交给 bloom 与 LampField 光晕），
    // 关掉时回到原值 2.2 —— 没有 bloom 的情况下它只是正常可见的橙色灯杆。
    this.streetMat.emissiveIntensity = night
      ? (this.fxEnabled ? 0.45 : 2.2)
      : dusk
        ? (this.fxEnabled ? 0.25 : 0.9)
        : 0;
    for (const m of this.streetLights) {
      (m.material as THREE.MeshStandardMaterial).needsUpdate = true;
    }
  }

  /** 夜雨光效开关。时段没变时 World.setTime 会 early-return，所以这里自己重刷一次。 */
  setNightFx(v: boolean) {
    if (this.fxEnabled === v) return;
    this.fxEnabled = v;
    this.setTimeOfDay(this.lastMode);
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
