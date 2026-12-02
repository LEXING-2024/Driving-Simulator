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
          // 地平线暖带只占低空一小段，上方迅速过渡到深蓝/靛蓝，避免整片天空被夕阳染红。
          float skyT = smoothstep(0.0, 0.24, h);
          vec3 col = mix(uHorizon, uTop, skyT);
          float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
          // 太阳光晕
          col += uSunColor * pow(sunDot, 20.0) * 0.18;
          col += uSunColor * pow(sunDot, 600.0) * 4.5;
          // 云层
          if (d.y > 0.0) {
            vec2 uv = d.xz / (d.y + 0.28);
            float c = fbm(uv * 1.15 + vec2(uTime * 0.004, uTime * 0.0015));
            c = smoothstep(0.52, 0.78, c) * smoothstep(0.0, 0.18, d.y);
            vec3 cloudCol = mix(vec3(0.28, 0.27, 0.4), vec3(1.0, 0.7, 0.52), sunDot);
            col = mix(col, cloudCol, c * 0.24);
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
      u.uTop.value.setHex(0x20335c);
      u.uHorizon.value.setHex(0xff7a45);
      u.uSunColor.value.setHex(0xffcf9a);
      u.uSunDir.value.set(-0.58, 0.155, 0.36).normalize();
      this.sun.color.setHex(0xffc08a);
      this.sun.intensity = 2.6;
      this.hemi.color.setHex(0xa9bde0);
      this.hemi.groundColor.setHex(0x6a4a34);
      this.hemi.intensity = 1.1;
      this.ambient.intensity = 0.32;
      (this.scene.fog as THREE.Fog).color.setHex(0x6e5f73);
      (this.scene.fog as THREE.Fog).near = 380;
      (this.scene.fog as THREE.Fog).far = 3200;
    }
    this.sunDir.copy(u.uSunDir.value as THREE.Vector3);
  }

  update(time: number, camera: THREE.Camera, focus: THREE.Vector3) {
    this.uniforms.uTime.value = time;
    this.dome.position.copy(camera.position);
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 320);
    this.sun.target.position.copy(focus);
    this.sun.target.updateMatrixWorld();
  }
}
