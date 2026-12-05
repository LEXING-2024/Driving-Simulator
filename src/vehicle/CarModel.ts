import * as THREE from 'three';

/**
 * 1:1 车模（车长 4.62 m / 车宽 1.84 m / 车高 1.45 m）。
 *
 * 所有关键尺寸与 Vehicle 的物理参数一一对应，改这里必须同步改 Vehicle：
 *   轴距 2.78 m  = a(1.32) + b(1.46)   → 前轴 z = -1.32，后轴 z = +1.46
 *   轮距 1.62 m                        → 轮心 x = ±0.81
 *   轮胎半径 0.34 m                    → 轮心 y = 0.34，胎面正好落在 y = 0
 *
 * 建模方式（不是盒子拼的，也不是"平板 + 座舱"两件套）：
 *   1. 侧围是一张**纵向网格曲面**：沿 z 采样 ~110 站，每站从轮拱/门槛线
 *      一直铺到腰线。x 由 `xAt(z,y)` 给出 —— 平面收口（车头车尾收窄）+
 *      腰线内收 + 门槛内收，所以侧面是有弧度的，不是一块平板。
 *   2. 轮拱不是"贴一圈黑塑料"，而是侧围网格的**下边界本身按圆弧抬起**：
 *      下边界 = max(门槛, 轮拱圆弧)，圆弧以上的面才存在，圆弧以下直接开洞。
 *      这就是真轮拱，轮胎从洞里露出来。
 *   3. 引擎盖/后备箱是另一张横向网格，中央比两侧高 16mm（crown），
 *      所以是拱面不是平板；车头车尾各有一张端面把侧围和顶面接起来。
 *   4. 座舱是独立的一组**放样环**（10 点环 × 24 站）：腰线 → 玻璃 → 窗框
 *      → 车顶，一次成型。A/B/C 柱是环上的"窗框带"，不是另外插的方柱；
 *      车顶由环的中心点带出 14mm 拱高。玻璃与车漆是两个材质组，接缝即柱。
 *   5. 转向/滚动层级不变：wheelRoot(y + 前轮 rotation.y) → spin(rotation.x)。
 */
export class CarModel {
  group = new THREE.Group();
  body = new THREE.Group();
  wheels: THREE.Group[] = [];
  glassMesh!: THREE.Mesh;
  brakeMat: THREE.MeshStandardMaterial;
  headMat: THREE.MeshStandardMaterial;
  reverseMat: THREE.MeshStandardMaterial;
  /** 车灯光源锚点。LampField 从这里取世界坐标，喂给路面反射与光晕点云。 */
  headLamps: THREE.Object3D[] = [];
  tailLamps: THREE.Object3D[] = [];

  /** 当前规格（轿车 / SUV），调试台与度量读它 */
  readonly spec: CarSpec;

  /** 与 Vehicle 保持一致的硬尺寸（默认轿车） */
  static readonly LENGTH = 4.62;
  static readonly WIDTH = 1.84;
  static readonly HEIGHT = 1.45;
  static readonly WHEELBASE = 2.78;
  static readonly TRACK = 1.62;
  static readonly WHEEL_R = 0.34;
  static readonly FRONT_AXLE_Z = -1.32;
  static readonly REAR_AXLE_Z = 1.46;

  private spinGroups: THREE.Group[] = [];
  private wheelSpin = 0;
  /** 调试台可以关掉，用来对比"平行转向"和 Ackermann */
  ackermann = true;

  constructor(color = 0xb8351a, spec: CarSpec = SEDAN) {
    applySpec(spec); // 几何函数全部读模块级参数
    this.spec = spec;
    const sp = spec;
    const paint = new THREE.Color(color);
    const paintDark = new THREE.Color(color).multiplyScalar(0.72);
    const dark = new THREE.Color(0x101215);
    const chrome = new THREE.Color(0xb9bec4);
    const rubber = new THREE.Color(0x0b0c0e);

    this.body.position.y = 0.5;
    this.group.add(this.body);
    const inner = new THREE.Group();
    inner.position.y = -0.5;
    this.body.add(inner);

    // ---------- 车身壳体 ----------
    const shell: THREE.BufferGeometry[] = [];
    shell.push(colored(bodySkin(), paint));
    shell.push(colored(endCap(ZF, -1), paint));
    shell.push(colored(endCap(ZR, 1), paint));
    // 底板（几乎看不到，只为把壳封住，别让低角度看穿）
    shell.push(colored(box(sp.WIDTH - 0.12, 0.03, sp.LENGTH - 1.2, 0, ROCKER - 0.01, 0.06), dark));

    // ---------- 黑色件：门槛 / 轮拱唇 / 前后下唇 ----------
    for (const s of [-1, 1]) {
      // 门槛
      shell.push(colored(box(0.045, 0.085, sp.LENGTH * 0.45, s * (xAt(-0.1, ROCKER + 0.05) - 0.012), ROCKER + 0.05, 0.06), dark));
      // 轮拱唇：沿圆弧带宽 ARCH_LIP，跟着侧围的 x 走，不会浮在车漆外面
      for (const cz of [sp.FRONT_AXLE_Z, sp.REAR_AXLE_Z]) {
        shell.push(colored(sp.cladding ? archFlare(s, cz) : archLip(s, cz), dark));
      }
      // SUV：侧裙黑色包围
      if (sp.cladding) {
        shell.push(colored(box(0.05, 0.1, sp.LENGTH * 0.5, s * (xAt(0.1, ROCKER + 0.1) + 0.004), ROCKER + 0.075, 0.1), dark));
      }
    }
    shell.push(colored(box(sp.WIDTH * 0.78, 0.1, 0.022, 0, sp.light.lipY, ZF + 0.005), dark)); // 前下唇
    if (sp.cladding) {
      // 前保险杠下段整片黑塑料 + 两侧竖向进气帘（实车前脸下半都是黑的，不能留一大片白）
      shell.push(colored(box(sp.WIDTH * 0.86, 0.3, 0.014, 0, 0.38, ZF + 0.004), dark));
      for (const s of [-1, 1]) {
        shell.push(colored(box(0.075, 0.26, 0.016, s * sp.WIDTH * 0.42, 0.56, ZF + 0.006), dark));
      }
      shell.push(colored(box(sp.WIDTH * 0.84, 0.26, 0.014, 0, 0.36, ZR - 0.004), dark));
    }
    shell.push(colored(box(sp.WIDTH * 0.75, 0.1, 0.022, 0, sp.rear.lipY, ZR - 0.005), dark)); // 后下唇

    // ---------- 门缝 / 腰线 / 把手 ----------
    for (const s of [-1, 1]) {
      // 门缝：前门前沿、B 柱、后门后沿（按轮拱位置算，不写死）
      const zA = sp.FRONT_AXLE_Z + ARCH_R + 0.022;
      const zB = 0.34;
      const zC = sp.REAR_AXLE_Z - ARCH_R - 0.022;
      for (const zg of [zA, zB, zC]) shell.push(colored(doorGap(s, zg), dark));
      // 门下沿的水平缝 + 门把手（真实车门是四边有缝的，只有竖缝会像贴纸）
      shell.push(colored(sideLine(s, ROCKER + 0.135, zA, zC), dark));
      for (const zh of [(zA + zB) / 2 - 0.06, (zB + zC) / 2 + 0.05]) {
        shell.push(colored(box(0.02, 0.024, 0.145, s * (xAt(zh, BELT_Y - 0.1) + 0.009), BELT_Y - 0.1, zh), new THREE.Color(0x3a4046)));
      }
      shell.push(colored(beltStrip(s), chrome));
    }
    // 后视镜（镜杆 + 壳体 + 镜面）
    for (const s of [-1, 1]) {
      const mz = CAB_ZF - 0.02;
      const my = BELT_Y - 0.01;
      const mx = s * (xAt(mz, my) + 0.03);
      shell.push(colored(box(0.1, 0.028, 0.06, s * (xAt(mz, my) + 0.005), my, mz), paintDark));
      shell.push(colored(box(0.11, 0.075, 0.19, mx + s * 0.03, my + 0.015, mz - 0.005), paint));
      shell.push(colored(box(0.008, 0.062, 0.16, mx + s * 0.086, my + 0.015, mz - 0.01), new THREE.Color(0x2f3740)));
    }

    // ---------- 前脸 ----------
    shell.push(colored(box(sp.light.grilleW, sp.light.grilleH, 0.014, 0, sp.light.grilleY, ZF + 0.002), dark));
    shell.push(colored(box(sp.WIDTH * 0.86, 0.012, 0.01, 0, sp.light.chromeY, ZF + 0.001), chrome));
    shell.push(colored(box(sp.WIDTH * 0.58, sp.light.intakeH, 0.02, 0, sp.light.intakeY, ZF + 0.004), dark));
    shell.push(colored(box(sp.WIDTH * 0.82, 0.012, 0.012, 0, sp.light.plateY + 0.075, ZF - 0.002), dark)); // 保险杠腰缝
    // SUV：格栅镀铬边框 + 银色下护板
    if (sp.cladding) {
      const gy = sp.light.grilleY;
      const gh = sp.light.grilleH;
      const gw = sp.light.grilleW;
      for (const dy of [gh / 2 + 0.007, -gh / 2 - 0.007]) {
        shell.push(colored(box(gw + 0.03, 0.018, 0.018, 0, gy + dy, ZF + 0.002), chrome));
      }
      for (const sx of [-1, 1]) {
        shell.push(colored(box(0.018, gh + 0.032, 0.018, sx * (gw / 2 + 0.009), gy, ZF + 0.002), chrome));
      }
      for (let i = -2; i <= 2; i++) {
        shell.push(colored(box(gw * 0.94, 0.013, 0.008, 0, gy + i * (gh * 0.17), ZF + 0.011), new THREE.Color(0xd7dce1)));
      }
      shell.push(colored(box(sp.WIDTH * 0.46, 0.055, 0.035, 0, sp.light.lipY + 0.035, ZF + 0.004), new THREE.Color(0x8d949b)));
      shell.push(colored(box(sp.WIDTH * 0.42, 0.05, 0.03, 0, sp.rear.lipY + 0.03, ZR - 0.004), new THREE.Color(0x8d949b)));
    }
    for (const s of [-1, 1]) {
      shell.push(colored(box(0.076, 0.034, 0.014, s * sp.light.fogX, sp.light.fogY, ZF + 0.001), new THREE.Color(0xffe9c8)));
    }
    // 雨刮（前风挡下沿两根）+ 鲨鱼鳍天线
    for (const s of [-1, 1]) {
      shell.push(colored(box(0.52, 0.012, 0.018, s * 0.22, yTopAt(CAB_ZF + 0.02) + 0.012, CAB_ZF + 0.03), dark));
    }
    shell.push(colored(box(0.065, 0.052, 0.2, 0, Math.min(ROOF_Y + 0.024, sp.HEIGHT - 0.03), CAB_ZRR - 0.02), dark));

    // ---------- 尾部 ----------
    shell.push(colored(box(sp.WIDTH * 0.82, 0.03, 0.014, 0, sp.rear.seamY, ZR - 0.002), dark));
    for (const s of [-1, 1]) {
      const ex = new THREE.CylinderGeometry(0.045, 0.045, 0.055, 10);
      ex.rotateX(Math.PI / 2);
      ex.translate(s * sp.WIDTH * 0.24, sp.rear.lipY + 0.03, ZR - 0.02);
      shell.push(colored(ex, chrome));
    }
    shell.push(colored(box(sp.WIDTH * 0.71, 0.06, 0.02, 0, sp.rear.lipY + 0.05, ZR - 0.003), dark));
    // 尾门：两侧竖缝 / 牌照凹槽 / 字标 / 后雨刮 / 尾翼
    for (const sx of [-1, 1]) {
      shell.push(colored(box(0.01, 0.6, 0.008, sx * sp.WIDTH * 0.37, sp.rear.seamY - 0.3, ZR - 0.001), dark));
    }
    shell.push(colored(box(0.52, 0.175, 0.014, 0, sp.rear.plateY, ZR - 0.004), new THREE.Color(0x23272c)));
    shell.push(colored(box(0.19, 0.042, 0.01, 0, sp.rear.plateY + 0.42, ZR + 0.001), chrome));
    if (sp.cladding) {
      const yTopRear = cabinRoofY(sp.cabZR);
      shell.push(colored(box(0.4, 0.016, 0.02, 0, BELT_Y + 0.055, ZR + 0.006), dark));
      shell.push(colored(box(sp.WIDTH * 0.9, 0.05, 0.2, 0, yTopRear + 0.008, Math.min(sp.cabZR - 0.012, ZR - 0.118)), paint));
      shell.push(colored(box(sp.WIDTH * 0.86, 0.022, 0.16, 0, yTopRear - 0.016, Math.min(sp.cabZR - 0.01, ZR - 0.12)), dark));
    }

    const bodyGeo = merge(shell);
    const bodyMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      metalness: 0.0,
      roughness: 0.3,
      clearcoat: 1,
      clearcoatRoughness: 0.06,
      envMapIntensity: 1.45,
    });
    const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    inner.add(bodyMesh);

    // 轮拱内衬：真轮拱后面必须是黑的，否则会透到对面车漆
    const linerMat = new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.92, side: THREE.DoubleSide });
    for (const cz of [sp.FRONT_AXLE_Z, sp.REAR_AXLE_Z]) {
      const r = ARCH_R - 0.003;
      const g = new THREE.CylinderGeometry(r, r, sp.WIDTH - 0.16, 18, 1, true, 0, Math.PI);
      g.rotateZ(Math.PI / 2);
      const liner = new THREE.Mesh(g, linerMat);
      liner.position.set(0, WHEEL_R, cz);
      inner.add(liner);
    }

    // ---------- 座舱（玻璃 / 车漆 两个材质组，共用同一张放样面） ----------
    for (const s of [-1, 1]) {
      shell.push(colored(dripTrim(s as 1 | -1), new THREE.Color(0x1d2024)));
      shell.push(colored(dripChrome(s as 1 | -1), chrome));
    }
    const cab = cabinLoft();
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x101a22,
      metalness: 0.1,
      envMapIntensity: 2.2,
      roughness: 0.05,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    });
    const cabPaintMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      metalness: 0.0,
      roughness: 0.28,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.15,
    });
    const glass = new THREE.Mesh(cab.glass, glassMat);
    glass.castShadow = false;
    glass.renderOrder = 2;
    inner.add(glass);
    this.glassMesh = glass;

    const cabPaint = new THREE.Mesh(colored(cab.paint, paint), cabPaintMat);
    cabPaint.castShadow = true;
    inner.add(cabPaint);

    // 窗下镀铬饰条
    const trims: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      trims.push(colored(beltChrome(s), chrome));
    }
    const trim = new THREE.Mesh(merge(trims), new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.9, roughness: 0.25 }));
    inner.add(trim);

    // ---------- 车顶行李架（SUV） ----------
    if (sp.roofRails) {
      const rails: THREE.BufferGeometry[] = [];
      const z0 = CAB_ZFR + 0.1;
      const z1 = CAB_ZRR - 0.08;
      const hw = cabinBaseHalf((z0 + z1) / 2) * 0.8 - 0.05;
      for (const s of [-1, 1]) {
        rails.push(colored(box(0.045, 0.04, z1 - z0, s * hw, ROOF_Y + 0.027, (z0 + z1) / 2), new THREE.Color(0x2a2e33)));
        for (const z of [z0 + 0.08, z1 - 0.08]) {
          rails.push(colored(box(0.032, 0.03, 0.06, s * hw, ROOF_Y + 0.004, z), new THREE.Color(0x2a2e33)));
        }
      }
      inner.add(new THREE.Mesh(merge(rails), new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.5, roughness: 0.45 })));
    }

    // ---------- 内饰（隔着玻璃能看见一点） ----------
    const interiorParts: THREE.BufferGeometry[] = [];
    const cabinCol = new THREE.Color(0x141110);
    const seatCol = new THREE.Color(0x1c1815);
    const cy = sp.cabin;
    interiorParts.push(colored(box(sp.WIDTH - 0.34, 0.03, 2.2, 0, cy.floorY, 0.45), cabinCol)); // 地板
    interiorParts.push(colored(box(sp.WIDTH - 0.38, 0.17, 0.34, 0, cy.dashY, -0.5), cabinCol)); // 仪表台
    for (const x of [-0.33, 0.33]) {
      interiorParts.push(colored(box(0.4, 0.12, 0.44, x, cy.seatY, 0.08), seatCol));
      interiorParts.push(colored(box(0.38, 0.42, 0.09, x, cy.seatY + 0.17, 0.29), seatCol));
      interiorParts.push(colored(box(0.24, 0.15, 0.075, x, cy.seatY + 0.27, 0.32), seatCol));
    }
    interiorParts.push(colored(box(sp.WIDTH - 0.6, 0.11, 0.42, 0, cy.seatY, 1.06), seatCol));
    interiorParts.push(colored(box(sp.WIDTH - 0.6, 0.38, 0.09, 0, cy.seatY + 0.17, 1.25), seatCol));
    interiorParts.push(colored(box(0.17, 0.13, 1.1, 0, cy.floorY + 0.02, 0.42), cabinCol));
    const steering = new THREE.TorusGeometry(0.152, 0.017, 6, 20);
    steering.rotateX(-1.25);
    steering.translate(-0.33, cy.wheelY, -0.24);
    interiorParts.push(colored(steering, new THREE.Color(0x0a0a0b)));
    inner.add(new THREE.Mesh(merge(interiorParts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })));

    // ---------- 车灯 ----------
    this.headMat = new THREE.MeshStandardMaterial({
      color: 0xfff6e2,
      emissive: 0xfff0c8,
      emissiveIntensity: 1.15,
      roughness: 0.18,
      metalness: 0.1,
    });
    for (const s of [-1, 1]) {
      const housing = new THREE.Mesh(
        new THREE.BoxGeometry(sp.WIDTH * 0.2, sp.light.headH + 0.026, 0.014),
        new THREE.MeshStandardMaterial({ color: 0x14171b, roughness: 0.35, metalness: 0.3 })
      );
      housing.position.set(s * sp.WIDTH * 0.315, sp.light.headY, ZF + 0.006);
      housing.rotation.y = -s * 0.05;
      inner.add(housing);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(sp.WIDTH * 0.176, sp.light.headH * 0.74, 0.016), this.headMat);
      lamp.position.set(s * sp.WIDTH * 0.315, sp.light.headY, ZF + 0.001);
      lamp.rotation.y = -s * 0.05;
      inner.add(lamp);
      this.headLamps.push(lamp);
      // 日行灯条
      const drl = new THREE.Mesh(
        new THREE.BoxGeometry(sp.WIDTH * 0.24, 0.016, 0.012),
        new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4d8, emissiveIntensity: 1.6, roughness: 0.2 })
      );
      drl.position.set(s * sp.WIDTH * 0.29, sp.light.drlY, ZF + 0.004);
      drl.rotation.y = -s * 0.05;
      inner.add(drl);
    }
    this.brakeMat = new THREE.MeshStandardMaterial({
      color: 0xff2a1a,
      emissive: 0xff1408,
      emissiveIntensity: 0.35,
      roughness: 0.26,
    });
    for (const s of [-1, 1]) {
      const rh = new THREE.Mesh(
        new THREE.BoxGeometry(sp.WIDTH * 0.33, sp.rear.lampH + 0.018, 0.014),
        new THREE.MeshStandardMaterial({ color: 0x2a0d0b, roughness: 0.4, metalness: 0.2 })
      );
      rh.position.set(s * sp.WIDTH * 0.3, sp.rear.lampY, ZR - 0.007);
      rh.rotation.y = s * 0.04;
      inner.add(rh);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(sp.WIDTH * 0.3, sp.rear.lampH * 0.74, 0.016), this.brakeMat);
      lamp.position.set(s * sp.WIDTH * 0.3, sp.rear.lampY, ZR - 0.001);
      lamp.rotation.y = s * 0.04;
      inner.add(lamp);
      this.tailLamps.push(lamp);
    }
    const lightBar = new THREE.Mesh(new THREE.BoxGeometry(sp.WIDTH * 0.55, 0.03, 0.012), this.brakeMat);
    lightBar.position.set(0, sp.rear.barY, ZR - 0.001);
    inner.add(lightBar);
    this.tailLamps.push(lightBar);
    this.reverseMat = new THREE.MeshStandardMaterial({
      color: 0xf4f4e8,
      emissive: 0xffffff,
      emissiveIntensity: 0,
      roughness: 0.3,
    });
    for (const s of [-1, 1]) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.035, 0.016), this.reverseMat);
      lamp.position.set(s * sp.WIDTH * 0.185, sp.rear.reverseY, ZR - 0.001);
      inner.add(lamp);
    }

    // ---------- 车牌 ----------
    const plateTex = plateTexture();
    const plateMat = new THREE.MeshBasicMaterial({ map: plateTex });
    const front = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.13), plateMat);
    front.position.set(0, sp.light.plateY, ZF - 0.006);
    front.rotation.y = Math.PI;
    inner.add(front);
    const rear = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.13), plateMat);
    rear.position.set(0, sp.rear.plateY, ZR + 0.006);
    inner.add(rear);

    // ---------- 四轮 ----------
    // 多边形圆柱的顶点要落在真实半径上（否则 N 边形内切，胎径会小 1cm）
    const rOut = WHEEL_R / Math.cos(Math.PI / 26);
    const tireGeo = new THREE.CylinderGeometry(rOut, rOut, sp.TIRE_W, 26);
    tireGeo.rotateZ(Math.PI / 2);
    const tireMat = new THREE.MeshStandardMaterial({ color: rubber, roughness: 0.95 });
    const halfTrack = sp.TRACK / 2;
    const positions: [number, number, number, 1 | -1][] = [
      [-halfTrack, WHEEL_R, sp.FRONT_AXLE_Z, -1],
      [halfTrack, WHEEL_R, sp.FRONT_AXLE_Z, 1],
      [-halfTrack, WHEEL_R, sp.REAR_AXLE_Z, -1],
      [halfTrack, WHEEL_R, sp.REAR_AXLE_Z, 1],
    ];
    for (const [x, y, z, side] of positions) {
      const root = new THREE.Group();
      root.position.set(x, y, z);
      const spin = new THREE.Group();
      root.add(spin);

      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;
      spin.add(tire);

      const k = WHEEL_R / 0.34;
      const wall = new THREE.Mesh(
        new THREE.RingGeometry(0.252 * k, 0.339 * k, 44),
        new THREE.MeshStandardMaterial({ color: 0x1a1c1f, roughness: 0.92 })
      );
      wall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      wall.position.x = side * (sp.TIRE_W / 2 + 0.001);
      spin.add(wall);

      const rim = new THREE.Mesh(this.rimGeometry(side), new THREE.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0.62,
        roughness: 0.28,
      }));
      rim.castShadow = true;
      spin.add(rim);

      this.group.add(root);
      this.wheels.push(root);
      this.spinGroups.push(spin);
    }
  }

  /** 轮辋：外圈唇 + 5 辐（带内凹）+ 轮毂 + 刹车盘。辐条之间必须露刹车盘。 */
  private rimGeometry(side: 1 | -1) {
    const parts: THREE.BufferGeometry[] = [];
    const silver = new THREE.Color(0xa7adb4);
    const dark = new THREE.Color(0x14161a);
    const disc = new THREE.Color(0x2f3438);
    const xOut = side * 0.116;

    const lip = new THREE.CylinderGeometry(0.246, 0.246, 0.03, 26, 1, true);
    lip.rotateZ(Math.PI / 2);
    lip.translate(xOut, 0, 0);
    parts.push(colored(lip, silver));

    // 轮辋盘面（辐条根部一层薄环，避免从辐条缝直接看到胎内）
    const face = new THREE.RingGeometry(0.09, 0.232, 26);
    face.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
    face.translate(side * 0.096, 0, 0);
    parts.push(colored(face, dark));

    // 5 组双辐：每组两根 5cm 宽的辐条，中间留一道窄缝 —— 真铝合金轮圈的样子
    for (let i = 0; i < 5; i++) {
      for (const t of [-1, 1]) {
        const a = (i * Math.PI * 2) / 5 + t * 0.062;
        const spoke = new THREE.BoxGeometry(0.05, 0.152, 0.026);
        spoke.translate(0, 0.15, side * 0.013);
        spoke.rotateX(a);
        spoke.translate(side * 0.117, 0, 0);
        parts.push(colored(spoke, silver));
      }
      // 两组辐条之间的凹槽，让盘面有层次（不再是纯黑）
      const slot = new THREE.BoxGeometry(0.03, 0.13, 0.008);
      slot.translate(0, 0.15, side * 0.005);
      slot.rotateX((i * Math.PI * 2) / 5 + Math.PI / 5);
      slot.translate(side * 0.1, 0, 0);
      parts.push(colored(slot, new THREE.Color(0x1f2226)));
    }
    // 刹车卡钳（红色，从辐条缝里露出来）
    const caliper = new THREE.BoxGeometry(0.03, 0.1, 0.062);
    caliper.translate(side * 0.062, 0.104, 0.03);
    parts.push(colored(caliper, new THREE.Color(0xb02418)));

    const hub = new THREE.CylinderGeometry(0.062, 0.062, 0.034, 14);
    hub.rotateZ(Math.PI / 2);
    hub.translate(side * 0.122, 0, 0);
    parts.push(colored(hub, silver));

    const rotor = new THREE.CylinderGeometry(0.168, 0.168, 0.02, 20);
    rotor.rotateZ(Math.PI / 2);
    rotor.translate(side * 0.05, 0, 0);
    parts.push(colored(rotor, disc));

    return merge(parts);
  }

  /** 轮胎直径（几何空间量，不受滚动角度影响）。 */
  tireDiameter() {
    const tire = this.spinGroups[0].children[0] as THREE.Mesh;
    tire.geometry.computeBoundingBox();
    const bb = tire.geometry.boundingBox!;
    return bb.max.y - bb.min.y;
  }

  /** 某个轮子的触地高度（0 = 正好落地）。 */
  wheelGround(i: number) {
    return this.group.position.y + this.wheels[i].position.y - this.spec.WHEEL_R;
  }

  /**
   * @param speed 有符号纵向速度（m/s），前进为 +u
   * @param steer 物理前轮转角（rad），正 = 右转
   * @param wheelComp 四轮悬挂补偿（m），顺序 FL/FR/RL/RR
   */
  update(dt: number, speed: number, steer: number, brake: boolean, reverse: boolean, wheelComp?: number[]) {
    // 前进（+u）时车轮应向前滚：绕 +X 的角速度为负。
    this.wheelSpin -= (speed / this.spec.WHEEL_R) * dt;
    const TWO = Math.PI * 2;
    if (this.wheelSpin > TWO) this.wheelSpin -= TWO;
    if (this.wheelSpin < -TWO) this.wheelSpin += TWO;

    const half = this.spec.TRACK / 2;
    const ad = Math.abs(steer);
    let inner = steer;
    let outer = steer;
    if (ad > 1e-5 && this.ackermann) {
      const radius = this.spec.WHEELBASE / Math.tan(ad);
      const sign = Math.sign(steer);
      inner = sign * Math.atan(this.spec.WHEELBASE / Math.max(0.6, radius - half));
      outer = sign * Math.atan(this.spec.WHEELBASE / (radius + half));
    }

    for (let i = 0; i < 4; i++) {
      const root = this.wheels[i];
      const comp = wheelComp?.[i] ?? 0;
      root.position.y = this.spec.WHEEL_R + THREE.MathUtils.clamp(comp, -0.09, 0.09);
      if (i < 2) {
        // 右转（steer>0）时右前轮是内侧轮，转角更大；左转反之。
        const isRight = i === 1;
        const angle = isRight === (steer >= 0) ? inner : outer;
        root.rotation.y = -angle;
      }
      this.spinGroups[i].rotation.x = this.wheelSpin;
    }

    this.brakeMat.emissiveIntensity = brake ? 3.4 : 0.35;
    this.reverseMat.emissiveIntensity = reverse ? 2.2 : 0;
  }

  setHeadlights(on: boolean) {
    this.headMat.emissiveIntensity = on ? 2.6 : 0.8;
  }

  /**
   * 局部坐标下的整车包围盒（静态尺寸）。
   * 会临时把车身姿态、转向、滚动全部归零再量 —— 否则 AABB 会随旋转膨胀，
   * 调试台会把 4.62 m 的车长量成 4.7~4.9m。
   */
  measure() {
    const gp = this.group.position.clone();
    const gr = this.group.rotation.clone();
    const bp = this.body.position.clone();
    const br = this.body.rotation.clone();
    const wy = this.wheels.map((w) => w.rotation.y);
    const sx = this.spinGroups.map((s) => s.rotation.x);

    this.group.position.set(0, 0, 0);
    this.group.rotation.set(0, 0, 0);
    this.body.position.set(0, 0.5, 0);
    this.body.rotation.set(0, 0, 0);
    this.wheels.forEach((w) => (w.rotation.y = 0));
    this.spinGroups.forEach((s) => (s.rotation.x = 0));

    this.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.group);

    this.group.position.copy(gp);
    this.group.rotation.copy(gr);
    this.body.position.copy(bp);
    this.body.rotation.copy(br);
    this.wheels.forEach((w, i) => (w.rotation.y = wy[i]));
    this.spinGroups.forEach((s, i) => (s.rotation.x = sx[i]));
    this.group.updateMatrixWorld(true);
    return box;
  }
}

/* ==================================================================== */
/*                            车身曲面参数                               */
/* ==================================================================== */

/* ==================================================================== */
/*                          车身规格（轿车 / SUV）                        */
/* ==================================================================== */

export interface CarSpec {
  id: 'sedan' | 'suv';
  name: string;
  LENGTH: number; WIDTH: number; HEIGHT: number;
  WHEELBASE: number; TRACK: number; WHEEL_R: number; TIRE_W: number;
  FRONT_AXLE_Z: number; REAR_AXLE_Z: number;
  ZF: number; ZR: number;
  ROCKER: number; BELT_Y: number; ROOF_Y: number; ARCH_R: number;
  /** 腰线 / 引擎盖 / 后备箱上轮廓（侧视控制点） */
  top: [number, number][];
  crown: number; taper: number; bulge: number; sail: number;
  cabZF: number; cabZFR: number; cabZRR: number; cabZR: number;
  roofF: number; roofR: number;
  bPillar: [number, number];
  archLip: number;
  light: {
    headY: number; headH: number; drlY: number; grilleY: number; grilleW: number; grilleH: number;
    chromeY: number; intakeY: number; intakeH: number; fogY: number; fogX: number; plateY: number; lipY: number;
  };
  rear: { lampY: number; lampH: number; barY: number; reverseY: number; plateY: number; lipY: number; seamY: number };
  cabin: { floorY: number; dashY: number; seatY: number; wheelY: number };
  roofRails?: boolean;
  cladding?: boolean;
}

/** 轿车：4.62 × 1.84 × 1.45，轴距 2.78，轮胎 Ø0.68 */
export const SEDAN: CarSpec = {
  id: 'sedan',
  name: '轿车',
  LENGTH: 4.62, WIDTH: 1.84, HEIGHT: 1.45,
  WHEELBASE: 2.78, TRACK: 1.62, WHEEL_R: 0.34, TIRE_W: 0.225,
  FRONT_AXLE_Z: -1.32, REAR_AXLE_Z: 1.46,
  ZF: -2.3, ZR: 2.3,
  ROCKER: 0.155, BELT_Y: 0.995, ROOF_Y: 1.43, ARCH_R: 0.362,
  top: [
    [-2.3, 0.838], [-2.24, 0.868], [-2.05, 0.9], [-1.75, 0.93], [-1.32, 0.952],
    [-0.95, 0.972], [-0.7, 0.986], [-0.2, 0.995], [0.5, 0.999], [1.05, 1.004],
    [1.45, 0.998], [1.8, 0.985], [2.1, 0.958], [2.24, 0.926], [2.3, 0.88],
  ],
  crown: 0.026, taper: 0.075, bulge: 0.138, sail: 0.44,
  cabZF: -0.7, cabZFR: -0.1, cabZRR: 0.88, cabZR: 1.52,
  roofF: 0.92, roofR: 1.05,
  bPillar: [0.27, 0.4],
  archLip: 0.036,
  light: { headY: 0.79, headH: 0.09, drlY: 0.752, grilleY: 0.79, grilleW: 0.64, grilleH: 0.086,
    chromeY: 0.838, intakeY: 0.36, intakeH: 0.11, fogY: 0.31, fogX: 0.7, plateY: 0.445, lipY: 0.23 },
  rear: { lampY: 0.775, lampH: 0.115, barY: 0.775, reverseY: 0.9, plateY: 0.62, lipY: 0.235, seamY: 0.6 },
  cabin: { floorY: 0.978, dashY: 1.075, seatY: 1.03, wheelY: 1.12 },
};

/** 国产紧凑型 SUV：4.70 × 1.89 × 1.68，轴距 2.78（与物理同平台），轮胎 Ø0.71 */
export const SUV: CarSpec = {
  id: 'suv',
  name: 'SUV',
  LENGTH: 4.7, WIDTH: 1.89, HEIGHT: 1.68,
  WHEELBASE: 2.78, TRACK: 1.62, WHEEL_R: 0.355, TIRE_W: 0.235,
  FRONT_AXLE_Z: -1.32, REAR_AXLE_Z: 1.46,
  ZF: -2.35, ZR: 2.35,
  ROCKER: 0.21, BELT_Y: 1.085, ROOF_Y: 1.622, ARCH_R: 0.383,
  top: [
    [-2.35, 0.945], [-2.26, 0.978], [-2.05, 1.012], [-1.7, 1.04], [-1.32, 1.056],
    [-0.9, 1.066], [-0.5, 1.072], [0.1, 1.078], [0.7, 1.082], [1.2, 1.08],
    [1.6, 1.072], [1.95, 1.058], [2.18, 1.036], [2.3, 1.01], [2.35, 0.975],
  ],
  crown: 0.024, taper: 0.055, bulge: 0.105, sail: 0.42,
  cabZF: -0.9, cabZFR: -0.3, cabZRR: 1.95, cabZR: 2.3,
  roofF: 0.78, roofR: 1.5,
  bPillar: [0.3, 0.44],
  archLip: 0.095,
  light: { headY: 0.9, headH: 0.072, drlY: 0.855, grilleY: 0.735, grilleW: 1.16, grilleH: 0.34,
    chromeY: 0.955, intakeY: 0.4, intakeH: 0.13, fogY: 0.35, fogX: 0.74, plateY: 0.5, lipY: 0.27 },
  rear: { lampY: 0.885, lampH: 0.115, barY: 0.885, reverseY: 0.99, plateY: 0.6, lipY: 0.3, seamY: 0.755 },
  cabin: { floorY: 1.03, dashY: 1.145, seatY: 1.1, wheelY: 1.19 },
  roofRails: true,
  cladding: true,
};

/* ---- 几何函数读的模块级参数：构造时由 applySpec 写入 ---- */
let ZF = -2.3;
let ZR = 2.3;
let HW = 0.92;
let ROCKER = 0.155;
let BELT_Y = 0.995;
let ROOF_Y = 1.43;
let ARCH_R = 0.375;
let AXLES = [-1.32, 1.46];
let WHEEL_R = 0.34;
let CROWN = 0.016;
let TAPER = 0.075;
let BULGE = 0.138;
let SAIL = 0.44;
let ARCH_LIP = 0.036;
let ROOF_F = 0.92;
let ROOF_R = 1.05;
let BP_A = 0.27;
let BP_B = 0.4;
let CAB_ZF = -0.7;
let CAB_ZFR = -0.1;
let CAB_ZRR = 0.88;
let CAB_ZR = 1.52;
let CAB_Z: number[] = [];

/** 把一套规格写进模块级变量（几何函数全部读它们） */
function applySpec(s: CarSpec) {
  ZF = s.ZF; ZR = s.ZR; HW = s.WIDTH / 2;
  ROCKER = s.ROCKER; BELT_Y = s.BELT_Y; ROOF_Y = s.ROOF_Y; ARCH_R = s.ARCH_R;
  AXLES = [s.FRONT_AXLE_Z, s.REAR_AXLE_Z];
  WHEEL_R = s.WHEEL_R;
  CROWN = s.crown; TAPER = s.taper; BULGE = s.bulge; SAIL = s.sail; ARCH_LIP = s.archLip;
  ROOF_F = s.roofF; ROOF_R = s.roofR;
  BP_A = s.bPillar[0]; BP_B = s.bPillar[1];
  CAB_ZF = s.cabZF; CAB_ZFR = s.cabZFR; CAB_ZRR = s.cabZRR; CAB_ZR = s.cabZR;
  CAB_Z = cabStations(CAB_ZF, CAB_ZFR, CAB_ZRR, CAB_ZR);
  yTopAt = spline(s.top);
}

/** 座舱放样站位：风挡/后窗段加密，车顶段稀疏 */
function cabStations(zf: number, zfr: number, zrr: number, zr: number) {
  const out: number[] = [];
  const add = (z: number) => {
    if (!out.some((v) => Math.abs(v - z) < 0.012)) out.push(+z.toFixed(3));
  };
  for (let z = zf; z < zfr; z += 0.028) add(z);
  for (let z = zfr; z < zrr; z += 0.05) add(z);
  for (let z = zrr; z < zr; z += 0.028) add(z);
  add(zf); add(zfr); add(zrr); add(zr);
  return out.sort((a, b) => a - b);
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth01 = (v: number) => {
  const x = clamp01(v);
  return x * x * (3 - 2 * x);
};

/** 单调三次插值（Fritsch–Carlson）：过点、不过冲，用来描述腰线/车顶线 */
function spline(pts: [number, number][]) {
  const n = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = new Array(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const h = Math.hypot(a, b);
    if (h > 3) {
      m[i] = (3 * d[i] * a) / h;
      m[i + 1] = (3 * d[i] * b) / h;
    }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i] +
      (t3 - 2 * t2 + t) * h * m[i] +
      (-2 * t3 + 3 * t2) * ys[i + 1] +
      (t3 - t2) * h * m[i + 1]
    );
  };
}

/** 腰线 / 引擎盖 / 后备箱的上轮廓：由 applySpec() 按规格重写 */
let yTopAt: (z: number) => number = spline(SEDAN.top);

/** 车身下边界：门槛 + 轮拱开口（圆弧以上的面才存在，所以这就是真轮拱） */
function yBottomAt(z: number) {
  let y = ROCKER;
  for (const a of AXLES) {
    const dz = Math.abs(z - a);
    if (dz < ARCH_R) y = Math.max(y, WHEEL_R + Math.sqrt(ARCH_R * ARCH_R - dz * dz));
  }
  // 车头车尾的下缘往里收（离去/接近角）
  if (z < ZF + 0.16) y = Math.max(y, ROCKER + (ZF + 0.16 - z) * 0.62);
  if (z > ZR - 0.16) y = Math.max(y, ROCKER + (z - (ZR - 0.16)) * 0.66);
  return y;
}

/** 平面收口：车头车尾各收 7.5% */
function taperAt(z: number) {
  const t = clamp01(Math.abs(z) / ZR);
  // 基础：车门段比轮眉略收，越靠两端收得越多
  let k = 1 - TAPER * 0.38 - TAPER * 0.6 * Math.pow(t, 3);
  // 轮眉外扩：过轮心处回到最大宽度（fender flare），车身才有"腰"
  for (const a of AXLES) {
    const d = Math.abs(z - a) / 0.66;
    if (d < 1) k = Math.max(k, 1 - TAPER * 0.14 * d * d);
  }
  return k;
}

/** 侧围横向鼓度：门槛内收、肩部最宽、腰线再内收 */
function bulgeAt(y: number) {
  const t = clamp01((y - ROCKER) / (BELT_Y - ROCKER));
  const up = Math.max(0, t - 0.5) / 0.5;
  const down = Math.max(0, 0.5 - t) / 0.5;
  // 肩部（t≈0.5）最宽；腰线内倾 tumblehome；门槛内收
  return 1 - 0.34 * BULGE * up * up - 0.2 * BULGE * down * down;
}

/** 车身外表面在 (z, y) 处的半宽 */
function xAt(z: number, y: number) {
  return HW * taperAt(z) * bulgeAt(y);
}

/** 沿 z 的站位：轮拱和车头车尾加密，保证圆弧是圆的 */
function stations() {
  const zs: number[] = [];
  const push = (z: number) => {
    if (!zs.some((v) => Math.abs(v - z) < 0.004)) zs.push(z);
  };
  for (let z = ZF; z <= ZR + 1e-6; z += 0.028) push(+z.toFixed(4));
  for (const a of AXLES) {
    for (let dz = -ARCH_R - 0.02; dz <= ARCH_R + 0.02; dz += 0.013) {
      const z = a + dz;
      if (z > ZF + 0.01 && z < ZR - 0.01) push(+z.toFixed(4));
    }
  }
  return zs.sort((a, b) => a - b);
}

/* ==================================================================== */
/*                              车身壳体                                 */
/* ==================================================================== */

/**
 * 车身剖面（单一连续曲面）：左门槛 → 左侧围 → 左肩圆角 → 引擎盖/后备箱 → 右肩 → 右侧围 → 右门槛。
 * 侧围与顶面是同一张网格，肩部是 1/4 圆角，法线连续 —— 白色车漆下才不会有"平板拼接"的接缝。
 */
function bodyProfile(z: number) {
  const yb = yBottomAt(z);
  const yt = yTopAt(z);
  const R = Math.min(0.085, (yt - yb) * 0.22); // 肩部圆角
  const xT = xAt(z, yt - R);
  const K = 12;
  const S = 4;
  const M = 15;
  const pts: THREE.Vector3[] = [];

  const sideY = (k: number) => yb + (yt - R - yb) * Math.pow(k / (K - 1), 0.8);

  // 车头/车尾下方收腰：把保险杠两角收进去，端面不再是平板
  const zt = clamp01((Math.abs(z) - 1.32) / 1.0);
  const tuck = (y: number) => 1 - 0.1 * zt * (1 - clamp01((y - 0.18) / 0.46));
  for (let k = 0; k < K; k++) {
    const y = sideY(k);
    pts.push(new THREE.Vector3(-xAt(z, y) * tuck(y), y, z));
  }
  const cx = -(xT - R);
  const cy = yt - R;
  for (let i = 1; i <= S; i++) {
    const a = Math.PI - (Math.PI / 2) * (i / S);
    pts.push(new THREE.Vector3(cx + Math.cos(a) * R, cy + Math.sin(a) * R, z));
  }
  const halfTop = xT - R;
  for (let m = 1; m < M; m++) {
    const u = (m / M) * 2 - 1;
    pts.push(new THREE.Vector3(u * halfTop, yt + CROWN * (1 - u * u), z));
  }
  for (let i = 1; i <= S; i++) {
    const a = Math.PI / 2 - (Math.PI / 2) * (i / S);
    pts.push(new THREE.Vector3(-cx + Math.cos(a) * R, cy + Math.sin(a) * R, z));
  }
  for (let k = K - 1; k >= 0; k--) {
    const y = sideY(k);
    pts.push(new THREE.Vector3(xAt(z, y) * tuck(y), y, z));
  }
  return pts;
}

/** 整车壳：沿 z 放样的一张连续曲面 */
function bodySkin() {
  const zs = stations();
  const rows = zs.map((z) => bodyProfile(z));
  const geo = gridGeometry(rows, false);
  return orientOutward(geo, new THREE.Vector3(0, 0.62, 0));
}

/** 车头 / 车尾端面：用同一张剖面做扇形封面，边缘严丝合缝，中间微鼓 6mm */
function endCap(z: number, sign: 1 | -1) {
  const pts = bodyProfile(z);
  const cy = (yBottomAt(z) + yTopAt(z)) * 0.5;
  const pos: number[] = [0, cy, z + sign * 0.006];
  for (const p of pts) pos.push(p.x, p.y, p.z);
  const idx: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) idx.push(0, i + 1, i + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return orientOutward(g, new THREE.Vector3(0, cy, z - sign * 1.5));
}
/** 轮拱唇：沿圆弧的一条 3.6cm 黑带，x 跟着侧围走 */
function archLip(sign: number, cz: number) {
  const N = 26;
  const a0 = Math.asin(Math.max(-1, (yBottomAt(cz + ARCH_R) - WHEEL_R) / ARCH_R));
  const a1 = Math.PI - a0;
  const rows: THREE.Vector3[][] = [];
  for (let i = 0; i <= N; i++) {
    const a = a0 + ((a1 - a0) * i) / N;
    const z = cz + Math.cos(a) * ARCH_R;
    const yIn = WHEEL_R + Math.sin(a) * (ARCH_R - 0.004);
    const yOut = WHEEL_R + Math.sin(a) * (ARCH_R + ARCH_LIP);
    const x = sign * (xAt(z, Math.max(yIn, 0.2)) + 0.0035);
    rows.push([new THREE.Vector3(x, yIn, z), new THREE.Vector3(x, yOut, z)]);
  }
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(0, WHEEL_R, cz));
}

/** SUV 黑色轮眉：沿轮拱凸出 3cm 的塑料包围，让轮口看起来更大、更有力量感 */
function archFlare(sign: number, cz: number) {
  const N = 30;
  const a0 = Math.asin(Math.max(-1, (yBottomAt(cz + ARCH_R) - WHEEL_R) / ARCH_R));
  const a1 = Math.PI - a0;
  const rows: THREE.Vector3[][] = [];
  for (let i = 0; i <= N; i++) {
    const a = a0 + ((a1 - a0) * i) / N;
    const z = cz + Math.cos(a) * ARCH_R;
    const yA = WHEEL_R + Math.sin(a) * (ARCH_R - 0.022);
    const yB = WHEEL_R + Math.sin(a) * (ARCH_R - 0.004);
    const yC = WHEEL_R + Math.sin(a) * (ARCH_R + 0.008);
    rows.push([
      new THREE.Vector3(sign * (xAt(z, Math.max(yA, 0.2)) + 0.002), yA, z),
      new THREE.Vector3(sign * (xAt(z, Math.max(yB, 0.2)) + 0.026), yB, z),
      new THREE.Vector3(sign * (xAt(z, Math.max(yC, 0.2)) + 0.012), yC, z),
    ]);
  }
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(0, WHEEL_R, cz));
}
/** 门缝：贴在侧围上的窄条（跟随 xAt，不会浮空/陷进去） */
function doorGap(sign: number, zg: number) {
  const span = BELT_Y - 0.03 - (ROCKER + 0.16);
  const ys = [0, 0.26, 0.52, 0.78, 1].map((t) => ROCKER + 0.16 + span * t);
  const rows: THREE.Vector3[][] = [];
  for (const y of ys) {
    const x = sign * (xAt(zg, y) + 0.0008);
    rows.push([new THREE.Vector3(x, y, zg - 0.0018), new THREE.Vector3(x, y, zg + 0.0018)]);
  }
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(0, 0.7, zg));
}

/** 侧面的水平缝（门下沿 / 引擎盖侧缝）：沿 xAt 贴面走，宽 7mm */
function sideLine(sign: number, y: number, z0: number, z1: number) {
  const rows: THREE.Vector3[][] = [];
  const n = Math.max(4, Math.round(Math.abs(z1 - z0) / 0.06));
  for (let i = 0; i <= n; i++) {
    const z = z0 + ((z1 - z0) * i) / n;
    const x = sign * (xAt(z, y) + 0.0008);
    rows.push([new THREE.Vector3(x, y - 0.0018, z), new THREE.Vector3(x, y + 0.0018, z)]);
  }
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(0, y, (z0 + z1) / 2));
}

function beltStrip(sign: number) {
  const y = BELT_Y - 0.012;
  const rows: THREE.Vector3[][] = [];
  for (let z = -0.72; z <= 1.04; z += 0.08) {
    const x = sign * (xAt(z, y) + 0.002);
    rows.push([new THREE.Vector3(x, y - 0.006, z), new THREE.Vector3(x, y + 0.008, z)]);
  }
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(0, y, 0.2));
}

/** 座舱腰线上的镀铬饰条（贴着放样面下沿） */
function beltChrome(sign: number) {
  const rows: THREE.Vector3[][] = [];
  for (let z = CAB_ZF + 0.02; z <= CAB_ZRR + 0.1; z += 0.06) {
    const hw = cabinBaseHalf(z) + 0.004;
    rows.push([
      new THREE.Vector3(sign * hw, BELT_Y - 0.008, z),
      new THREE.Vector3(sign * hw, BELT_Y + 0.006, z),
    ]);
  }
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(0, BELT_Y, 0.4));
}

/* ==================================================================== */
/*                                 座舱                                  */
/* ==================================================================== */



function cabinRoofY(z: number) {
  if (z <= CAB_ZF || z >= CAB_ZR) return BELT_Y + 0.002;
  if (z < CAB_ZFR) {
    const u = (z - CAB_ZF) / (CAB_ZFR - CAB_ZF);
    return BELT_Y + (ROOF_Y - BELT_Y) * Math.pow(u, ROOF_F);
  }
  if (z <= CAB_ZRR) {
    const u = (z - CAB_ZFR) / (CAB_ZRR - CAB_ZFR);
    return ROOF_Y + 0.006 * Math.sin(Math.PI * u) - 0.024 * smooth01(u);
  }
  const u = (z - CAB_ZRR) / (CAB_ZR - CAB_ZRR);
  return ROOF_Y - (ROOF_Y - BELT_Y) * Math.pow(u, ROOF_R);
}

function cabinBaseHalf(z: number) {
  const yb = Math.min(BELT_Y, yTopAt(z)) - 0.012;
  return Math.max(0.3, xAt(z, yb) - 0.045);
}

/** C 柱三角窗：0 = 玻璃通到窗框；越大玻璃越窄、C 柱越宽（轿车必须有这块漆面） */
function sailAt(z: number) {
  return SAIL * smooth01((z - (CAB_ZRR - 0.33)) / 0.42);
}

/** 12 点环：顶中心 → 玻璃边 → 窗框外 → 窗框内 → 玻璃中 → 腰线 → 底中心（左半；右半镜像） */
function cabinRing(z: number) {
  const yB = Math.min(BELT_Y, yTopAt(z)) - 0.012;
  const yR = cabinRoofY(z);
  const hwB = cabinBaseHalf(z);
  const k = clamp01((yR - BELT_Y) / (ROOF_Y - BELT_Y));
  const hwR = hwB * (1 - 0.2 * k);
  const sail = sailAt(z);
  const frontInset = z < CAB_ZFR ? 0.94 : 1;
  const hwG = hwR * (1 - sail) * frontInset;
  const yG = yR + 0.008 * k * sail;
  const yMid = yB + (yR - yB) * 0.44;
  const fr = hwR + 0.05 * k + 0.004;
  const fy = yR - 0.016 * k - 0.004;
  return [
    new THREE.Vector3(0, yR + 0.034 * k, z),
    new THREE.Vector3(-hwG, yG, z),
    new THREE.Vector3(-hwR, yR, z),
    new THREE.Vector3(-fr, fy, z),
    new THREE.Vector3(-hwB * 0.996, yMid, z),
    new THREE.Vector3(-hwB, yB + 0.004, z),
    new THREE.Vector3(0, yB, z),
    new THREE.Vector3(hwB, yB + 0.004, z),
    new THREE.Vector3(hwB * 0.996, yMid, z),
    new THREE.Vector3(fr, fy, z),
    new THREE.Vector3(hwR, yR, z),
    new THREE.Vector3(hwG, yG, z),
  ];
}

/** 玻璃上沿的黑色饰条：贴着座舱环的第 1/11 点走，把"黑玻璃"和车顶切开 */
function dripTrim(sign: 1 | -1) {
  const zs: number[] = [];
  for (let z = CAB_ZF + 0.03; z <= CAB_ZR - 0.01; z += 0.035) zs.push(z);
  const rows = zs.map((z) => {
    const r = cabinRing(z);
    const p = sign > 0 ? r[11] : r[1];
    const x = p.x * 1.004;
    return [
      new THREE.Vector3(x, p.y + 0.005, z),
      new THREE.Vector3(x, p.y - 0.018, z),
    ];
  });
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(sign * 3, BELT_Y + 0.05, 0));
}

/** 玻璃上沿的镀铬压条，压在黑色饰条上缘 */
function dripChrome(sign: 1 | -1) {
  const zs: number[] = [];
  for (let z = CAB_ZF + 0.03; z <= CAB_ZR - 0.01; z += 0.035) zs.push(z);
  const rows = zs.map((z) => {
    const r = cabinRing(z);
    const p = sign > 0 ? r[11] : r[1];
    const x = p.x * 1.008;
    return [
      new THREE.Vector3(x, p.y + 0.007, z),
      new THREE.Vector3(x, p.y - 0.004, z),
    ];
  });
  return orientOutward(gridGeometry(rows, false), new THREE.Vector3(sign * 3, BELT_Y + 0.05, 0));
}
function cabinLoft() {
  const rows = CAB_Z.map((z) => cabinRing(z));
  const C = 12;
  const pos: number[] = [];
  for (const row of rows) for (const p of row) pos.push(p.x, p.y, p.z);

  const gIdx: number[] = [];
  const pIdx: number[] = [];
  for (let i = 0; i < rows.length - 1; i++) {
    const zm = (CAB_Z[i] + CAB_Z[i + 1]) * 0.5;
    for (let c = 0; c < C; c++) {
      const a = i * C + c;
      const b = i * C + ((c + 1) % C);
      const d = (i + 1) * C + c;
      const e = (i + 1) * C + ((c + 1) % C);
      const t = bandIsGlass(zm, c) ? gIdx : pIdx;
      t.push(a, d, e, a, e, b);
    }
  }

  const make = (idx: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos.slice(), 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return orientOutward(g, new THREE.Vector3(0, BELT_Y + 0.16, 0.4));
  };
  return { glass: make(gIdx), paint: make(pIdx) };
}

/**
 * 环带材质（12 带）：
 *   0/11 顶带（前风挡 / 车顶 / 后风挡）   1/10 C 柱三角窗   2/9 窗框
 *   3/4/7/8 侧窗（B 柱 0.27~0.4 是漆）    5/6 底边
 */
function bandIsGlass(z: number, c: number) {
  if (c === 0 || c === 11) return z < CAB_ZFR || z > CAB_ZRR;
  if (c === 1 || c === 10) return false;
  if (c === 2 || c === 9) return false;
  if (c === 5 || c === 6) return false;
  if (z > CAB_ZRR) return false;
  if (z > BP_A && z < BP_B) return false;
  return true;
}
/* ==================================================================== */
/*                              通用几何工具                              */
/* ==================================================================== */

/** 二维点阵 → 三角网格（rows[i][j]） */
function gridGeometry(rows: THREE.Vector3[][], closeCols: boolean) {
  const pos: number[] = [];
  const idx: number[] = [];
  const cols = rows[0].length;
  for (const row of rows) for (const p of row) pos.push(p.x, p.y, p.z);
  const last = closeCols ? cols : cols - 1;
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < last; j++) {
      const a = i * cols + j;
      const b = i * cols + ((j + 1) % cols);
      const d = (i + 1) * cols + j;
      const e = (i + 1) * cols + ((j + 1) % cols);
      idx.push(a, d, e, a, e, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** 兜底：如果整体法线朝内，翻一遍索引 —— 免得手工推导绕序出错 */
function orientOutward(geo: THREE.BufferGeometry, center: THREE.Vector3) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nor = geo.attributes.normal as THREE.BufferAttribute;
  let dot = 0;
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 7) {
    v.fromBufferAttribute(pos, i).sub(center);
    n.fromBufferAttribute(nor, i);
    dot += v.dot(n);
  }
  if (dot < 0) {
    const idx = geo.index!;
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i);
      const b = idx.getX(i + 1);
      const c = idx.getX(i + 2);
      idx.setX(i, a);
      idx.setX(i + 1, c);
      idx.setX(i + 2, b);
    }
    idx.needsUpdate = true;
    geo.computeVertexNormals();
  }
  return geo;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

function colored(g: THREE.BufferGeometry, color: THREE.Color) {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = color.r;
    arr[i * 3 + 1] = color.g;
    arr[i * 3 + 2] = color.b;
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
  return g;
}

/** 合并几何体：局部数组，绝不复用模块级累加器（多实例会串 index）。 */
function merge(geos: THREE.BufferGeometry[]) {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  let off = 0;
  for (const g of geos) {
    const p = g.attributes.position.array as ArrayLike<number>;
    const n = g.attributes.normal?.array as ArrayLike<number> | undefined;
    const u = g.attributes.uv?.array as ArrayLike<number> | undefined;
    const c = g.attributes.color?.array as ArrayLike<number> | undefined;
    for (let i = 0; i < p.length; i++) pos.push(p[i]);
    if (n) for (let i = 0; i < n.length; i++) nor.push(n[i]);
    else for (let i = 0; i < g.attributes.position.count; i++) nor.push(0, 1, 0);
    if (u) for (let i = 0; i < u.length; i++) uv.push(u[i]);
    else for (let i = 0; i < g.attributes.position.count; i++) uv.push(0, 0);
    if (c) for (let i = 0; i < c.length; i++) col.push(c[i]);
    else for (let i = 0; i < g.attributes.position.count; i++) col.push(1, 1, 1);
    const index = g.index;
    if (index) for (let i = 0; i < index.count; i++) idx.push(index.getX(i) + off);
    else for (let i = 0; i < g.attributes.position.count; i++) idx.push(i + off);
    off += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.setIndex(idx);
  return out;
}

function plateTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#1b4f9c';
  ctx.fillRect(0, 0, 256, 64);
  ctx.strokeStyle = '#e8eef8';
  ctx.lineWidth = 4;
  ctx.strokeRect(3, 3, 250, 58);
  ctx.fillStyle = '#f4f7ff';
  ctx.font = 'bold 38px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('粤H·88D88', 128, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}










































