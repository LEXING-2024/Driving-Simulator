import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/**
 * 最终调色：ACES + 分离色调 + 暗角 + 颗粒 + sRGB。
 *
 * 为什么自己做 ACES 而不是用 OutputPass：
 * 开了 composer 之后 RenderPass 渲染到 HalfFloat 线性 RT，而 three 会按
 * `renderer.toneMapping` 给**每个内置材质**注入 tonemapping chunk。若保留
 * ACES，建筑/车会在材质里先 ACES 一次，OutputPass 再 ACES 一次，画面发灰；
 * 自定义 ShaderMaterial（路面/天空/水）又完全不走 tonemapping，两套标准打架。
 * 所以统一成：renderer.toneMapping = NoToneMapping（材质不处理），
 * 几何全部以线性 HDR 写入 RT，bloom 在线性空间做，这里一次性 ACES + sRGB。
 */
const GradeShader = {
  name: 'NightGrade',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uExposure: { value: 1.08 },
    uVignette: { value: 0.42 },
    uGrain: { value: 0.005 },
    uTime: { value: 0 },
    /** 0 = 白天（几乎不调色），1 = 深夜（青蓝暗部 + 暖高光） */
    uNight: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uExposure;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uTime;
    uniform float uNight;
    varying vec2 vUv;

    // ACES filmic 拟合（Narkowicz），与 three 的 ACESFilmicToneMapping 同一支族
    vec3 aces(vec3 x) {
      const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }
    vec3 lin2srgb(vec3 c) {
      c = max(c, vec3(0.0));
      return mix(c * 12.92, 1.055 * pow(c, vec3(0.41666)) - 0.055, step(vec3(0.0031308), c));
    }
    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb * uExposure;
      c = aces(c);
      // 分离色调：暗部推向青蓝、高光推向橙。白天把强度压到 0，否则晴天发脏。
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      vec3 cool = vec3(0.80, 0.95, 1.18);
      vec3 warm = vec3(1.16, 1.04, 0.82);
      c *= mix(vec3(1.0), mix(cool, warm, smoothstep(0.04, 0.52, l)), uNight * 0.85);
      // 抬一点暗部：夜雨不是纯黑，暗部全黑会显得像低模
      c += vec3(0.012, 0.014, 0.020) * uNight;
      // 暗角
      vec2 q = vUv - 0.5;
      c *= clamp(1.0 - uVignette * pow(length(q) * 1.45, 2.4), 0.0, 1.0);
      // 细颗粒：只用来打断暗部的 8bit 色带，强度必须极低。
      // 0.028 在夜景的大片暗部会变成"沙沙"的雪花屏，逐帧变化时更明显。
      c += (hash(vUv * 1024.0 + fract(uTime) * 91.7) - 0.5) * uGrain;
      gl_FragColor = vec4(lin2srgb(c), 1.0);
    }
  `,
};

export class PostFX {
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;
  readonly bloom: UnrealBloomPass;
  readonly grade: ShaderPass;
  enabled: boolean;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    this.renderer = renderer;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());

    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    // strength / radius / threshold：阈值压在 0.82，让湿白线与灯一起溢出，
    // 但普通建筑墙面（<0.8）不会糊成一团。
    this.bloom = new UnrealBloomPass(size, 0.62, 0.72, 0.82);
    this.composer.addPass(this.bloom);
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);

    // 默认关（设置里打开）。URL ?postfx=1 只决定首帧，之后由设置面板接管。
    const force = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('postfx') : null;
    this.enabled = force === '1';
    this.applyEnabled(this.enabled);
  }

  /**
   * 开关后处理。切换 toneMapping 会让所有材质重编译一次（约一帧卡顿），
   * 所以只在真正变化时切，别每帧调。
   */
  setEnabled(v: boolean) {
    if (this.enabled === v) return;
    this.enabled = v;
    this.applyEnabled(v);
  }

  private applyEnabled(v: boolean) {
    // 关掉时回到「材质内 ACES + 直出」的原路径：画面与加特效之前逐像素一致。
    this.renderer.toneMapping = v ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = v ? 1 : 1.08;
  }

  setSize(width: number, height: number) {
    this.composer.setSize(width, height);
  }

  /** 夜景/雨量驱动 bloom 与调色强度。night: 0 白天 ~ 1 深夜；wet: 0~1。 */
  setAtmosphere(night: number, wet: number) {
    const n = Math.max(0, Math.min(1, night));
    const w = Math.max(0, Math.min(1, wet));
    // 阈值必须高于「被照亮的墙面/湿白线」：白线在湿地里已经被反射抬到 0.9 附近，
    // 阈值压在 0.9 会让整条车道线拖出白色光带。1.0 以上只剩灯与尾灯在溢出。
    this.bloom.strength = (0.10 + 0.26 * n) * (1 + 0.25 * w);
    this.bloom.threshold = 1.15 - 0.08 * n;
    (this.grade.uniforms.uNight as { value: number }).value = n;
    (this.grade.uniforms.uExposure as { value: number }).value = 0.82 + 0.08 * n;
  }

  render(scene: THREE.Scene, camera: THREE.Camera, dt: number) {
    if (!this.enabled) {
      this.renderer.render(scene, camera);
      return;
    }
    (this.grade.uniforms.uTime as { value: number }).value += dt;
    this.composer.render(dt);
  }
}
