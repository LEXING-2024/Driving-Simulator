import * as THREE from 'three';

/** 分块共享材质集合；所有道路分块复用同一套，改一次全图生效。 */
export interface RoadMaterialSet {
  road: THREE.ShaderMaterial;
  under: THREE.MeshStandardMaterial;
  mark: THREE.MeshBasicMaterial;
  walk: THREE.MeshStandardMaterial;
  island: THREE.MeshBasicMaterial;
  slip: THREE.MeshBasicMaterial;
}

/** 路面共享 ShaderMaterial：沥青、车道线、桥缝、车辙、湿滑与雾。 */
export function createRoadMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      uniforms: {
        uSun: { value: new THREE.Vector3(-0.4, 0.8, 0.3) },
        uSunColor: { value: new THREE.Color(1.0, 0.82, 0.66) },
        uAmbient: { value: new THREE.Color(0.46, 0.5, 0.58) },
        uFogColor: { value: new THREE.Color(0.7, 0.55, 0.45) },
        uFogNear: { value: 380 },
        uFogFar: { value: 2600 },
        uWet: { value: 0 },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute float aLanes;
        attribute float aOneWay;
        attribute float aKind;
        attribute float aBridge;
        attribute float aWidth;
        attribute float aLen;
        attribute float aMark;
        varying vec2 vUv;
        varying vec3 vWorld;
        varying float vLanes;
        varying float vOneWay;
        varying float vKind;
        varying float vBridge;
        varying float vWidth;
        varying float vLen;
        varying float vMark;
        void main() {
          vUv = uv;
          vLanes = aLanes;
          vOneWay = aOneWay;
          vKind = aKind;
          vBridge = aBridge;
          vWidth = aWidth;
          vLen = aLen;
          vMark = aMark;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        varying vec3 vWorld;
        varying float vLanes;
        varying float vOneWay;
        varying float vKind;
        varying float vBridge;
        varying float vWidth;
        varying float vLen;
        varying float vMark;
        uniform vec3 uSun;
        uniform vec3 uSunColor;
        uniform vec3 uAmbient;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        uniform float uWet;
        uniform float uTime;

        float hash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        float band(float x, float center, float w) {
          return smoothstep(center - w, center - w * 0.35, x) - smoothstep(center + w * 0.35, center + w, x);
        }
        void main() {
          vec2 uv = vUv;
          float kind = vKind;
          vec3 asphalt = vec3(0.105, 0.108, 0.112);
          float grain = noise(vWorld.xz * 0.9) * 0.5 + noise(vWorld.xz * 4.0) * 0.22 + noise(vWorld.xz * 17.0) * 0.08;
          asphalt *= 0.82 + grain * 0.38;
          float fade = smoothstep(0.04, 0.5, uv.y);
          float marks = 0.0;
          vec3 markColor = vec3(0.86, 0.85, 0.8);

          if (kind > 4.5) {
            // 路肩 / 边缘带：比沥青浅一档的深灰，粗颗粒（压实碎石感），无任何标线。
            asphalt = mix(vec3(0.148, 0.145, 0.139), vec3(0.172, 0.168, 0.161), grain);
            asphalt *= mix(1.0, 0.78, uWet);
          } else if (kind > 1.5) {
            asphalt *= 0.92;
          } else if (kind > 0.5) {
            // 人行道铺装
            vec2 g = uv * vec2(vWidth, 1.9);
            vec2 f = abs(fract(vec2(g.x, g.y)) - 0.5);
            float tile = smoothstep(0.46, 0.49, max(f.x, f.y));
            asphalt = mix(vec3(0.31, 0.30, 0.28), vec3(0.36, 0.35, 0.33), grain);
            asphalt -= tile * 0.045;
          } else {
            if (vLanes > 0.5 && vMark > 0.5) {
            // aMark 现在是位掩码：1=左侧边线，2=右侧边线，4=车道线/中心线。
            // 每条 ribbon 只画“自己这一侧真正露出来”的线，重叠段交给 owner 画一次。
            float mk = floor(vMark + 0.5);
            float canL = mod(mk, 2.0);
            float canR = mod(floor(mk / 2.0), 2.0);
            float canC = mod(floor(mk / 4.0), 2.0);
            float w = max(vWidth, 2.0);
            float aa = fwidth(uv.x) * 0.8;
            float lineW = 0.15 / w;
            float edge = band(uv.x, 0.028, lineW + aa) * canL
                       + band(uv.x, 0.972, lineW + aa) * canR;
            marks = max(marks, edge * 0.9);

            float dash = step(0.42, fract(uv.y / 9.0));
            if (vOneWay < 0.5) {
              float laneHalf = max(1.0, floor(vLanes * 0.5 + 0.5));
              for (int i = 1; i < 6; i++) {
                float fi = float(i);
                if (fi >= laneHalf) break;
                float off = fi / laneHalf * 0.5;
                marks = max(marks, band(uv.x, 0.5 - off, lineW + aa) * dash * canC);
                marks = max(marks, band(uv.x, 0.5 + off, lineW + aa) * dash * canC);
              }
              marks = max(marks, band(uv.x, 0.5 - 0.012, 0.006 + aa) * canC);
              marks = max(marks, band(uv.x, 0.5 + 0.012, 0.006 + aa) * canC);
              markColor = mix(vec3(0.86,0.85,0.8), vec3(0.92,0.72,0.24), smoothstep(0.006, 0.022, abs(uv.x - 0.5)));
            } else {
              float lanes = max(1.0, vLanes);
              for (int i = 1; i < 8; i++) {
                float fi = float(i);
                if (fi >= lanes) break;
                marks = max(marks, band(uv.x, fi / lanes, lineW + aa) * dash * canC);
              }
            }
            }
            // 车辙磨损
            float laneCount = max(vLanes, 1.0);
            float lu = fract(uv.x * laneCount);
            float wear = smoothstep(0.18, 0.32, abs(lu - 0.5));
            asphalt *= mix(1.02, 0.9, wear);
            // 桥面伸缩缝
            if (vBridge > 0.5) {
              float joint = step(0.985, fract(uv.y / 42.0));
              asphalt = mix(asphalt, vec3(0.035), joint * 0.6);
            }
            // 湿滑
            asphalt *= mix(1.0, 0.72, uWet);
          }

          // 路口前收线，避免车道线穿进交叉口
          float lenFade = smoothstep(0.0, 9.0, uv.y) * smoothstep(0.0, 9.0, vLen - uv.y);
          marks *= lenFade;

          float ndl = max(dot(vec3(0.0, 1.0, 0.0), normalize(uSun)), 0.0);
          vec3 lit = asphalt * (uAmbient + uSunColor * ndl * 0.9);
          lit = mix(lit, markColor, marks * 0.95);
          float d = length(cameraPosition - vWorld);
          float fog = smoothstep(uFogNear, uFogFar, d);
          vec3 col = mix(lit, uFogColor, fog);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }
