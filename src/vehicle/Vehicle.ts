import * as THREE from 'three';
import { CarModel } from './CarModel';
import { RoadNetwork, SurfaceHit } from '../world/road/RoadNetwork';
import { Buildings } from '../world/scene/Buildings';
import { Geo } from '../world/geo';
import type { Tokens } from '../world/types';
import { clamp, damp, lerp, moveTowards, rad, wrapAngle } from '../core/math';

const G = 9.81;

export class Vehicle {
  roads: RoadNetwork;
  buildings: Buildings;
  geo: Geo;
  model: CarModel;
  group: THREE.Group;

  x = -2843;
  z = -148;
  y = 0;
  heading = Math.PI / 2;
  u = 0;
  v = 0;
  r = 0;
  steer = 0;
  steerInput = 0;
  throttle = 0;
  brake = 0;
  handbrake = false;
  gear = 1;
  mode: 'D' | 'R' = 'D';
  rpm = 800;
  shiftTimer = 0;
  private shiftCooldown = 0;
  private stopTimer = 0;
  private reverseTimer = 0;
  wet = 0;
  headlights = true;
  turnSignal: 'none' | 'left' | 'right' = 'none';
  private signalTimer = 0;
  /** 地形姿态（整车，含车轮） */
  private pitch = 0;
  private roll = 0;
  /** 动态车身姿态（只作用于车身，车轮仍贴地） */
  private bodyPitch = 0;
  private bodyRoll = 0;
  private bodyHeave = 0;
  private wheelComp = [0, 0, 0, 0];
  private prevU = 0;
  private ax = 0;
  private ay = 0;
  private impactTimer = 0;
  onImpact?: (severity: number) => void;
  onWater?: () => void;

  private readonly mass = 1580;
  private readonly a = 1.32;
  private readonly b = 1.46;
  private readonly L = 2.78;
  private readonly track = 1.62;
  private readonly hCG = 0.52;
  /** 绕竖直轴转动惯量：m·k²，k≈1.245 m（比按轴距算的 1363 更接近真实轿车） */
  private readonly Iz = 2450;
  private readonly wheelR = 0.34;
  private readonly gearRatios = [3.62, 2.08, 1.42, 1.02, 0.8, 0.65];
  private readonly finalDrive = 3.85;
  private readonly maxSteer = rad(34);
  private currentSurface: SurfaceHit | null = null;

  constructor(roads: RoadNetwork, buildings: Buildings, geo: Geo) {
    this.roads = roads;
    this.buildings = buildings;
    this.geo = geo;
    this.model = new CarModel(0xd2461c);
    this.group = new THREE.Group();
    this.group.rotation.order = 'YXZ';
    this.group.add(this.model.group);
    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    this.reset(this.x, this.z, this.heading);
  }

  reset(x = this.x, z = this.z, heading = this.heading, yHint?: number) {
    this.x = x;
    this.z = z;
    this.heading = heading;
    this.u = 0;
    this.v = 0;
    this.r = 0;
    this.steer = 0;
    this.steerInput = 0;
    this.gear = 1;
    this.mode = 'D';
    this.rpm = 800;
    this.pitch = 0;
    this.roll = 0;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeave = 0;
    this.wheelComp = [0, 0, 0, 0];
    const hit = this.roads.sample(x, z, yHint);
    this.y = hit.y;
    this.currentSurface = hit;
    this.syncTransform();
  }

  setSpawnOnRoad(token: Tokens, t: number) {
    let acc = 0;
    const target = token.d * t;
    for (let i = 1; i < token.p.length; i++) {
      const l = Math.hypot(token.p[i][0] - token.p[i - 1][0], token.p[i][1] - token.p[i - 1][1]);
      if (acc + l >= target) {
        const k = (target - acc) / l;
        const x = token.p[i - 1][0] + (token.p[i][0] - token.p[i - 1][0]) * k;
        const z = token.p[i - 1][1] + (token.p[i][1] - token.p[i - 1][1]) * k;
        const heading = Math.atan2(token.p[i][0] - token.p[i - 1][0], -(token.p[i][1] - token.p[i - 1][1]));
        const yHint = token.elev[i - 1] + (token.elev[i] - token.elev[i - 1]) * k;
        // 靠右行驶，但必须落在某条真实路面的宽度内；OSM 常有并行的重复/分幅路段，直接偏移会落到路外。
        const laneOff = Math.max(1.0, token.w * 0.16);
        for (const off of [laneOff, 0, -laneOff, laneOff * 0.5]) {
          const sx = x + Math.cos(heading) * off;
          const sz = z + Math.sin(heading) * off;
          const hit = this.roads.sample(sx, sz, yHint);
          if (hit.onRoad && hit.dist <= hit.width / 2 - 1.15) {
            this.reset(sx, sz, heading, hit.y);
            return;
          }
        }
        this.reset(x, z, heading, yHint);
        return;
      }
      acc += l;
    }
  }

  get speedKmh() {
    return Math.abs(this.u) * 3.6;
  }

  get gearLabel() {
    if (this.mode === 'R') return 'R';
    return `D${this.gear}`;
  }

  get token() {
    return this.currentSurface?.token || null;
  }

  update(dt: number) {
    dt = Math.min(dt, 0.05);
    const speed = Math.hypot(this.u, this.v);
    const absU = Math.abs(this.u);
    this.steerInput = clamp(this.steerInput, -1, 1);

    // ---- 转向 ----
    // 键盘只有 0/1，先做输入整形；再用"侧向加速度预算"反推前轮转角上限。
    // 高速时满舵最多约 0.5g，避免键盘一按就突破轮胎极限。
    const shaped = Math.sign(this.steerInput) * Math.pow(Math.abs(this.steerInput), 1.25);
    const latBudget = 7.8;
    const gripAngle = Math.atan((this.L * latBudget) / Math.max(9, speed * speed));
    const highSpeedTrim = 1 / (1 + Math.max(0, speed - 6) * 0.022);
    const maxAngle = Math.min(this.maxSteer, gripAngle * highSpeedTrim);
    const target = shaped * maxAngle;
    const steerRate = 2.8 / (1 + speed * 0.08);
    this.steer = moveTowards(this.steer, target, steerRate * dt);

    // 挡位
    this.updateGearbox(dt);

    // ---- 四轮分别采样：车轮贴地 + 地形俯仰/侧倾 ----
    const fx = Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const rx = Math.cos(this.heading);
    const rz = Math.sin(this.heading);
    const halfTrack = this.track / 2;
    const fl = this.roads.sample(this.x + fx * this.a - rx * halfTrack, this.z + fz * this.a - rz * halfTrack, this.y);
    const fr = this.roads.sample(this.x + fx * this.a + rx * halfTrack, this.z + fz * this.a + rz * halfTrack, this.y);
    const rl = this.roads.sample(this.x - fx * this.b - rx * halfTrack, this.z - fz * this.b - rz * halfTrack, this.y);
    const rr = this.roads.sample(this.x - fx * this.b + rx * halfTrack, this.z - fz * this.b + rz * halfTrack, this.y);

    const frontY = (fl.y + fr.y) / 2;
    const rearY = (rl.y + rr.y) / 2;
    const leftY = (fl.y + rl.y) / 2;
    const rightY = (fr.y + rr.y) / 2;
    this.pitch = Math.atan2(frontY - rearY, this.L);
    this.roll = Math.atan2(rightY - leftY, this.track);

    const hits = [fl, fr, rl, rr];
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const isRight = i === 1 || i === 3;
      const planeY =
        this.y +
        (isFront ? this.a : -this.b) * Math.sin(this.pitch) +
        (isRight ? halfTrack : -halfTrack) * Math.sin(this.roll);
      const comp = clamp(hits[i].y - planeY, -0.08, 0.08);
      this.wheelComp[i] = damp(this.wheelComp[i], comp, 14, dt);
    }

    const surface = this.currentSurface ?? this.roads.sample(this.x, this.z, this.y);
    let mu = surface.friction * (this.wet ? 0.82 : 1) * 1.05;
    if (this.handbrake) mu *= 0.9;
    mu = clamp(mu, 0.35, 1.25);

    // 发动机
    const gearRatio = this.mode === 'R' ? 3.1 : this.gearRatios[this.gear - 1];
    const wheelRpm = (absU / this.wheelR) * (60 / (Math.PI * 2)) * gearRatio * this.finalDrive;
    this.rpm = damp(this.rpm, Math.max(850, wheelRpm), 8, dt);
    const rpmN = clamp(this.rpm / 6600, 0, 1);
    const torque = 265 * clamp(0.42 + 1.35 * rpmN - 0.95 * rpmN * rpmN, 0.3, 1);
    const throttle = this.mode === 'R' ? this.brake : this.throttle;
    const brakePedal = this.mode === 'R' ? this.throttle : this.brake;
    let drive = 0;
    if (this.mode === 'D' && this.shiftTimer <= 0) {
      drive = (throttle * torque * gearRatio * this.finalDrive * 0.9) / this.wheelR;
      if (this.u < -0.4) drive = 0;
    } else if (this.mode === 'R' && this.shiftTimer <= 0) {
      drive = -(throttle * torque * 3.1 * this.finalDrive * 0.85) / this.wheelR;
      if (this.u > 0.4) drive = 0;
    }
    // 倒车挡仅在低速可用
    if (this.mode === 'R') drive *= clamp(1 - Math.abs(this.u) / 12, 0, 1);

    const maxBrake = mu * this.mass * G * 0.98;
    let brakeForce = brakePedal * maxBrake;
    if (this.handbrake) brakeForce = Math.max(brakeForce, maxBrake * 0.7);
    if (absU < 0.25 && brakePedal > 0.1) brakeForce = 0;

    const drag = 0.44 * this.u * Math.abs(this.u);
    const rolling = absU > 0.2 ? 235 * Math.sign(this.u) : 0;

    // 载荷转移（用上一帧的 ax）
    const Fzf = (this.mass * G * this.b) / this.L - (this.mass * this.ax * this.hCG) / this.L;
    const Fzr = (this.mass * G * this.a) / this.L + (this.mass * this.ax * this.hCG) / this.L;

    // 轮胎侧偏：tanh 渐进饱和，避免硬 clamp 在极限处的突变
    const speedSafe = Math.max(1.4, absU);
    const alphaF = Math.atan2(this.v + this.a * this.r, speedSafe) - this.steer * Math.sign(this.u || 1);
    const alphaR = Math.atan2(this.v - this.b * this.r, speedSafe);
    const Cf = 78000;
    const Cr = 86000;
    const FmaxF = mu * Math.max(360, Fzf);
    const muR = this.handbrake ? mu * 0.55 : mu;
    const FmaxR = muR * Math.max(360, Fzr);
    let Fyf = -FmaxF * Math.tanh((Cf * alphaF) / FmaxF);
    let Fyr = -FmaxR * Math.tanh((Cr * alphaR) / FmaxR);

    // 摩擦圆：驱动/制动挤占侧向抓地
    const frontDrive = drive * 0.6;
    const frontCap = Math.sqrt(Math.max(0, FmaxF ** 2 - frontDrive ** 2));
    Fyf = clamp(Fyf, -frontCap, frontCap);
    const rearBrake = brakeForce * 0.4;
    const rearCap = Math.sqrt(Math.max(0, FmaxR ** 2 - rearBrake ** 2));
    Fyr = clamp(Fyr, -rearCap, rearCap);

    const cosD = Math.cos(this.steer);
    const sinD = Math.sin(this.steer);
    const Fx = drive * cosD - Fyf * sinD - brakeForce * Math.sign(this.u) - drag - rolling;
    const uDot = Fx / this.mass + this.v * this.r - G * Math.sin(this.pitch);
    const vDot = (Fyf * cosD + Fyr) / this.mass - this.u * this.r - G * Math.sin(this.roll);
    const rDot = (this.a * Fyf * cosD - this.b * Fyr) / this.Iz - this.r * 0.12;

    this.u += uDot * dt;
    this.v += vDot * dt;
    this.r += rDot * dt;

    // 低速用运动学约束兜底（泊车时不要靠轮胎力硬算）
    const lowBlend = clamp((1.6 - absU) / 1.2, 0, 1);
    if (lowBlend > 0) {
      const kinR = (this.u * Math.tan(this.steer)) / this.L;
      this.r = lerp(this.r, kinR, lowBlend * (1 - Math.exp(-12 * dt)));
      this.v *= 1 - 0.10 * lowBlend * dt * 60;
    }
    this.v = clamp(this.v, -9, 9);
    this.r = clamp(this.r, -1.9, 1.9);
    if (absU < 0.06 && throttle < 0.05) this.u *= 0.5;
    if (absU < 0.18 && throttle < 0.05 && brakePedal < 0.05) this.u = 0;
    if (Math.abs(this.u) > 58) this.u = Math.sign(this.u) * 58;

    this.x += (this.u * Math.sin(this.heading) + this.v * Math.cos(this.heading)) * dt;
    this.z += (-this.u * Math.cos(this.heading) + this.v * Math.sin(this.heading)) * dt;
    this.heading = wrapAngle(this.heading + this.r * dt);

    this.ax = (this.u - this.prevU) / Math.max(dt, 1e-4);
    this.ay = this.u * this.r;
    this.prevU = this.u;
    this.impactTimer = Math.max(0, this.impactTimer - dt);

    // 碰撞
    this.resolveCollisions();

    // 地面高度 / 动态车身姿态（侧倾方向：右转 ay>0 → 右侧抬起）
    const center = this.roads.sample(this.x, this.z, this.y);
    this.currentSurface = center;
    this.y = damp(this.y, center.y, 22, dt);
    this.bodyHeave = damp(this.bodyHeave, clamp(-Math.abs(this.ax) * 0.00018, -0.012, 0.012), 8, dt);
    this.bodyPitch = damp(this.bodyPitch, clamp(this.ax * 0.0045, -0.045, 0.045), 6, dt);
    this.bodyRoll = damp(this.bodyRoll, clamp(this.ay * 0.0075, -0.05, 0.05), 6, dt);

    if (center.water && !center.bridge && !center.tunnel && this.u > 0.5) {
      this.onWater?.();
    }
    const bounds = this.geo.bounds;
    if (
      this.x < bounds.minX - 300 ||
      this.x > bounds.maxX + 300 ||
      this.z < bounds.minZ - 300 ||
      this.z > bounds.maxZ + 300
    ) {
      this.onWater?.();
    }

    // 转向灯：12 秒后自动熄灭，和真实车辆的继电器回位一致。
    if (this.turnSignal !== 'none') {
      this.signalTimer += dt;
      if (this.signalTimer > 12) this.turnSignal = 'none';
    }

    this.model.update(
      dt,
      this.u,
      this.steer,
      this.mode === 'D' ? this.brake > 0.15 || this.handbrake : this.throttle > 0.15,
      this.mode === 'R' && Math.abs(this.u) > 0.2,
      this.wheelComp
    );
    this.syncTransform();
  }

  private updateGearbox(dt: number) {
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    const speed = Math.abs(this.u);
    // 这里必须用"持续踩住"的状态累计时间，不能用按下瞬间的边沿。
    const wantReverse = this.brake > 0.25 && this.throttle < 0.05 && speed < 0.6;
    const wantDrive = this.throttle > 0.15 && this.brake < 0.05 && speed < 0.6;
    if (this.mode !== 'R' && wantReverse) {
      this.stopTimer += dt;
      this.reverseTimer = 0;
      if (this.stopTimer > 0.18 && this.shiftCooldown <= 0) {
        this.mode = 'R';
        this.gear = 1;
        this.stopTimer = 0;
        this.shiftCooldown = 0.8;
      }
    } else if (this.mode === 'R' && wantDrive) {
      this.reverseTimer += dt;
      this.stopTimer = 0;
      if (this.reverseTimer > 0.18 && this.shiftCooldown <= 0) {
        this.mode = 'D';
        this.gear = 1;
        this.reverseTimer = 0;
        this.shiftCooldown = 0.8;
      }
    } else {
      this.stopTimer = 0;
      this.reverseTimer = 0;
    }
    if (this.mode !== 'D') return;
    if (this.shiftTimer > 0) return;
    const rpm = this.rpm;
    if (rpm > 5950 && this.gear < 6 && this.throttle > 0.15) {
      this.gear++;
      this.shiftTimer = 0.28;
    } else if (rpm < 1750 && this.gear > 1) {
      this.gear--;
      this.shiftTimer = 0.22;
    }
    if (this.gear < 1) this.gear = 1;
    if (this.gear > 6) this.gear = 6;
  }

  private resolveCollisions() {
    const points = [
      [this.x, this.z, 1.0],
      [this.x + Math.sin(this.heading) * 1.5, this.z - Math.cos(this.heading) * 1.5, 0.75],
      [this.x - Math.sin(this.heading) * 1.5, this.z + Math.cos(this.heading) * 1.5, 0.75],
    ];
    for (const [px, pz, r] of points) {
      const hit = this.buildings.collide(px, pz, r);
      if (hit) {
        this.x += hit.x * 1.05;
        this.z += hit.z * 1.05;
        const speed = Math.abs(this.u);
        this.u *= 0.28;
        this.v *= 0.5;
        if (speed > 5 && this.impactTimer <= 0) {
          this.impactTimer = 0.6;
          this.onImpact?.(clamp(speed / 30, 0.2, 1));
        }
        break;
      }
    }
  }

  private syncTransform() {
    this.group.position.set(this.x, this.y, this.z);
    this.group.rotation.y = -this.heading;
    this.group.rotation.x = this.pitch;
    this.group.rotation.z = this.roll;
    this.model.body.position.y = 0.5 + this.bodyHeave;
    this.model.body.rotation.x = this.bodyPitch;
    this.model.body.rotation.z = this.bodyRoll;
  }

  setControls(throttle: number, brake: number, steer: number, handbrake: boolean) {
    this.throttle = clamp(throttle, 0, 1);
    this.brake = clamp(brake, 0, 1);
    this.steerInput = clamp(steer, -1, 1);
    this.handbrake = handbrake;
  }

  setWet(v: number) {
    this.wet = v;
  }

  /** 左/右转向灯切换；重复按同一侧关闭，并重置 12 秒自动回位计时。 */
  toggleTurnSignal(dir: 'left' | 'right') {
    this.turnSignal = this.turnSignal === dir ? 'none' : dir;
    this.signalTimer = 0;
  }
}
