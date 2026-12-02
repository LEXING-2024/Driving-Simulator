import * as THREE from 'three';
import { Geo } from '../geo';
import { MeshBuilder } from '../geom';
import { Buildings } from './Buildings';
import { RoadNetwork } from '../road/RoadNetwork';
import { RNG, hash2 } from '../../core/math';

export interface NatureBake {
  schema: number;
  version: string;
  /** 生成时对应的路网 bake 版本；路网几何变了必须重算树位。 */
  road: string;
  trees: { x: number; z: number; s: number; c: number }[];
}

export class Nature {
  geo: Geo;
  roads: RoadNetwork;
  buildings: Buildings;
  group = new THREE.Group();
  treePositions: { x: number; z: number; s: number; c: number }[] = [];
  waterMesh!: THREE.Mesh;
  private uniforms: Record<string, THREE.IUniform> = {};
  private skipTreeScatter = false;

  constructor(geo: Geo, roads: RoadNetwork, buildings: Buildings, bake?: NatureBake | null) {
    this.geo = geo;
    this.roads = roads;
    this.buildings = buildings;
    this.skipTreeScatter = !!bake;
    const t0 = performance.now();
    this.buildLand();
    console.info(`[nature] land ${Math.round(performance.now() - t0)}ms`);
    let t = performance.now();
    this.buildWater();
    console.info(`[nature] water ${Math.round(performance.now() - t)}ms`);
    t = performance.now();
    if (bake) {
      this.treePositions = bake.trees;
      this.buildTreeMeshes();
    } else {
      this.buildTrees();
    }
    console.info(`[nature] trees ${Math.round(performance.now() - t)}ms`);
  }

  private buildLand() {
    const b = new MeshBuilder();
    const colors: number[] = [];
    const palette: Record<number, [number, number, number]> = {
      0: [0.31, 0.31, 0.28],
      1: [0.32, 0.31, 0.29],
      2: [0.30, 0.30, 0.28],
      3: [0.20, 0.28, 0.16],
      4: [0.28, 0.35, 0.20],
      5: [0.38, 0.37, 0.24],
      6: [0.24, 0.33, 0.19],
      7: [0.27, 0.29, 0.25],
      8: [0.34, 0.33, 0.29],
      9: [0.26, 0.36, 0.20],
      10: [0.35, 0.34, 0.31],
      11: [0.44, 0.39, 0.27],
    };
    for (const a of this.geo.world.land) {
      const k = Number(a.k);
      if (!palette[k] || a.p.length < 4) continue;
      if (k <= 2) continue; // 建成区交给地形
      const pts = a.p;
      const shape = pts.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = THREE.ShapeUtils.triangulateShape(shape, []);
      const base = b.count;
      const col = palette[k];
      for (const p of pts) {
        // 环岛范围内的草地必须压在环道面以下：DEM 在环岛处往往比统一环道面高半米，
        // 草地按 DEM 铺会从环道/进口之间顶出一块绿色楔子，把路“截断”。
        let y = this.geo.heightAt(p[0], p[1]) + 0.035;
        for (const rb of this.roads.roundabouts) {
          // 压平半径必须盖住整个喇叭口（环缘外十几米），只压 +3m 时草地三角形会从
          // 未压的远端顶点斜着抬起来，把喇叭口沥青整片埋掉，只剩两条白弧浮在草上。
          if (Math.hypot(p[0] - rb.x, p[1] - rb.z) < rb.r + rb.w / 2 + 16) {
            y = Math.min(y, rb.y - 0.45);
          }
        }
        b.vertex(p[0], y, p[1], p[0] / 30, p[1] / 30);
        colors.push(col[0] + hash2(p[0], p[1]) * 0.03, col[1] + hash2(p[1], p[0]) * 0.03, col[2]);
      }
      for (const t of tris) {
        // 需要向上法线
        b.tri(base + t[0], base + t[2], base + t[1]);
      }
      if (!this.skipTreeScatter && (k === 3 || k === 6)) {
        const area = Math.abs(this.ringArea(pts));
        const n = Math.min(160, Math.floor(area / (k === 3 ? 2500 : 4000)));
        const rng = new RNG(Math.floor(pts[0][0] * 13 + pts[0][1] * 7));
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const p of pts) {
          minX = Math.min(minX, p[0]);
          maxX = Math.max(maxX, p[0]);
          minZ = Math.min(minZ, p[1]);
          maxZ = Math.max(maxZ, p[1]);
        }
        let tries = 0;
        let added = 0;
        while (added < n && tries < n * 8) {
          tries++;
          const x = rng.range(minX, maxX);
          const z = rng.range(minZ, maxZ);
          if (!this.pointInPoly(x, z, pts)) continue;
          if (this.tryTree(x, z, rng, 0.8 + rng.next() * 0.7)) added++;
        }
      }
    }
    // 江心洲 / 湖心岛：独立岛屿轮廓叠加在水面之上。
    for (const a of this.geo.world.islands ?? []) {
      const pts = a.p;
      if (!pts || pts.length < 4) continue;
      const shape = pts.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = THREE.ShapeUtils.triangulateShape(shape, []);
      const base = b.count;
      const col: [number, number, number] = [0.22, 0.34, 0.18];
      for (const p of pts) {
        const y = this.geo.heightAt(p[0], p[1]) + 0.055;
        b.vertex(p[0], y, p[1], p[0] / 30, p[1] / 30);
        colors.push(col[0] + hash2(p[0], p[1]) * 0.03, col[1] + hash2(p[1], p[0]) * 0.03, col[2]);
      }
      for (const t of tris) b.tri(base + t[0], base + t[2], base + t[1]);
    }
    if (!b.count) return;
    const g = b.build();
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
    const mesh = new THREE.Mesh(g, m);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    this.group.add(mesh);
  }

  private buildWater() {
    const b = new MeshBuilder();
    let count = 0;
    for (const a of this.geo.world.water) {
      const pts = a.p;
      if (!pts || pts.length < 3) continue;
      const shape = pts.map((p) => new THREE.Vector2(p[0], p[1]));
      const holes = (a.h ?? [])
        .filter((ring) => ring.length >= 3)
        .map((ring) => ring.map((p) => new THREE.Vector2(p[0], p[1])));
      const tris = THREE.ShapeUtils.triangulateShape(shape, holes);
      if (!tris.length) continue;
      // 水位统一由 Geo.levelForArea() 计算（与 waterLevelAt / 桥高 / 桥墩共用同一份结果），
      // 这里不能再自己采样一套，否则水面与跨江桥、桥墩的高度会对不上。
      const level = this.geo.levelForArea(pts, a.h ?? []);
      const base = b.count;
      for (const p of pts) {
        b.vertex(p[0], level, p[1], p[0] / 120, p[1] / 120);
      }
      for (const hole of holes) {
        for (const p of hole) b.vertex(p.x, level, p.y, p.x / 120, p.y / 120);
      }
      for (const t of tris) b.tri(base + t[0], base + t[2], base + t[1]);
      count++;
    }
    if (!b.count) return;
    const g = b.build();
    this.uniforms = {
      uTime: { value: 0 },
      uSun: { value: new THREE.Vector3(-0.4, 0.6, 0.3) },
      uSunColor: { value: new THREE.Color(1.0, 0.75, 0.5) },
      uSky: { value: new THREE.Color(0.55, 0.52, 0.62) },
      uDeep: { value: new THREE.Color(0.045, 0.12, 0.13) },
      uFogColor: { value: new THREE.Color(0.7, 0.55, 0.45) },
      uFogNear: { value: 400 },
      uFogFar: { value: 2600 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vWorld;
        varying vec2 vUv;
        uniform float uTime;
        uniform vec3 uSun;
        uniform vec3 uSunColor;
        uniform vec3 uSky;
        uniform vec3 uDeep;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;

        void main() {
          vec2 p = vWorld.xz;
          float n1 = sin(p.x * 0.11 + uTime * 0.8) * 0.5 + sin(p.y * 0.17 - uTime * 0.55) * 0.5;
          float n2 = sin(p.x * 0.031 - uTime * 0.22) * 0.5 + sin(p.y * 0.043 + uTime * 0.31) * 0.5;
          vec3 nrm = normalize(vec3(n1 * 0.025, 1.0, n2 * 0.025));
          vec3 view = normalize(cameraPosition - vWorld);
          float fres = pow(1.0 - max(dot(view, nrm), 0.0), 3.0);
          vec3 sunDir = normalize(uSun);
          vec3 refl = reflect(-sunDir, nrm);
          float spec = pow(max(dot(refl, view), 0.0), 220.0);
          vec3 col = mix(uDeep, uSky, 0.35 + fres * 0.55);
          col += uSunColor * spec * 1.7;
          col += uSunColor * 0.06 * max(dot(nrm, sunDir), 0.0);
          float d = length(cameraPosition - vWorld);
          float fog = smoothstep(uFogNear, uFogFar, d);
          col = mix(col, uFogColor, fog);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.waterMesh = new THREE.Mesh(g, mat);
    this.waterMesh.renderOrder = 1;
    this.group.add(this.waterMesh);
    console.info(`[water] ${count} 片`);
  }

  private buildTrees() {
    // 道路行道树
    const rng = new RNG(20261130);
    for (const t of this.roads.tokens) {
      if (!/^(primary|secondary|tertiary)$/.test(t.c)) continue;
      if (t.b || t.u || t.d < 60) continue;
      const step = 34;
      for (let s = 20; s < t.d - 10; s += step) {
        const p = this.pointAt(t, s);
        const n = this.normalAt(t, s);
        for (const side of [-1, 1]) {
          const x = p[0] + n[0] * side * (t.w / 2 + 4.2);
          const z = p[1] + n[1] * side * (t.w / 2 + 4.2);
          this.tryTree(x, z, rng, 0.85 + rng.next() * 0.35);
        }
      }
    }
    this.buildTreeMeshes();
  }

  private buildTreeMeshes() {
    if (!this.treePositions.length) return;
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 2.6, 5, 1);
    trunkGeo.translate(0, 1.3, 0);
    const leafGeo = new THREE.ConeGeometry(2.15, 5.2, 6, 2);
    leafGeo.translate(0, 4.6, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3a2c20, roughness: 0.95 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, vertexColors: false });
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, this.treePositions.length);
    const leaves = new THREE.InstancedMesh(leafGeo, leafMat, this.treePositions.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const col = new THREE.Color();
    for (let i = 0; i < this.treePositions.length; i++) {
      const t = this.treePositions[i];
      const y = this.geo.heightAt(t.x, t.z);
      pos.set(t.x, y, t.z);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.c * 6.28);
      sc.set(t.s, t.s * (0.9 + t.c * 0.25), t.s);
      m.compose(pos, q, sc);
      trunks.setMatrixAt(i, m);
      leaves.setMatrixAt(i, m);
      col.setHSL(0.24 + t.c * 0.05, 0.34 + t.c * 0.14, 0.20 + t.c * 0.08);
      leaves.setColorAt(i, col);
    }
    trunks.instanceMatrix.needsUpdate = true;
    leaves.instanceMatrix.needsUpdate = true;
    if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
    trunks.castShadow = false;
    leaves.castShadow = false;
    this.group.add(trunks, leaves);
    console.info(`[trees] ${this.treePositions.length}`);
  }

  private pointAt(t: { p: number[][]; d: number }, s: number) {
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

  private tryTree(x: number, z: number, rng: RNG, scale: number) {
    const hit = this.roads.sample(x, z);
    if (hit.onRoad && hit.dist < 3.2) return false;
    if (this.buildings.collide(x, z, 2.2)) return false;
    if (this.geo.isWater(x, z)) return false;
    if (this.geo.slopeAt(x, z).slope > 0.9) return false;
    if (this.treePositions.length > 4200) return false;
    this.treePositions.push({ x, z, s: scale, c: rng.next() });
    return true;
  }

  private pointInPoly(x: number, z: number, poly: number[][]) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], zi = poly[i][1];
      const xj = poly[j][0], zj = poly[j][1];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) inside = !inside;
    }
    return inside;
  }

  private ringArea(pts: number[][]) {
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    return a / 2;
  }

  update(time: number) {
    if (this.uniforms.uTime) this.uniforms.uTime.value = time;
  }
}
