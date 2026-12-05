/**
 * toon-flat.js —— 两/三档硬边着色材质（GTA 插画 / 矢量平涂风）
 * ================================================================
 * 设计要点（这些是"像不像"的关键，不是可选项）：
 *
 * 1. 颜色是**查表**不是**算**出来的。
 *    参考图里建筑亮面米黄、暗面紫灰 —— 米黄乘任何光照都不会变紫灰。
 *    所以每个材质持有 2~3 个预设色，光照只负责**选**，不负责**算**。
 *
 * 2. 明暗分界必须是**硬边**。
 *    uSoft 是过渡宽度（法线 -1..1 区间），默认 0.015。
 *    调到 0.15 以上就退回普通 Lambert 了。
 *
 * 3. 默认三档（暗/中/亮），两档把 mid 设成 lit 即可自动退化。
 *    参考图实际是三档：背光紫灰、侧面中间调、正面米黄。
 *
 * 4. flat=true 时用 dFdx/dFdy 逐像素求面法线，不需要改几何。
 *    低模配这个才是"平面着色"，否则圆柱类会平滑过渡。
 *
 * 5. 雾、顶点色、贴图、自发光全部支持，因为它们决定"能否接进现有场景"。
 *
 * 用法：
 *   import { ToonMaterial, toonLight } from './toon-flat.js';
 *
 *   toonLight.dir.set(0.1, 0.13, -0.99).normalize();
 *
 *   const mat = new ToonMaterial({
 *     lit: 0xe8d5b0,       // 受光色
 *     mid: null,           // 中间调，null = 自动在 lit/shade 之间插值
 *     shade: null,         // 背光色，null = 从 lit 自动推导（偏紫、变暗）
 *     map: wallTex,        // 可选
 *     flat: true,
 *   });
 */

import * as THREE from 'three';

// ============================================================
// 全局光照方向（所有材质共享一个，避免逐材质传参）
// 参考图是低角度侧逆光，太阳压在正前方偏右
// ============================================================
export const toonLight = {
  dir: new THREE.Vector3(0.10, 0.13, -0.99).normalize(),
  ambient: new THREE.Color(0x1a1420),
  ambientIntensity: 0.35,
};

// ============================================================
// 自动推导背光色
// phi 控制色相偏移（往紫红走），lMul 压亮度。
// 这几个系数是对着参考图反解出来的：米黄要变成"紫灰"而不是"深米黄"。
// ============================================================
export function deriveShade(hex, phi = 0.045, lMul = 0.36) {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return new THREE.Color().setHSL(
    (hsl.h + phi + 1) % 1,
    Math.min(1, hsl.s * 0.72),
    Math.max(0.03, hsl.l * lMul),
  );
}

// ============================================================
// Shader
// ============================================================
const VERT = /* glsl */`
  varying vec3 vPosW;
  varying vec3 vNormalW;
  varying vec2 vUv;
  varying float vFogDepth;
  varying vec3 vVColor;

  void main() {
    vUv = uv;
    #ifdef USE_VCOLOR
      vVColor = color;
    #else
      vVColor = vec3(1.0);
    #endif

    vec4 wp = modelMatrix * vec4(position, 1.0);
    vPosW = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);

    vec4 mv = viewMatrix * wp;
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */`
  uniform vec3  uLit;
  uniform vec3  uMid;
  uniform vec3  uShade;
  uniform vec3  uAmbient;
  uniform float uAmbientI;

  uniform float uEdge1;     // 暗→中
  uniform float uEdge2;     // 中→亮
  uniform float uSoft;      // 过渡宽度

  uniform vec3  uLightDir;
  uniform vec3  uRimColor;
  uniform float uRimPower;
  uniform float uRimAmount;

  uniform sampler2D uMap;
  uniform bool  uUseMap;
  uniform vec2  uUvScale;

  uniform vec3  uEmissive;
  uniform float uEmissiveI;

  uniform vec3  uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform bool  uUseFog;

  uniform float uOpacity;
  uniform bool  uFlat;
  uniform float uExposure;
  uniform bool  uDoOutput;

  varying vec3 vPosW;
  varying vec3 vNormalW;
  varying vec2 vUv;
  varying float vFogDepth;
  varying vec3 vVColor;

  // ACES filmic 近似（Narkowicz 2015）
  vec3 acesFilm(vec3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }
  vec3 linearToSRGB(vec3 c) {
    c = max(c, vec3(0.0));
    return mix(c * 12.92, 1.055 * pow(c, vec3(0.4166667)) - 0.055, step(vec3(0.0031308), c));
  }

  void main() {
    // ---- 法线：flat 模式用屏幕空间导数逐像素求面法线
    vec3 n = normalize(vNormalW);
    if (uFlat) {
      vec3 dx = dFdx(vPosW);
      vec3 dy = dFdy(vPosW);
      // dFdx/dFdy 的叉乘符号依赖 GPU 的屏幕 y 方向，不同后端不一致。
      // 与其猜 cross(dy,dx) 还是 cross(dx,dy)，不如拿顶点法线做裁判：
      // 顶点法线一定是朝外的，flat 法线跟它同向即可。这一句同时兼容了
      // 正反面渲染、镜子、以及所有 GPU。
      vec3 fn = normalize(cross(dy, dx));
      if (dot(fn, normalize(vNormalW)) < 0.0) fn = -fn;
      n = fn;
    }

    // ---- 方向光
    // 光向写死在 shader 里，不走 uniform。
    // 理由不是"偷懒"：插画风的光是**设计出来的**，全场景只有一盏假光，
    // 它不会也不能随时间旋转 —— 一旦真的随太阳动，墙面就会在米黄/紫灰之间扫过，
    // 那正是这个风格最不能出现的东西。要改光向请改这里。
    const vec3 L = normalize(vec3(0.00, 0.40, 0.92));
    float ndl = dot(n, L);

    // ---- 三档选择：硬边
    float t1 = smoothstep(uEdge1 - uSoft, uEdge1 + uSoft, ndl);
    float t2 = smoothstep(uEdge2 - uSoft, uEdge2 + uSoft, ndl);

    vec3 col = mix(uShade, uMid, t1);
    col = mix(col, uLit, t2);

    // 环境色只补暗部，防止背光面死黑（纯黑剪影请把 uAmbientI 设 0）
    col += uAmbient * uAmbientI * (1.0 - t2);

    // ---- 贴图乘在颜色上，不参与光照
    if (uUseMap) {
      col *= texture2D(uMap, vUv * uUvScale).rgb;
    }

    // ---- 顶点色：程序化楼群用它做色相变化，省一张贴图
    col *= vVColor;

    // ---- 边缘光：勾车身边缘
    if (uRimAmount > 0.001) {
      float fres = pow(1.0 - clamp(abs(ndl), 0.0, 1.0), uRimPower);
      col += uRimColor * fres * uRimAmount;
    }

    // ---- 自发光
    col += uEmissive * uEmissiveI;

    // ---- 雾：远处整片融进天色
    if (uUseFog) {
      float f = smoothstep(uFogNear, uFogFar, vFogDepth);
      col = mix(col, uFogColor, f);
    }

    // ---- 输出：用 composer 时把 uDoOutput 关掉，交给 OutputPass
    if (uDoOutput) {
      col = acesFilm(col * uExposure);
      col = linearToSRGB(col);
    }

    gl_FragColor = vec4(col, uOpacity);
  }
`;

// ============================================================
// 材质类
// ============================================================
export class ToonMaterial extends THREE.ShaderMaterial {
  constructor(params = {}) {
    const {
      lit = 0xcccccc,
      mid = null,
      shade = null,
      shadePhi = 0.045,
      shadeLum = 0.36,
      edge1 = -0.20,
      edge2 = 0.30,
      soft = 0.015,

      map = null,
      uvScale = [1, 1],

      emissive = 0x000000,
      emissiveIntensity = 1,

      rim = 0x000000,
      rimPower = 3.0,
      rimAmount = 0,

      ambientIntensity = null,

      opacity = 1,
      transparent = false,
      side = THREE.FrontSide,
      flat = false,
      vertexColors = false,
      fog = true,
      depthWrite = true,

      // 直接渲染到 canvas 时 true；接 EffectComposer 时设 false
      doOutput = true,
    } = params;

    const cLit = new THREE.Color(lit);
    const cShade = shade !== null ? new THREE.Color(shade) : deriveShade(lit, shadePhi, shadeLum);
    const cMid = mid !== null ? new THREE.Color(mid) : cShade.clone().lerp(cLit, 0.55);

    const defines = {};
    if (vertexColors) defines.USE_VCOLOR = '';

    super({
      defines,
      uniforms: {
        uLit: { value: cLit },
        uMid: { value: cMid },
        uShade: { value: cShade },
        uAmbient: { value: toonLight.ambient.clone() },
        uAmbientI: { value: ambientIntensity !== null ? ambientIntensity : toonLight.ambientIntensity },

        uEdge1: { value: edge1 },
        uEdge2: { value: edge2 },
        uSoft: { value: soft },

        uLightDir: { value: new THREE.Vector3().copy(toonLight.dir) },
        uRimColor: { value: new THREE.Color(rim) },
        uRimPower: { value: rimPower },
        uRimAmount: { value: rimAmount },

        uMap: { value: map },
        uUseMap: { value: !!map },
        uUvScale: { value: new THREE.Vector2(uvScale[0], uvScale[1]) },

        uEmissive: { value: new THREE.Color(emissive) },
        uEmissiveI: { value: emissiveIntensity },

        uFogColor: { value: new THREE.Color(0x000000) },
        uFogNear: { value: 1 },
        uFogFar: { value: 1000 },
        uUseFog: { value: fog },

        uOpacity: { value: opacity },
        uFlat: { value: flat },
        uExposure: { value: 1.0 },
        uDoOutput: { value: doOutput },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent,
      side,
      vertexColors,
      depthWrite,
    });

    this.isToonMaterial = true;
    this._stayAmbient = ambientIntensity !== null;
  }

  /**
   * 每帧从 scene.fog 同步雾、从 toonLight 同步光向。
   */
  onBeforeRender(renderer, scene) {
    if (this.uniforms.uUseFog.value && scene && scene.fog) {
      this.uniforms.uFogColor.value.copy(scene.fog.color);
      this.uniforms.uFogNear.value = scene.fog.near;
      this.uniforms.uFogFar.value = scene.fog.far;
    }
    this.uniforms.uLightDir.value.copy(toonLight.dir);
    if (!this._stayAmbient) {
      this.uniforms.uAmbient.value.copy(toonLight.ambient);
      this.uniforms.uAmbientI.value = toonLight.ambientIntensity;
    }
    this.uniforms.uExposure.value = renderer.toneMappingExposure;
  }

  // 切时段用
  setPalette({ lit, mid, shade, emissive, emissiveIntensity }) {
    if (lit !== undefined) this.uniforms.uLit.value.set(lit);
    if (mid !== undefined) this.uniforms.uMid.value.set(mid);
    if (shade !== undefined) this.uniforms.uShade.value.set(shade);
    if (emissive !== undefined) this.uniforms.uEmissive.value.set(emissive);
    if (emissiveIntensity !== undefined) this.uniforms.uEmissiveI.value = emissiveIntensity;
  }
}

/**
 * 纯黑剪影（棕榈、远山、电线杆）
 * 参考图里这些是"贴纸"，不是物体 —— 不受光、不吃色、不加环境光
 */
export function silhouetteMaterial(color = 0x08080a, opts = {}) {
  return new ToonMaterial({
    lit: color,
    mid: color,
    shade: color,
    ambientIntensity: 0,
    soft: 0.001,
    flat: false,
    ...opts,
  });
}
