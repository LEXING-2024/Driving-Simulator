import { RoadNetwork } from '../world/road/RoadNetwork';
import { Vehicle } from '../vehicle/Vehicle';
import { wrapAngle } from '../core/math';

export interface Violation {
  code: string;
  title: string;
  detail: string;
  points: number;
  fine: number;
}

const DEFS: Record<string, Violation> = {
  SPEEDING: { code: 'SPEEDING', title: '超速行驶', detail: '超过限速标志标明的速度 · 记3分 · 罚款200元', points: 3, fine: 200 },
  SPEEDING_HIGH: { code: 'SPEEDING_HIGH', title: '严重超速', detail: '超速50%以上 · 记6分 · 罚款1000元', points: 6, fine: 1000 },
  WRONG_WAY: { code: 'WRONG_WAY', title: '逆向行驶', detail: '在单行道上逆向行驶 · 记3分 · 罚款200元', points: 3, fine: 200 },
  FOOTWAY: { code: 'FOOTWAY', title: '占用人行道', detail: '机动车驶入人行道 · 记2分 · 罚款200元', points: 2, fine: 200 },
  COLLISION: { code: 'COLLISION', title: '碰撞事故', detail: '与建筑物发生碰撞 · 负全部责任', points: 1, fine: 500 },
};

export class Rules {
  roads: RoadNetwork;
  vehicle: Vehicle;
  points = 0;
  fine = 0;
  heat = 0;
  violations = 0;
  roadName = '端州四路';
  limit = 50;
  district = '端州区';
  onViolation?: (v: Violation) => void;
  private speedTimer = 0;
  private wrongTimer = 0;
  private cooldown = new Map<string, number>();

  constructor(roads: RoadNetwork, vehicle: Vehicle) {
    this.roads = roads;
    this.vehicle = vehicle;
    vehicle.onImpact = (sev) => {
      if (sev > 0.25) this.trigger('COLLISION');
    };
  }

  trigger(code: string) {
    const v = DEFS[code];
    if (!v) return;
    this.points += v.points;
    this.fine += v.fine;
    this.violations++;
    this.heat = Math.min(5, this.heat + 0.7);
    this.onViolation?.(v);
  }

  update(dt: number) {
    const v = this.vehicle;
    this.heat = Math.max(0, this.heat - dt * 0.012);
    const hit = this.roads.sample(v.x, v.z, v.y);
    const token = hit.token;
    this.limit = token ? this.roads.speedLimit(token) : 40;
    if (token && token.n) this.roadName = token.n;
    this.district = this.roads.districtAt(v.x, v.z);

    // 超速
    const kmh = v.speedKmh;
    if (hit.onRoad && token && kmh > this.limit * 1.1 + 4) {
      this.speedTimer += dt;
      if (this.speedTimer > 1.4) {
        this.speedTimer = 0;
        const high = kmh > this.limit * 1.5;
        const code = high ? 'SPEEDING_HIGH' : 'SPEEDING';
        if (!this.cooled(code, 6)) this.trigger(code);
      }
    } else {
      this.speedTimer = Math.max(0, this.speedTimer - dt * 0.5);
    }

    // 逆行
    if (token && token.o === 1 && kmh > 8 && token.d > 20) {
      const roadHeading = this.roads.headingAt(token, 1);
      const diff = Math.abs(wrapAngle(v.heading - roadHeading));
      if (diff > 2.5) {
        this.wrongTimer += dt;
        if (this.wrongTimer > 1.2) {
          this.wrongTimer = 0;
          if (!this.cooled('WRONG_WAY', 8)) this.trigger('WRONG_WAY');
        }
      } else this.wrongTimer = 0;
    } else {
      // 离开单行道/停车后必须清零，否则残留计时会让下一次逆行提前触发
      this.wrongTimer = 0;
    }

    // 人行道
    if (token && /footway|pedestrian|path|steps|cycleway/.test(token.c) && kmh > 12) {
      if (!this.cooled('FOOTWAY', 10)) this.trigger('FOOTWAY');
    }
  }

  private cooled(code: string, sec: number) {
    const t = this.cooldown.get(code) || 0;
    if (performance.now() - t < sec * 1000) return true;
    this.cooldown.set(code, performance.now());
    return false;
  }

  get wanted() {
    return Math.min(5, Math.round(this.heat));
  }

  reset() {
    this.points = 0;
    this.fine = 0;
    this.heat = 0;
    this.violations = 0;
    this.speedTimer = 0;
    this.wrongTimer = 0;
    this.cooldown.clear();
  }
}
