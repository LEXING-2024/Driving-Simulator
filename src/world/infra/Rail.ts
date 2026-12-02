import * as THREE from 'three';
import { Geo } from '../geo';
import { MeshBuilder, addRibbon, canvasTexture } from '../geom';
import { fitAlignment, fitBridge, fitTunnel, railSpec, robustGround, stationsOf, type TunnelKind } from '../road/alignment';
import type { RailDef } from '../types';

export class Rail {
  geo: Geo;
  group = new THREE.Group();
  private ballast!: THREE.Mesh;
  private rails!: THREE.Mesh;
  private piers!: THREE.Mesh;
  private poles: { x: number; z: number; y: number; a: number }[] = [];

  constructor(geo: Geo) {
    this.geo = geo;
    this.build();
  }

  private build() {
    const ballast = new MeshBuilder();
    const rail = new MeshBuilder();
    const pier = new MeshBuilder();
    let n = 0;
    for (const r of this.geo.world.rail as RailDef[]) {
      if (r.k === 'waterway') continue;
      if (!r.p || r.p.length < 2) continue;
      const pts = r.p;
      const s = stationsOf(pts);
      const spec = railSpec(r.t);
      const base = robustGround(pts, 3.6, (x, z) => this.geo.heightAt(x, z));
      let elev: number[];
      if (r.b) {
        const n = pts.length;
        const water: boolean[] = new Array(n);
        let waterY = -Infinity;
        let any = false;
        for (let i = 0; i < n; i++) {
          const w = this.geo.isWater(pts[i][0], pts[i][1]);
          water[i] = w;
          if (w) {
            any = true;
            waterY = Math.max(waterY, this.geo.waterLevelAt(pts[i][0], pts[i][1]));
          }
        }
        // 轨面标高 = 水面 + 12m（现状口径）；fitBridge 的 deck 1.4m 已含梁高与铺装。
        const fit = fitBridge(s, base, spec, {
          water,
          waterY: any ? waterY : 0,
          clearance: 10.6,
          deck: 1.4,
        });
        elev = fit.y;
        if (fit.short > 0.5) console.info(`[rail] 桥 ${r.n || ''} 净空受桥长限制，仍差 ${fit.short.toFixed(1)}m`);
        let acc = 0;
        for (let i = 1; i < pts.length; i++) {
          acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
          if (acc > 28) {
            acc = 0;
            const x = pts[i][0];
            const z = pts[i][1];
            const ground = this.geo.heightAt(x, z);
            const top = elev[i] - 0.3;
            if (top - ground > 2) this.addBox(pier, x, ground - 0.5, z, 1.6, top - ground + 0.5, 1.6);
          }
        }
      } else if (r.u) {
        // 与道路同口径：山岭隧道保证覆土，明挖只挖引道，洞内 ≤3%。
        let inlandMax = -Infinity;
        const d = s[s.length - 1];
        for (let i = 0; i < pts.length; i++) {
          if (s[i] > d * 0.14 && s[i] < d * 0.86) inlandMax = Math.max(inlandMax, base[i]);
        }
        const kind: TunnelKind = d < 110 ? 'shallow' : inlandMax - Math.max(base[0], base[base.length - 1]) > 14 && d > 160 ? 'mountain' : 'cut';
        const fit = fitTunnel(s, base, spec, { clearance: 6.4, kind, cover: 6 });
        elev = fit.y;
      } else {
        elev = fitAlignment(s, base, spec);
      }
      const attrs = { lanes: 1, oneway: 1, kind: 3, bridge: r.b, width: 7 };
      addRibbon(ballast, pts, elev, 7.4, 0.12, attrs);
      for (const side of [-0.7175, 0.7175]) {
        const shifted = this.offset(pts, side);
        addRibbon(rail, shifted, elev, 0.14, 0.36, { lanes: 1, oneway: 1, kind: 4, bridge: r.b, width: 0.14 });
      }
      // 接触网杆
      if (!r.u) {
        let acc = 0;
        for (let i = 1; i < pts.length; i++) {
          const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
          acc += l;
          if (acc > 44) {
            acc = 0;
            const a = Math.atan2(pts[i][0] - pts[i - 1][0], -(pts[i][1] - pts[i - 1][1]));
            this.poles.push({ x: pts[i][0], z: pts[i][1], y: elev[i], a });
          }
        }
      }
      n++;
    }
    const bmat = new THREE.MeshStandardMaterial({
      map: canvasTexture((ctx, size) => {
        ctx.fillStyle = '#4b4a45';
        ctx.fillRect(0, 0, size, size);
        for (let i = 0; i < 900; i++) {
          const g = 50 + Math.random() * 40;
          ctx.fillStyle = `rgb(${g},${g - 2},${g - 6})`;
          ctx.fillRect(Math.random() * size, Math.random() * size, 2 + Math.random() * 3, 2 + Math.random() * 3);
        }
        ctx.fillStyle = '#8b8578';
        for (let i = 0; i < 6; i++) ctx.fillRect(0, i * 42 + 12, size, 6);
      }, 128, 1),
      roughness: 0.95,
      metalness: 0,
    });
    if (ballast.count) {
      const g = ballast.build();
      this.ballast = new THREE.Mesh(g, bmat);
      this.ballast.receiveShadow = true;
      this.group.add(this.ballast);
    }
    if (rail.count) {
      const g = rail.build();
      const rm = new THREE.MeshStandardMaterial({ color: 0x8b8378, roughness: 0.42, metalness: 0.75 });
      this.rails = new THREE.Mesh(g, rm);
      this.group.add(this.rails);
    }
    if (pier.count) {
      const g = pier.build();
      const pm = new THREE.MeshStandardMaterial({ color: 0x8e8a80, roughness: 0.92 });
      this.piers = new THREE.Mesh(g, pm);
      this.piers.receiveShadow = true;
      this.group.add(this.piers);
    }
    if (this.poles.length) this.buildPoles();
    console.info(`[rail] ${n} 段`);
  }

  private buildPoles() {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x5d6166, roughness: 0.7, metalness: 0.5 });
    const geo = new THREE.CylinderGeometry(0.11, 0.14, 8.2, 5);
    geo.translate(0, 4.1, 0);
    const armGeo = new THREE.BoxGeometry(0.1, 0.1, 3.4);
    armGeo.translate(0, 7.6, 0);
    const inst = new THREE.InstancedMesh(geo, mat, this.poles.length);
    const arms = new THREE.InstancedMesh(armGeo, mat, this.poles.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < this.poles.length; i++) {
      const pole = this.poles[i];
      p.set(pole.x, pole.y, pole.z);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), pole.a + Math.PI / 2);
      m.compose(p, q, s);
      inst.setMatrixAt(i, m);
      arms.setMatrixAt(i, m);
    }
    group.add(inst, arms);
    this.group.add(group);
  }

  private addBox(b: MeshBuilder, x: number, y: number, z: number, w: number, h: number, d: number) {
    const base = b.count;
    b.vertex(x - w / 2, y, z - d / 2);
    b.vertex(x + w / 2, y, z - d / 2);
    b.vertex(x + w / 2, y + h, z - d / 2);
    b.vertex(x - w / 2, y + h, z - d / 2);
    b.vertex(x - w / 2, y, z + d / 2);
    b.vertex(x + w / 2, y, z + d / 2);
    b.vertex(x + w / 2, y + h, z + d / 2);
    b.vertex(x - w / 2, y + h, z + d / 2);
    b.quad(base, base + 1, base + 2, base + 3);
    b.quad(base + 5, base + 4, base + 7, base + 6);
    b.quad(base + 4, base, base + 3, base + 7);
    b.quad(base + 1, base + 5, base + 6, base + 2);
    b.quad(base + 3, base + 2, base + 6, base + 7);
  }

  private offset(pts: number[][], d: number) {
    return pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      let nx = -(b[1] - a[1]);
      let nz = b[0] - a[0];
      const l = Math.hypot(nx, nz) || 1;
      nx /= l;
      nz /= l;
      return [p[0] + nx * d, p[1] + nz * d];
    });
  }
}
