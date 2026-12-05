import * as THREE from 'three';
import { ROAD_LAMP_COUNT } from '../road/roadMaterial';
import type { Props } from './Props';
import type { Vehicle } from '../../vehicle/Vehicle';

/** 光晕点云容量。超出的远处灯直接丢——它们本来也被雾吃掉了。 */
const MAX_GLOW = 520;
/** 参与路面反射的选灯半径（米）。再远的光斑已经落到雾里，纯属浪费 uniform。 */
const REFLECT_RADIUS = 170;
/** 光晕可见半径（米）。 */
const GLOW_RADIUS = 640;

const HEAD_COLOR = new THREE.Color(1.0, 0.78, 0.46); // 路灯：高压钠灯的暖橙
const TAIL_COLOR = new THREE.Color(1.0, 0.10, 0.04);
const HEADLAMP_COLOR = new THREE.Color(1.0, 0.93, 0.76);

/**
 * 灯光池：把「离相机最近的灯」喂给路面 shader，同时把可见范围内的灯头
 * 画成一层加性光晕点云。
 *
 * 为什么不是 PointLight / Sprite：
 * - 全图约 10 万根灯杆（Props.applyStreetLights），真实光源每帧要做 N 次
 *   uniform 上传与阴影剔除，帧率必崩；
 * - 每盏一个 Sprite 就是 10 万个 draw call，同样必崩。
 * 所以走「一个 Points + 12 个 uniform 槽」：视觉上够用，成本恒定。
 */
export class LampField {
  /** 路面 shader 的灯池（vec4: xyz + 强度 / vec3 颜色），与材质共享同一块内存。 */
  readonly pos = new Float32Array(ROAD_LAMP_COUNT * 4);
  readonly col = new Float32Array(ROAD_LAMP_COUNT * 3);

  private props: Props;
  private points: THREE.Points;
  private geo = new THREE.BufferGeometry();
  private gPos = new Float32Array(MAX_GLOW * 3);
  private gCol = new Float32Array(MAX_GLOW * 3);
  private gSize = new Float32Array(MAX_GLOW);
  private mat: THREE.ShaderMaterial;
  private glowCount = 0;
  /** 关掉「夜雨光效」时整层消失：不发光的灯、不画光晕、路面灯池清零。 */
  enabled = true;

  private tmp = new THREE.Vector3();
  private head = new THREE.Vector3();
  private tail = new THREE.Vector3();
  private dir = new THREE.Vector3();

  constructor(scene: THREE.Scene, props: Props) {
    this.props = props;

    this.geo.setAttribute('position', new THREE.BufferAttribute(this.gPos, 3));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.gCol, 3));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.gSize, 1));
    this.geo.setDrawRange(0, 0);

    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 340 } },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      fog: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute vec3 aColor;
        uniform float uScale;
        varying vec3 vColor;
        varying float vFade;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float dist = max(-mv.z, 0.5);
          // 光晕按世界尺寸缩放：近处是大团，远处缩成一个点。
          gl_PointSize = min(aSize * uScale / dist, 220.0);
          gl_Position = projectionMatrix * mv;
          vColor = aColor;
          vFade = clamp(1.0 - dist / 900.0, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vColor;
        varying float vFade;
        void main() {
          vec2 q = gl_PointCoord - 0.5;
          float r = clamp(length(q) * 2.0, 0.0, 1.0);
          float t = 1.0 - r;
          // 两层：宽而淡的散射晕 + 小而硬的灯芯。只有一层会像贴纸。
          float halo = pow(t, 2.6) * 0.55;
          float core = pow(t, 14.0) * 1.6;
          gl_FragColor = vec4(vColor * (halo + core) * vFade, 1.0);
        }
      `,
    });

    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    scene.add(this.points);
  }

  setViewportHeight(h: number) {
    this.mat.uniforms.uScale.value = h * 0.34;
  }

  setEnabled(v: boolean) {
    if (this.enabled === v) return;
    this.enabled = v;
    this.points.visible = v;
    if (!v) {
      // 立刻清空，否则关掉后路面还留着最后一帧的灯池倒影。
      this.pos.fill(0);
      this.col.fill(0);
      this.glowCount = 0;
      this.geo.setDrawRange(0, 0);
    }
  }

  /**
   * @param night 0 = 白天（路灯熄灭），1 = 深夜
   * @param wet   0 = 干燥，1 = 暴雨积水（反射条纹拉长、光晕变大）
   */
  update(px: number, pz: number, vehicle: Vehicle | null, night: number, wet: number) {
    if (!this.enabled) return;
    const n = Math.max(0, Math.min(1, night));
    const w = Math.max(0, Math.min(1, wet));

    this.pos.fill(0);
    this.col.fill(0);
    this.glowCount = 0;

    const reflectR2 = REFLECT_RADIUS * REFLECT_RADIUS;
    const glowR2 = GLOW_RADIUS * GLOW_RADIUS;
    const lampPower = n * (0.50 + 0.22 * w);

    if (lampPower > 0.01) {
      for (const cell of this.props.lampHeads) {
        // 先剔 cell：cell 是 1200m 方块，最近点距离 = 到方块的距离。
        const x0 = cell.cx * 1200;
        const z0 = cell.cz * 1200;
        const dx = Math.max(x0 - px, 0, px - (x0 + 1200));
        const dz = Math.max(z0 - pz, 0, pz - (z0 + 1200));
        if (dx * dx + dz * dz > glowR2) continue;
        const head = cell.pos;
        for (let i = 0; i < head.length; i += 3) {
          const x = head[i];
          const z = head[i + 2];
          const ddx = x - px;
          const ddz = z - pz;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 > glowR2) continue;
          if (d2 < reflectR2) {
            this.pushReflect(x, head[i + 1], z, HEAD_COLOR, lampPower, d2);
          }
          // 光晕数量按距离优先：近的先占位，满了就丢远的。
          if (this.glowCount < MAX_GLOW) {
            this.pushGlow(x, head[i + 1], z, HEAD_COLOR, 1.5, lampPower * (0.85 + 0.3 * w));
          }
        }
      }
    }

    if (vehicle) {
      // 白天车灯照不亮沥青：太阳才是主光源。之前这里不看 night，头灯/尾灯的光池
      // 恒定以满功率写进路面 shader，晴天车尾会拖出一大片红棕色的"假反光"，
      // 整条路像被染色（用户截图里那片发红的路面就是它）。
      const lampMix = 0.08 + 0.92 * n;
      const model = vehicle.model;
      this.head.set(0, 0, 0);
      this.tail.set(0, 0, 0);
      for (const l of model.headLamps) {
        l.getWorldPosition(this.tmp);
        this.head.add(this.tmp);
      }
      for (const l of model.tailLamps) {
        l.getWorldPosition(this.tmp);
        this.tail.add(this.tmp);
      }
      if (model.headLamps.length) this.head.divideScalar(model.headLamps.length);
      if (model.tailLamps.length) this.tail.divideScalar(model.tailLamps.length);

      // 头灯：地面上的光斑在前方 6.5m，不是灯本身的位置——照的是前面的路。
      this.dir.copy(this.head).sub(this.tail);
      this.dir.y = 0;
      if (this.dir.lengthSq() < 1e-4) this.dir.set(0, 0, -1);
      else this.dir.normalize();
      const spot = this.tmp.copy(this.head).addScaledVector(this.dir, 6.5);
      this.pushReflect(spot.x, 0.9, spot.z, HEADLAMP_COLOR, (vehicle.headlights ? 0.34 : 0.08) * lampMix, 0);
      this.pushGlow(this.head.x, this.head.y, this.head.z, HEADLAMP_COLOR, 1.2, (vehicle.headlights ? 0.6 : 0.12) * lampMix);

      // 尾灯：刹车时是参考图里那两根红柱，松刹车时只留一点暗红。
      const brake = vehicle.brake > 0.15 || vehicle.handbrake;
      const tailPower = brake ? 1.15 : 0.42;
      this.pushReflect(this.tail.x, 0.6, this.tail.z, TAIL_COLOR, tailPower * lampMix, 0);
      this.pushGlow(this.tail.x, this.tail.y, this.tail.z, TAIL_COLOR, brake ? 2.0 : 1.1, tailPower * 1.1 * lampMix);
    }

    this.geo.setDrawRange(0, this.glowCount);
    if (this.glowCount > 0) {
      (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.geo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
      (this.geo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  /** 每槽对应的候选距离平方，用于「远了就换掉」。 */
  private slotDist = new Float32Array(ROAD_LAMP_COUNT);

  /** 插入反射灯池：12 个槽，始终保留最近的若干个。 */
  private pushReflect(x: number, y: number, z: number, color: THREE.Color, power: number, d2: number) {
    const pos = this.pos;
    const col = this.col;
    const sd = this.slotDist;
    let slot = -1;
    let worst = 0;
    let worstD = -1;
    for (let k = 0; k < ROAD_LAMP_COUNT; k++) {
      if (pos[k * 4 + 3] <= 0) {
        slot = k;
        break;
      }
      if (sd[k] > worstD) {
        worstD = sd[k];
        worst = k;
      }
    }
    if (slot < 0) {
      // 池子满了：新灯比池里最远的那盏还远，就不占位。
      if (d2 >= worstD) return;
      slot = worst;
    }
    pos[slot * 4] = x;
    pos[slot * 4 + 1] = y;
    pos[slot * 4 + 2] = z;
    pos[slot * 4 + 3] = power;
    col[slot * 3] = color.r;
    col[slot * 3 + 1] = color.g;
    col[slot * 3 + 2] = color.b;
    sd[slot] = d2;
  }

  private pushGlow(x: number, y: number, z: number, color: THREE.Color, size: number, power: number) {
    const i = this.glowCount++;
    this.gPos[i * 3] = x;
    this.gPos[i * 3 + 1] = y;
    this.gPos[i * 3 + 2] = z;
    this.gCol[i * 3] = color.r * power;
    this.gCol[i * 3 + 1] = color.g * power;
    this.gCol[i * 3 + 2] = color.b * power;
    this.gSize[i] = size;
  }

  dispose(scene: THREE.Scene) {
    scene.remove(this.points);
    this.geo.dispose();
    this.mat.dispose();
  }
}
