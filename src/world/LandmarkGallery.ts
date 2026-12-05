import * as THREE from 'three';
import { makeMeshes } from './Landmarks';
import { buildLandmark, LandmarkDef, LANDMARK_DEFS } from './landmarks/builders';
import { LandmarkGeo, Solid, makePlaque } from './landmarks/kit';
import { Sky, TimeMode } from './scene/Sky';

/**
 * 地标展厅：把全部地标按 1:1 尺寸摆进同一条"地标大道"，两排相对。
 *
 * 关键约束：
 * - 复用世界模式的 builder 与扁平地面（groundAt=0），尺寸、构件、材质完全一致；
 *   展厅里调好的东西，回到路上就是同一个东西。
 * - 每座地标一个 Group，可单独隐藏（solo），便于逐座截图。
 * - 相机是独立 orbit，不依赖车辆；所有操作都能通过 window.__gallery 调。
 */

export interface GalleryItem {
  def: LandmarkDef;
  group: THREE.Group;
  meshes: THREE.Mesh[];
  label: THREE.Sprite;
  stele: THREE.Group;
  /** 全量包围盒（含台地、树、石狮）。 */
  box: THREE.Box3;
  /** 主体包围盒（不含台地与配景），相机取景用。 */
  core: THREE.Box3;
  center: THREE.Vector3;
  facing: number;
  x: number;
  z: number;
}

const FLAT: LandmarkGeo = {
  groundAt: () => 0,
  heightAt: () => 0,
  roads: [],
};

function labelTexture(name: string, en: string, height: number) {
  const cv = document.createElement('canvas');
  cv.width = 1024;
  cv.height = 256;
  const g = cv.getContext('2d');
  if (g) {
    g.clearRect(0, 0, 1024, 256);
    g.fillStyle = 'rgba(238,233,220,0.95)';
    g.fillRect(8, 8, 1008, 240);
    g.strokeStyle = '#7d6330';
    g.lineWidth = 4;
    g.strokeRect(10, 10, 1004, 236);
    g.fillStyle = '#241d12';
    g.font = 'bold 108px "KaiTi","STKaiti","SimSun",serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(name, 512, 112);
    g.fillStyle = 'rgba(74,62,42,0.86)';
    g.font = '34px "Helvetica Neue",Arial,sans-serif';
    g.fillText(en.toUpperCase(), 512, 194);
    g.fillStyle = '#6d5628';
    g.font = 'bold 28px "Helvetica Neue",Arial,sans-serif';
    g.textAlign = 'right';
    g.fillText(`${height.toFixed(1)} m`, 980, 58);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function steleTexture(name: string, en: string) {
  const cv = document.createElement('canvas');
  cv.width = 1024;
  cv.height = 320;
  const g = cv.getContext('2d');
  if (g) {
    const grd = g.createLinearGradient(0, 0, 0, 320);
    grd.addColorStop(0, '#cfc9bb');
    grd.addColorStop(1, '#a8a294');
    g.fillStyle = grd;
    g.fillRect(0, 0, 1024, 320);
    g.strokeStyle = 'rgba(60,58,52,0.55)';
    g.lineWidth = 6;
    g.strokeRect(12, 12, 1000, 296);
    g.fillStyle = '#2c2a25';
    g.font = 'bold 120px "KaiTi","STKaiti","SimSun",serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(name, 512, 132);
    g.fillStyle = '#4b4740';
    g.font = '36px "Helvetica Neue",Arial,sans-serif';
    g.fillText(en.toUpperCase(), 512, 236);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9d978a, roughness: 0.9, metalness: 0.02 });

/** 地台四周的接触阴影：渲染里最能把模型"压"在地上的东西。 */
function contactTexture() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d');
  if (g) {
    const grd = g.createRadialGradient(128, 128, 10, 128, 128, 124);
    grd.addColorStop(0, 'rgba(0,0,0,0.62)');
    grd.addColorStop(0.5, 'rgba(0,0,0,0.3)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 256, 256);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const contactMat = new THREE.MeshBasicMaterial({
  map: contactTexture(),
  transparent: true,
  depthWrite: false,
  opacity: 0.9,
});

function makeStele(name: string, en: string, w = 7.2): THREE.Group {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(w + 0.7, 0.32, 1.6), stoneMat);
  base.position.y = 0.16;
  const slab = new THREE.Mesh(new THREE.BoxGeometry(w, 1.95, 0.38), stoneMat);
  slab.position.y = 1.3;
  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(w - 0.45, 1.55),
    new THREE.MeshStandardMaterial({ map: steleTexture(name, en), roughness: 0.85, metalness: 0.02 })
  );
  face.position.set(0, 1.36, 0.2);
  g.add(base, slab, face);
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = false;
      o.receiveShadow = true;
    }
  });
  return g;
}

export class LandmarkGallery {
  group = new THREE.Group();
  items: GalleryItem[] = [];
  sky: Sky;
  fill: THREE.DirectionalLight;
  fill2: THREE.DirectionalLight;
  bounce: THREE.DirectionalLight;
  camera: THREE.PerspectiveCamera;
  focused = -1;
  solo = false;
  labels = true;
  tour = false;
  private tourTimer = 0;
  private target = new THREE.Vector3(0, 8, 0);
  private goalTarget = new THREE.Vector3(0, 8, 0);
  private yaw = 0.32;
  private pitch = 0.52;
  private dist = 760;
  private goalYaw = 0.32;
  private goalPitch = 0.52;
  private goalDist = 760;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private mode: TimeMode = 'day';

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.sky = new Sky(scene);
    // 展厅补光：正面偏右的冷光，避免深檐下全黑；不投影，不抢太阳的方向感。
    this.fill = new THREE.DirectionalLight(0xd6e6ff, 0.85);
    this.fill.position.set(320, 260, 620);
    this.fill.castShadow = false;
    scene.add(this.fill);
    // 两排展品面对面站，单主光必然把其中一排的正面打成死黑；补一盏北侧冷光，
    // 只提亮背光面、不投影，避免出现两套互相打架的阴影。
    this.fill2 = new THREE.DirectionalLight(0xdbe7f6, 0.95);
    this.fill2.position.set(-180, 300, -640);
    this.fill2.castShadow = false;
    scene.add(this.fill2);
    // 地面反弹：从下往上打，专治檐下望板/斗拱层的死黑；不投影，不参与主光的明暗关系
    this.bounce = new THREE.DirectionalLight(0xefe9de, 0.55);
    this.bounce.position.set(0, -1, 0.22);
    this.bounce.castShadow = false;
    scene.add(this.bounce);
    scene.add(this.group);
    this.buildGround();
    this.layout();
    this.setTime('day');
    this.overview(0);
    this.applyCamera();
  }

  list() {
    return this.items.map((it, i) => ({
      index: i,
      id: it.def.id,
      name: it.def.name,
      en: it.def.en,
      height: it.def.height,
      x: +it.x.toFixed(1),
      z: +it.z.toFixed(1),
      w: +(it.core.max.x - it.core.min.x).toFixed(1),
      d: +(it.core.max.z - it.core.min.z).toFixed(1),
      h: +(it.core.max.y - it.core.min.y).toFixed(1),
    }));
  }

  private buildGround() {
    // 中灰磨石地坪：太深会把整排展品吞掉，太浅又压不住白台基。
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(16000, 16000),
      new THREE.MeshStandardMaterial({ color: 0x3b4149, roughness: 0.72, metalness: 0.06 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.06;
    floor.receiveShadow = true;
    floor.name = 'gallery-floor';
    this.group.add(floor);

    const b = new Solid();
    // 石铺大道
    b.box(0, -0.04, 0, 1980, 0.12, 1300, [0.30, 0.305, 0.315]);
    // 两侧铜线
    for (const sz of [-1, 1]) b.box(0, 0.06, sz * 302, 1980, 0.035, 1.6, [0.36, 0.29, 0.16]);
    // 中轴石带
    b.box(0, 0.055, 0, 1950, 0.03, 18, [0.24, 0.245, 0.252]);
    // 12m 石缝
    for (let x = -972; x <= 972; x += 12) b.box(x, 0.07, 0, 0.12, 0.014, 610, [0.205, 0.21, 0.218]);
    for (let z = -640; z <= 640; z += 12) b.box(0, 0.07, z, 1960, 0.014, 0.12, [0.205, 0.21, 0.218]);
    // 后排树带（树池 + 树冠），只作背景层次；别用近黑色，逆光下会变成一排黑蘑菇
    for (const sz of [-1, 1]) {
      for (let i = 0; i < 24; i++) {
        const x = -920 + i * 80 + (sz > 0 ? 40 : 0);
        const z = sz * 236;
        b.box(x, 0.02, z, 3.4, 0.14, 3.4, [0.1, 0.105, 0.11]);
        const g = 0.16 + ((i * 7) % 5) * 0.012;
        b.tree(x, 0.12, z, 12 + (i % 3) * 2, [g * 0.62, g, g * 0.7]);
      }
    }
    const g = b.build();
    for (const m of makeMeshes(g, 'gallery-ground')) {
      m.receiveShadow = true;
      this.group.add(m);
    }
  }

  private layout() {
    const gap = 16;
    const rows = [0, 1, 2] as const;
    for (const row of rows) {
      const defs = LANDMARK_DEFS.filter((d) => d.row === row);
      const built: {
        def: LandmarkDef;
        site: ReturnType<typeof buildLandmark>;
        box: THREE.Box3;
        core: THREE.Box3;
        w: number;
        d: number;
        h: number;
      }[] = [];
      for (const def of defs) {
        const site = buildLandmark(def, FLAT, { gallery: true, demo: def.id === 'songwall' });
        const box = site.b.bbox();
        const core = site.b.coreBox();
        built.push({
          def,
          site,
          box,
          core,
          w: box.max.x - box.min.x,
          d: box.max.z - box.min.z,
          h: box.max.y - box.min.y,
        });
      }
      const total = built.reduce((a, b) => a + b.w, 0) + gap * (built.length - 1);
      let cursor = -total / 2;
      const facing = row === 0 ? 0 : Math.PI;
      for (let idx = 0; idx < built.length; idx++) {
        const it = built[idx];
        // 桥区（row 2）不参与横向排布：每座各自居中、沿 Z 并排，读起来像同一段江面
        const cx = row === 2 ? 0 : cursor + it.w / 2;
        const z = row === 2 ? 250 + idx * 84 : row === 1 ? 82 : -82;
        if (row !== 2) cursor += it.w + gap;
        // 摆位用全量 bbox（含台地），保证相邻台地不叠；取景用主体 bbox。
        const fc = it.box.getCenter(new THREE.Vector3());
        const m = new THREE.Matrix4()
          .makeTranslation(cx, 0.02, z)
          .multiply(new THREE.Matrix4().makeRotationY(facing))
          .multiply(new THREE.Matrix4().makeTranslation(-fc.x, -it.box.min.y, -fc.z));
        const g = new THREE.Group();
        const meshes = makeMeshes(it.site.b.build(), it.def.id, { cast: true, doubleSide: true });
        for (const mesh of meshes) g.add(mesh);
        for (const p of it.site.plaques) g.add(makePlaque(p));
        g.applyMatrix4(m);
        this.group.add(g);
        const box = it.box.clone().applyMatrix4(m);
        const core = it.core.clone().applyMatrix4(m);
        const c2 = core.getCenter(new THREE.Vector3());
        // 接触阴影：台地四周一圈渐变暗渍，接住方向光的硬投影
        const shW = (box.max.x - box.min.x) * 1.35;
        const shD = (box.max.z - box.min.z) * 1.35;
        const shadow = new THREE.Mesh(new THREE.PlaneGeometry(shW, shD), contactMat);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.set((box.max.x + box.min.x) / 2, 0.013, (box.max.z + box.min.z) / 2);
        shadow.renderOrder = 2;
        this.group.add(shadow);
        // 浮动标签
        const sprite = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: labelTexture(it.def.name, it.def.en, it.def.height),
            transparent: true,
            depthWrite: false,
            depthTest: true,
          })
        );
        sprite.position.set(c2.x, core.max.y + 6.5, c2.z);
        sprite.scale.set(20, 5, 1);
        sprite.renderOrder = 20;
        this.group.add(sprite);
        // 地面碑牌：靠近建筑本体；窄牌坊/塔把碑让到一侧，别挡住正面。
        const coreW = core.max.x - core.min.x;
        const stele = makeStele(it.def.name, it.def.en, Math.min(5.6, Math.max(3.8, coreW * 0.18)));
        const frontZ =
          row === 0
            ? Math.min(box.max.z - 2.5, core.max.z + 11)
            : Math.max(box.min.z + 2.5, core.min.z - 11);
        const sideX = coreW < 32 ? (coreW / 2 + 4.5) * (row === 0 ? -1 : 1) : 0;
        stele.position.set(c2.x + sideX, 0.02, frontZ);
        stele.rotation.y = row === 0 ? 0 : Math.PI;
        this.group.add(stele);
        this.items.push({
          def: it.def,
          group: g,
          meshes,
          label: sprite,
          stele,
          box,
          core,
          center: c2,
          facing,
          x: cx,
          z,
        });
      }
    }
    this.items.sort((a, b) => LANDMARK_DEFS.indexOf(a.def) - LANDMARK_DEFS.indexOf(b.def));
  }

  /* ------------------------------- 相机 ------------------------------- */

  overview(animate = 1) {
    this.focused = -1;
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9, maxY = 0;
    for (const it of this.items) {
      minX = Math.min(minX, it.box.min.x - 6);
      maxX = Math.max(maxX, it.box.max.x + 6);
      minZ = Math.min(minZ, it.box.min.z - 6);
      maxZ = Math.max(maxZ, it.box.max.z + 6);
      maxY = Math.max(maxY, it.core.max.y);
    }
    this.goalYaw = 0.1;
    this.goalPitch = 0.78;
    this.goalTarget.set((minX + maxX) / 2, 6, (minZ + maxZ) / 2);
    // 逐座投影自己的 8 个角：用"全体的并集盒"会把空体积也算进去，镜头被迫退到很远。
    const cam = this.camera.clone();
    const corners: THREE.Vector3[] = [];
    for (const it of this.items) {
      const b = it.box;
      for (const cx of [b.min.x, b.max.x]) {
        for (const cy of [0, it.core.max.y]) {
          for (const cz of [b.min.z, b.max.z]) corners.push(new THREE.Vector3(cx, cy, cz));
        }
      }
    }
    const t = this.goalTarget;
    let dist = 140;
    for (; dist < 6000; dist *= 1.04) {
      cam.position.set(
        t.x + Math.sin(this.goalYaw) * Math.cos(this.goalPitch) * dist,
        t.y + Math.sin(this.goalPitch) * dist,
        t.z + Math.cos(this.goalYaw) * Math.cos(this.goalPitch) * dist
      );
      cam.lookAt(t);
      cam.updateMatrixWorld();
      let ok = true;
      for (const p of corners) {
        const v = p.clone().project(cam);
        if (Math.abs(v.x) > 0.9 || Math.abs(v.y) > 0.84) { ok = false; break; }
      }
      if (ok) break;
    }
    this.goalDist = Math.min(6000, dist);
    this.setShadowRange(Math.max(120, Math.max(maxX - minX, maxZ - minZ) * 0.55));
    if (!animate) {
      this.target.copy(this.goalTarget);
      this.yaw = this.goalYaw;
      this.pitch = this.goalPitch;
      this.dist = this.goalDist;
    }
    this.refreshVisibility();
  }

  focus(idOrIndex: number | string, view: ViewName = 'three') {
    const idx = typeof idOrIndex === 'number' ? idOrIndex : this.items.findIndex((it) => it.def.id === idOrIndex);
    if (idx < 0 || idx >= this.items.length) return false;
    this.focused = idx;
    const it = this.items[idx];
    const size = it.core.getSize(new THREE.Vector3());
    const h = Math.max(1, size.y);
    this.goalTarget.set(it.center.x, it.core.min.y + h * 0.47, it.center.z);
    // 取景按"半幅宽度 ÷ 视锥半角"算真实距离：老公式把整幅宽当成半径，长条桥被推远了一倍
    const fovR = (this.camera.fov * Math.PI) / 360;
    const asp = this.camera.aspect || 1.6;
    const dW = size.x / 2 / (Math.tan(fovR) * asp);
    const dD = size.z / 2 / (Math.tan(fovR) * asp);
    const dH = size.y / 2 / Math.tan(fovR);
    const base = Math.max(dW, dD, dH) * 1.12;
    const v = VIEWS[view];
    this.goalYaw = it.facing + v.az;
    this.goalPitch = v.pitch;
    this.goalDist = Math.max(16, Math.min(4200, base * v.dist));
    this.setShadowRange(Math.max(42, Math.min(150, Math.max(size.x, size.z) * 0.85)));
    this.solo = true;
    this.refreshVisibility();
    return true;
  }

  next() {
    const i = this.focused < 0 ? 0 : (this.focused + 1) % this.items.length;
    this.focus(i, 'three');
  }

  prev() {
    const i = this.focused < 0 ? this.items.length - 1 : (this.focused - 1 + this.items.length) % this.items.length;
    this.focus(i, 'three');
  }

  setSolo(v: boolean) {
    this.solo = v;
    this.refreshVisibility();
  }

  /** 立即结束相机缓动（批量截图 / 自动化验收用）。 */
  snap() {
    this.target.copy(this.goalTarget);
    this.yaw = this.goalYaw;
    this.pitch = this.goalPitch;
    this.dist = this.goalDist;
    this.applyCamera();
    this.layoutLabels();
  }

  /** 标签按相机距离换算成稳定的屏幕尺寸（快照时也要跑一遍）。 */
  private layoutLabels() {
    for (const it of this.items) {
      if (!it.label.visible) continue;
      const d = this.camera.position.distanceTo(it.label.position);
      const s = Math.max(10, Math.min(68, d * 0.15));
      it.label.scale.set(s, s * 0.28, 1);
    }
  }

  setLabels(v: boolean) {
    this.labels = v;
    this.refreshVisibility();
  }

  setTime(mode: TimeMode) {
    this.mode = mode;
    this.sky.apply(mode);
    if (mode === 'day') {
      // 主世界的天顶偏夜蓝，展厅调成更中性的白天，便于看清瓦色与彩画。
      this.sky.setColors(0x5b8fc4, 0xdfeaf0);
      // 太阳拉高、环境压下去：原来 sun 1.8 / hemi 1.45 / ambient 0.3 几乎是平光，
      // 深檐没有暗部、石台没有明暗交界，整排看起来像玩具。现在让主光说话。
      this.sky.sunDir.set(-0.36, 0.8, 0.48).normalize();
      this.sky.sun.intensity = 2.35;
      this.sky.sun.color.setHex(0xfff2da);
      this.sky.hemi.intensity = 0.95;
      this.sky.ambient.intensity = 0.30;
      this.fill.intensity = 0.3;
      this.fill.color.setHex(0xd6e6ff);
      this.fill2.intensity = 0.95;
      const fog = this.sky.scene.fog as THREE.Fog | null;
      if (fog) {
        fog.color.setHex(0xa9bfd2);
        fog.near = 1400;
        fog.far = 6400;
      }
    } else if (mode === 'dusk') {
      this.sky.hemi.intensity = 1.25;
      this.sky.ambient.intensity = 0.3;
      this.fill.intensity = 0.5;
      this.fill2.intensity = 0.55;
      this.fill.color.setHex(0xffd9b8);
    } else {
      this.sky.hemi.intensity = 0.7;
      this.sky.ambient.intensity = 0.2;
      this.fill.intensity = 0.28;
      this.fill2.intensity = 0.22;
      this.fill.color.setHex(0x9fb6e0);
    }
  }

  /** 阴影相机跟着当前展品收紧，2048 贴图才够锐。 */
  private setShadowRange(half: number) {
    const cam = this.sky.sun.shadow.camera as THREE.OrthographicCamera;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.updateProjectionMatrix();
  }

  get modeName() {
    return this.mode;
  }

  private refreshVisibility() {
    this.items.forEach((it, i) => {
      const visible = !this.solo || this.focused < 0 || i === this.focused;
      it.group.visible = visible;
      it.stele.visible = visible;
      it.label.visible = this.labels && visible;
    });
  }

  attach(dom: HTMLElement) {
    dom.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    });
    dom.addEventListener('pointerup', () => { this.dragging = false; });
    dom.addEventListener('pointercancel', () => { this.dragging = false; });
    dom.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.goalYaw -= dx * 0.0055;
      this.goalPitch = Math.max(0.04, Math.min(1.35, this.goalPitch + dy * 0.004));
    });
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.goalDist = Math.max(12, Math.min(1400, this.goalDist * Math.exp(e.deltaY * 0.0011)));
    }, { passive: false });
  }

  private applyCamera() {
    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * cp * this.dist,
      this.target.y + Math.sin(this.pitch) * this.dist,
      this.target.z + Math.cos(this.yaw) * cp * this.dist
    );
    this.camera.lookAt(this.target);
  }

  update(dt: number, elapsed: number) {
    const k = 1 - Math.exp(-dt * 3.4);
    this.target.lerp(this.goalTarget, k);
    this.yaw += (this.goalYaw - this.yaw) * k;
    this.pitch += (this.goalPitch - this.pitch) * k;
    this.dist += (this.goalDist - this.dist) * k;
    this.applyCamera();
    this.sky.update(elapsed, this.camera, this.target);
    this.layoutLabels();
    if (this.tour && this.focused >= 0) {
      this.tourTimer += dt;
      if (this.tourTimer > 8) {
        this.tourTimer = 0;
        this.next();
      }
    }
  }

  /* ----------------------------- 调试统计 ----------------------------- */

  stats() {
    let tris = 0;
    let calls = 0;
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.visible) {
        const idx = o.geometry.getIndex();
        tris += idx ? idx.count / 3 : (o.geometry.getAttribute('position')?.count ?? 0) / 3;
        calls += 1;
      }
    });
    const l0 = this.items[0]?.label;
    return {
      items: this.items.length,
      tris: Math.round(tris),
      meshes: calls,
      focused: this.focused < 0 ? null : this.items[this.focused].def.id,
      labels: this.items.filter((it) => it.label.visible).length,
      label0: l0
        ? { v: l0.visible, s: +l0.scale.x.toFixed(1), y: +l0.position.y.toFixed(1), p: l0.parent?.type ?? 'none' }
        : null,
    };
  }
}

type ViewName = 'front' | 'three' | 'side' | 'back' | 'top' | 'aerial' | 'close';

export type { ViewName };

const VIEWS: Record<ViewName, { az: number; pitch: number; dist: number }> = {
  front: { az: 0, pitch: 0.14, dist: 1.0 },
  three: { az: 0.52, pitch: 0.28, dist: 1.08 },
  side: { az: Math.PI / 2, pitch: 0.16, dist: 1.04 },
  back: { az: Math.PI, pitch: 0.18, dist: 1.04 },
  top: { az: 0.35, pitch: 1.12, dist: 0.96 },
  aerial: { az: 0.35, pitch: 0.5, dist: 1.38 },
  /** 近景：专门用来看材质（砖缝、瓦垄、木纹、彩画），验收贴图用。 */
  close: { az: 0.22, pitch: 0.08, dist: 0.4 },
};





