import * as THREE from 'three';

export type TimeMode = 'day' | 'dusk' | 'night';

export class Sky {
  scene: THREE.Scene;
  dome: THREE.Mesh;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  ambient: THREE.AmbientLight;
  private uniforms: Record<string, THREE.IUniform>;
  mode: TimeMode = 'day';
  sunDir = new THREE.Vector3();
  /** 当前时段太阳的直射色（sRGB）。路面等自定义 shader 用同一份，避免一个场景两套日照色。 */
  sunColor = new THREE.Color(0xfff3d6);

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.uniforms = {
      uSunDir: { value: new THREE.Vector3(-0.55, 0.2, 0.34).normalize() },
      uMode: { value: 0 },
      uTime: { value: 0 },
      uTop: { value: new THREE.Color(0x0b1a3a) },
      uHorizon: { value: new THREE.Color(0xffb07a) },
      uSunColor: { value: new THREE.Color(0xffd9a0) },
    };
    const geo = new THREE.SphereGeometry(9000, 32, 20);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vDir;
        uniform vec3 uSunDir;
        uniform float uMode;
        uniform float uTime;
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uSunColor;

        float hash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 19.19);
          return fract(p.x * p.y);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float s = 0.0;
          float a = 0.5;
          for (int i = 0; i < 5; i++) {
            s += noise(p) * a;
            p *= 2.03;
            a *= 0.5;
          }
          return s;
        }
        void main() {
          vec3 d = normalize(vDir);
          float h = clamp(d.y, -0.1, 1.0);
          vec3 sd = normalize(uSunDir);
          float sunDot = max(dot(d, sd), 0.0);

          // 暖带宽度按时段区分：黄昏要铺开到约 27°（0.46），白天/夜晚收窄，避免整片天空被染红。
          float warmTop = uMode > 1.5 ? 0.20 : (uMode > 0.5 ? 0.46 : 0.30);
          float skyT = smoothstep(-0.01, warmTop, h);
          vec3 col = mix(uHorizon, uTop, skyT);

          // 米氏散射：地平线一圈被烘暖，朝太阳方位最强。这是"空气可见"的来源，也是远处楼群融进天的原因。
          float dhL = length(d.xz);
          vec2 sh = normalize(sd.xz + vec2(1e-4));
          float azim = dhL > 1e-3 ? max(dot(d.xz / dhL, sh), 0.0) : 0.5;
          float haze = pow(1.0 - clamp(h, 0.0, 1.0), 5.0);
          float warm = haze * (0.28 + 0.72 * pow(azim, 2.0)) * (0.35 + 0.65 * clamp(sunDot * 2.2, 0.0, 1.0));
          col = mix(col, uSunColor, warm * (uMode > 1.5 ? 0.10 : 0.45));

          // 太阳：圆盘 + 内晕 + 大范围外晕，三级叠加才不是"一个亮点"，而是"一片光"。
          col += uSunColor * pow(sunDot, 6.0) * 0.10;
          col += uSunColor * pow(sunDot, 64.0) * 0.50;
          col += uSunColor * pow(sunDot, 2400.0) * 3.0;
          col += vec3(1.0, 0.95, 0.84) * pow(sunDot, 6000.0) * 10.0;

          // 云层：厚积云。黄昏时迎光面染成金橙、背光面保留冷紫，这是电影感黄昏最关键的辨识特征。
          if (d.y > -0.02) {
            vec2 uv = d.xz / (d.y + 0.24);
            float n1 = fbm(uv * 2.2 + vec2(uTime * 0.0035, uTime * 0.0012));
            float n2 = noise(uv * 8.0 - vec2(uTime * 0.010, uTime * 0.004));
            float c = smoothstep(0.47, 0.68, n1 * 0.74 + n2 * 0.26);
            c *= smoothstep(-0.01, 0.08, d.y);

            float lit = smoothstep(0.05, 0.80, sunDot);
            vec3 cloudCol;
            if (uMode > 1.5) {
              cloudCol = mix(vec3(0.02, 0.025, 0.045), vec3(0.13, 0.14, 0.20), 0.40 + 0.60 * lit);
            } else if (uMode > 0.5) {
              cloudCol = mix(vec3(0.24, 0.18, 0.26),
                             mix(vec3(1.00, 0.54, 0.30), vec3(1.00, 0.88, 0.70), lit),
                             0.25 + 0.75 * lit);
            } else {
              cloudCol = mix(vec3(0.74, 0.80, 0.92), vec3(1.00, 1.00, 0.98), 0.55 + 0.45 * lit);
            }
            col = mix(col, cloudCol, c * (uMode > 1.5 ? 0.60 : 0.92));
          }
          // 夜晚星星
          if (uMode > 1.5) {
            vec2 sp = d.xz * 380.0;
            float st = step(0.997, hash(floor(sp)));
            col += vec3(st) * smoothstep(0.02, 0.2, d.y) * 0.9;
          }
          // 地平线以下
          col = mix(col, vec3(0.05, 0.05, 0.07), smoothstep(0.0, -0.08, d.y));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.dome = new THREE.Mesh(geo, mat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -10;
    scene.add(this.dome);

    this.sun = new THREE.DirectionalLight(0xffc08a, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 600;
    this.sun.shadow.camera.left = -130;
    this.sun.shadow.camera.right = 130;
    this.sun.shadow.camera.top = 130;
    this.sun.shadow.camera.bottom = -130;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.04;
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.hemi = new THREE.HemisphereLight(0x9db4d6, 0x4a3a2c, 0.9);
    scene.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0xffffff, 0.16);
    scene.add(this.ambient);

    scene.fog = new THREE.Fog(0xc8d6dd, 600, 4200);
    this.apply(this.mode);
  }

  /** 展厅等特殊场景可覆盖天顶/地平线颜色（不改主世界的时段配色）。 */
  setColors(top: number, horizon: number) {
    (this.uniforms.uTop.value as THREE.Color).setHex(top);
    (this.uniforms.uHorizon.value as THREE.Color).setHex(horizon);
  }

  apply(mode: TimeMode) {
    this.mode = mode;
    const u = this.uniforms;
    if (mode === 'day') {
      u.uMode.value = 0;
      u.uTop.value.setHex(0x1d4f8a);
      u.uHorizon.value.setHex(0xcfe2ec);
      u.uSunColor.value.setHex(0xfff3d6);
      u.uSunDir.value.set(-0.28, 0.86, 0.42).normalize();
      this.sun.color.setHex(0xfff0d0);
      this.sun.intensity = 2.5;
      this.hemi.color.setHex(0xbdd4ee);
      this.hemi.groundColor.setHex(0x5c5142);
      this.hemi.intensity = 0.95;
      this.ambient.intensity = 0.14;
      (this.scene.fog as THREE.Fog).color.setHex(0xc8d6dd);
      (this.scene.fog as THREE.Fog).near = 600;
      (this.scene.fog as THREE.Fog).far = 4200;
    } else if (mode === 'night') {
      u.uMode.value = 2;
      u.uTop.value.setHex(0x03060f);
      u.uHorizon.value.setHex(0x1b2436);
      u.uSunColor.value.setHex(0x9db8ff);
      u.uSunDir.value.set(-0.3, 0.55, 0.5).normalize();
      this.sun.color.setHex(0x8fa8e0);
      this.sun.intensity = 0.35;
      this.hemi.color.setHex(0x25324a);
      this.hemi.groundColor.setHex(0x0a0908);
      this.hemi.intensity = 0.5;
      this.ambient.intensity = 0.18;
      (this.scene.fog as THREE.Fog).color.setHex(0x0a101c);
      (this.scene.fog as THREE.Fog).near = 300;
      (this.scene.fog as THREE.Fog).far = 2400;
    } else {
      u.uMode.value = 1;
      // 天顶走紫蓝而不是纯蓝：夕阳的紫红是真实黄昏的高空颜色，也是"电影感"和"傍晚"的分界。
      u.uTop.value.setHex(0x3a2a5c);
      u.uHorizon.value.setHex(0xff8c4a);
      u.uSunColor.value.setHex(0xffd3a2);
      // 偏航 12°：正逆光时两侧楼面全在阴影里，看起来像白模；偏一点才形成侧逆光，楼有一侧被扫亮。
      u.uSunDir.value.set(0.9748, 0.105, -0.2227).normalize();
      this.sun.color.setHex(0xffb678);
      this.sun.intensity = 3.6;
      // 天光带紫，阴影面才不是死黑，而是"被天空反射的冷紫"
      this.hemi.color.setHex(0xb08fc0);
      this.hemi.groundColor.setHex(0x7a4a30);
      this.hemi.intensity = 1.28;
      this.ambient.intensity = 0.32;
      // 雾取暖紫而不是灰：雾色必须贴着地平线色，远处楼群才会"融进天空"而不是糊一层灰
      (this.scene.fog as THREE.Fog).color.setHex(0xa87a72);
      (this.scene.fog as THREE.Fog).near = 220;
      (this.scene.fog as THREE.Fog).far = 2800;
    }
    this.sunDir.copy(u.uSunDir.value as THREE.Vector3);
    this.sunColor.copy(u.uSunColor.value as THREE.Color);
  }

  update(time: number, camera: THREE.Camera, focus: THREE.Vector3) {
    this.uniforms.uTime.value = time;
    this.dome.position.copy(camera.position);
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 320);
    this.sun.target.position.copy(focus);
    this.sun.target.updateMatrixWorld();
  }
}
