import * as THREE from 'three';

/** 路面 shader 的灯光池容量。LampField（src/world/scene/LampField.ts）必须一致。 */
export const ROAD_LAMP_COUNT = 12;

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
        /** 1 = 输出线性色（PostFX 的 composer 在管线末端统一 ACES + sRGB）；
         *  0 = 直出（?postfx=0 的老路径），颜色按 sRGB 写。 */
        uOutLinear: { value: 0 },
        /** sRGB→线性之后的补偿增益：ACES 会把 0.02 级暗部再压掉一半，
         *  乘回去才能让沥青停在 #303030 左右，而不是一路掉成纯黑。 */
        uLinearGain: { value: 2.6 },
        /**
         * 灯光池：每帧由 LampField 填入离相机最近的若干盏（路灯/隧道灯/车灯）。
         * 用 uniform 数组而不是 PointLight —— 全图 10 万根灯杆，真实光源会把
         * 前向渲染的 uniform 与 draw call 一起拖死（见 Props.applyStreetLights 注释）。
         */
        uLampPos: { value: new Float32Array(ROAD_LAMP_COUNT * 4) },
        uLampColor: { value: new Float32Array(ROAD_LAMP_COUNT * 3) },
        /** 夜雨光效开关（0/1）。开时白线压暗一档，避免被 bloom 抬成发光带。 */
        uFx: { value: 0 },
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
        uniform float uOutLinear;
        uniform float uLinearGain;
        uniform vec4 uLampPos[${ROAD_LAMP_COUNT}];
        uniform vec3 uLampColor[${ROAD_LAMP_COUNT}];
        uniform float uFx;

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
          // 桥面/高架底面：DoubleSide 会让沥青 shader 的背面也参与渲染。
          // 背面没有标线、也没有正确的受光法线，整块会变成纯黑板；
          // 这里单独给背面一层混凝土色，并压暗靠近板边的位置，读起来才是“桥底”而不是“悬空黑板”。
          if (!gl_FrontFacing) {
            vec3 soffit = vec3(0.46, 0.47, 0.45);
            float edgeAo = mix(0.58, 1.0, smoothstep(0.0, 0.18, min(vUv.x, 1.0 - vUv.x)));
            float grain = noise(vWorld.xz * 0.55);
            soffit *= (0.9 + grain * 0.12) * edgeAo;
            float d = length(cameraPosition - vWorld);
            float fog = smoothstep(uFogNear, uFogFar, d);
            // 本 shader 的颜色是按 sRGB 直觉写的；PostFX 的 composer 把 RT 当线性
            // 空间做 bloom + ACES + lin2srgb，不转线性会被再 gamma 一次，桥底/路面
            // 会整体发白（晴天沥青像积雪）。出口统一 sRGB→线性。
            vec3 soffitSrgb = mix(soffit, uFogColor, fog);
            vec3 soffitLin = min(pow(max(soffitSrgb, vec3(0.0)), vec3(2.2)) * uLinearGain, vec3(6.0));
            gl_FragColor = vec4(mix(soffitSrgb, soffitLin, uOutLinear), 1.0);
            return;
          }
          vec2 uv = vUv;
          float kind = vKind;
          vec3 asphalt = vec3(0.128, 0.130, 0.134);
          float grain = noise(vWorld.xz * 0.9) * 0.5 + noise(vWorld.xz * 4.0) * 0.22 + noise(vWorld.xz * 17.0) * 0.08;
          asphalt *= 0.82 + grain * 0.38;
          float fade = smoothstep(0.04, 0.5, uv.y);
          // 白线：同向车道线、右侧边缘线。黄线：对向中心线、单向幅的左侧边缘线。
          // 两套分开累加，最后分别 mix —— 同一条 ribbon 上左右两侧可能一黄一白。
          float mW = 0.0;
          float mY = 0.0;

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
            // aMark 是位掩码：1=左侧边线，2=右侧边线，4=中心线/车道线，8=设计速度≥60km/h。
            // 每条 ribbon 只画“自己这一侧真正露出来”的线，重叠段交给 owner 画一次。
            float mk = floor(vMark + 0.5);
            float canL = mod(mk, 2.0);
            float canR = mod(floor(mk / 2.0), 2.0);
            float canC = mod(floor(mk / 4.0), 2.0);
            float fast = mod(floor(mk / 8.0), 2.0);
            float w = max(vWidth, 2.0);
            float aa = fwidth(uv.x) * 0.8;
            // band() 的第三参是半宽（软边从 ±0.35 开始到 ±1 淡出），0.10/w 的成线宽约 14cm。
            // 旧写法 0.15/w 实际铺出 20cm 以上，全图标线都粗了一档。
            float lineW = 0.10 / w;
            // 虚线实段占 40%：设计速度≥60km/h 走 6m 实 9m 空（15m 周期），否则 2m 实 4m 空（10m 周期）。
            float period = mix(10.0, 15.0, fast);
            float dash = step(0.6, fract(uv.y / period));

            // 边缘线：右侧恒白；单向幅（o=1）的左侧是中央分隔带/对向幅，按 GB 5768.3-2025 取黄实线。
            float lY = step(0.5, vOneWay);
            float eL = band(uv.x, 0.028, lineW + aa) * canL * 0.9;
            float eR = band(uv.x, 0.972, lineW + aa) * canR * 0.9;
            mY = max(mY, eL * lY);
            mW = max(mW, eL * (1.0 - lY) + eR);

            if (vOneWay < 0.5) {
              // 中心线：≥4 车道双黄实线（线心相距 30cm、缝 15cm）；≤3 车道单黄虚线 4m 实 6m 空。
              float co = 0.15 / w;
              if (vLanes >= 3.5) {
                mY = max(mY, band(uv.x, 0.5 - co, lineW + aa) * canC);
                mY = max(mY, band(uv.x, 0.5 + co, lineW + aa) * canC);
              } else {
                mY = max(mY, band(uv.x, 0.5, lineW + aa) * dash * canC);
              }
              float laneHalf = max(1.0, floor(vLanes * 0.5 + 0.5));
              for (int i = 1; i < 6; i++) {
                float fi = float(i);
                if (fi >= laneHalf) break;
                float off = fi / laneHalf * 0.5;
                mW = max(mW, band(uv.x, 0.5 - off, lineW + aa) * dash * canC);
                mW = max(mW, band(uv.x, 0.5 + off, lineW + aa) * dash * canC);
              }
            } else {
              float lanes = max(1.0, vLanes);
              for (int i = 1; i < 8; i++) {
                float fi = float(i);
                if (fi >= lanes) break;
                mW = max(mW, band(uv.x, fi / lanes, lineW + aa) * dash * canC);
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
          mW *= lenFade;
          mY *= lenFade;

          float ndl = max(dot(vec3(0.0, 1.0, 0.0), normalize(uSun)), 0.0);
          vec3 lit = asphalt * (uAmbient + uSunColor * ndl * 0.9);
          // 天空反射：低角度看过去，湿沥青会整片反射天空。
          // 黄昏太阳贴地时 ndl≈0，路面几乎吃不到直射光，这一项就是路面唯一的"亮源"，
          // 也是原版画面里路面死黑的根因。
          vec3 vdir = normalize(cameraPosition - vWorld);
          float fres = pow(1.0 - clamp(vdir.y, 0.0, 1.0), 2.2);
          // 水膜斑驳：两层噪声决定哪里反光强。均匀的反射看起来像塑料，斑驳的反射才是"湿沥青"。
          float wetN = noise(vec2(uv.y * 0.42, uv.x * 6.0)) * 0.55
                     + noise(vec2(uv.y * 1.70, uv.x * 17.0)) * 0.45;
          float reflect = fres * (0.26 + 0.74 * wetN);
          // 干路面几乎不反射天空：0.72 的常驻强度会让整条路在掠射角变成一条白带
          // （晴天尤其明显，路面看上去像积雪）。只有湿滑时才把反射拉到满值。
          lit += uFogColor * reflect * mix(0.06, 1.15, uWet);
          // ── 灯光池：湿沥青反射的不是天空，是灯 ──
          // 灯在地面上不是一个圆斑，而是一条沿视线方向拉长的椭圆（微粗糙面的
          // 各向异性展宽）。uWet 越大，沿视线拉得越长、横向收得越窄——参考图里
          // 车尾灯那根竖直红柱、路灯那根橙黄长条，都是这一条公式。
          vec2 viewFlat = normalize(cameraPosition.xz - vWorld.xz + vec2(1e-4));
          vec2 viewCross = vec2(-viewFlat.y, viewFlat.x);
          float streakLong = mix(6.0, 11.0, uWet);
          float streakWide = mix(3.0, 1.55, uWet);
          vec3 lampLight = vec3(0.0);
          for (int i = 0; i < ${ROAD_LAMP_COUNT}; i++) {
            vec4 lp = uLampPos[i];
            if (lp.w > 0.002) {
              vec2 d = vWorld.xz - lp.xz;
              float a = dot(d, viewFlat);
              float b = dot(d, viewCross);
              float k = a * a / (streakLong * streakLong) + b * b / (streakWide * streakWide);
              // k² 衰减：线性版在 k<0.3 的核心区几乎恒亮，地面会变成一根"实心光柱"；
              // 平方后中心不动、边缘收得快，才像反光而不是贴了一条发光胶带。
              lampLight += uLampColor[i] * (lp.w / (1.0 + k * k * 6.0));
            }
          }
          // 0.16~0.72：干地只剩一点漫射，湿地理智地亮起来，不能盖过路面本色。
          lit += lampLight * mix(0.16, 0.72, fres) * 0.86;
          // 电影调色 lift：黄昏的湿沥青从来不是纯黑。抬一个最低亮度，
          // 否则逆光时下半屏会塌成一块黑洞，这是"低模感"最明显的来源。
          lit += vec3(0.032, 0.027, 0.025) * (0.55 + 0.45 * wetN);
          // 白线打底、黄线压面：两者 uv.x 不会同时命中，顺序只影响抗锯齿边缘。
          // 白线：开光效时压暗一档（0.74），否则 bloom 会把每条线抬成发光带；
          // 关光效时用原来的 0.86，保证"默认画面"与改造前一致。
          vec3 lineW = mix(vec3(0.86, 0.85, 0.80), vec3(0.74, 0.73, 0.68), uFx);
          lit = mix(lit, lineW, mW * 0.95);
          lit = mix(lit, vec3(0.92, 0.72, 0.24), mY * 0.95);
          float d = length(cameraPosition - vWorld);
          float fog = smoothstep(uFogNear, uFogFar, d);
          // uFogColor 来自 THREE.Fog，颜色管理已经把它转成线性；老路径是 sRGB 直出，
          // 先换回近似 sRGB，两条路才不会一个偏灰一个偏蓝。
          vec3 fogSrgb = pow(max(uFogColor, vec3(0.0)), vec3(1.0 / 2.2));
          vec3 srgb = mix(lit, fogSrgb, fog);
          // PostFX 开启时：本 shader 的颜色按 sRGB 直觉写，先转线性再混雾，交给
          // composer 统一 ACES + sRGB 编码。乘 uLinearGain 抵掉 ACES 对暗部的压缩
          // （不补偿的话沥青会从 #303030 掉到 #1c1c1c，整条路塌成黑洞）。
          vec3 lin = mix(min(pow(max(lit, vec3(0.0)), vec3(2.2)) * uLinearGain, vec3(6.0)), uFogColor, fog);
          gl_FragColor = vec4(mix(srgb, lin, uOutLinear), 1.0);
        }
      `,
    });
  }
