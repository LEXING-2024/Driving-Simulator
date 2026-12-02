import * as THREE from 'three';
import { Vehicle } from './Vehicle';
import { Geo } from '../world/geo';
import { clamp, damp } from '../core/math';

export type CamMode = 'chase' | 'hood' | 'cinematic';

export class CameraRig {
  camera: THREE.PerspectiveCamera;
  geo: Geo;
  vehicle: Vehicle;
  mode: CamMode = 'chase';
  orbit = 0;
  private lastDrag = 0;
  // 追尾机位按真实车身尺寸（4.62 m）重新标定：太远会让人误以为车是"玩具比例"。
  private dist = 6.2;
  private height = 2.35;
  private smoothPos = new THREE.Vector3();
  private smoothLook = new THREE.Vector3();
  private cineAngle = 0;
  private cineTimer = 0;
  private initialized = false;

  constructor(camera: THREE.PerspectiveCamera, geo: Geo, vehicle: Vehicle) {
    this.camera = camera;
    this.geo = geo;
    this.vehicle = vehicle;
  }

  cycle() {
    this.mode = this.mode === 'chase' ? 'hood' : this.mode === 'hood' ? 'cinematic' : 'chase';
    this.initialized = false;
    return this.mode;
  }

  update(dt: number, mouseDX: number, mouseDY: number, wheel: number, dragging: boolean) {
    const v = this.vehicle;
    const fx = Math.sin(v.heading);
    const fz = -Math.cos(v.heading);
    const speed = v.speedKmh;

    if (mouseDX || mouseDY) {
      this.orbit -= mouseDX * 0.005;
      this.lastDrag = 0;
    }
    if (wheel) this.dist = clamp(this.dist + wheel * 0.6, 4.4, 13);
    if (dragging) this.lastDrag = 0;
    this.lastDrag += dt;
    if (this.mode === 'chase' && !dragging && this.lastDrag > 2.2 && speed > 8) {
      this.orbit = damp(this.orbit, 0, 2.5, dt);
    }

    if (this.mode === 'hood') {
      const px = v.x + fx * 0.15;
      const pz = v.z + fz * 0.15;
      const py = v.y + 1.18;
      this.camera.position.set(px, py, pz);
      const look = new THREE.Vector3(px + fx * 30, py + 0.15, pz + fz * 30);
      this.camera.lookAt(look);
      this.camera.fov = damp(this.camera.fov, 70 + Math.min(8, speed * 0.08), 5, dt);
      this.camera.updateProjectionMatrix();
      this.smoothPos.copy(this.camera.position);
      this.smoothLook.copy(look);
      return;
    }

    if (this.mode === 'cinematic') {
      this.cineTimer += dt;
      if (this.cineTimer > 7) {
        this.cineTimer = 0;
        this.cineAngle += Math.PI * 0.65;
      }
      const a = v.heading + this.cineAngle + this.cineTimer * 0.06;
      const r = 11;
      const px = v.x + Math.sin(a) * r;
      const pz = v.z - Math.cos(a) * r;
      const py = v.y + 3.6;
      this.camera.position.lerp(new THREE.Vector3(px, py, pz), 1 - Math.exp(-2.5 * dt));
      const look = new THREE.Vector3(v.x, v.y + 1.1, v.z);
      this.smoothLook.lerp(look, 1 - Math.exp(-5 * dt));
      this.camera.lookAt(this.smoothLook);
      this.camera.fov = damp(this.camera.fov, 46, 3, dt);
      this.camera.updateProjectionMatrix();
      return;
    }

    const back = this.dist;
    const angle = v.heading + Math.PI + this.orbit;
    const px = v.x + Math.sin(angle) * back;
    const pz = v.z - Math.cos(angle) * back;
    // 隧道里不能按地表抬高相机：地表在洞顶以上，会把镜头顶到衬砌上/穿出洞顶。
    const inTunnel = !!v.token?.u;
    const ground = this.geo.heightAt(px, pz);
    const py = inTunnel ? v.y + 3.0 : Math.max(v.y + this.height, ground + 1.1);
    const desired = new THREE.Vector3(px, py, pz);
    const look = new THREE.Vector3(v.x + fx * 6.2, v.y + 1.1, v.z + fz * 6.2);
    if (!this.initialized) {
      this.smoothPos.copy(desired);
      this.smoothLook.copy(look);
      this.initialized = true;
    }
    const k = 1 - Math.exp(-6.5 * dt);
    this.smoothPos.lerp(desired, k);
    this.smoothLook.lerp(look, 1 - Math.exp(-9 * dt));
    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLook);
    this.camera.fov = damp(this.camera.fov, 56 + Math.min(10, speed * 0.12), 4, dt);
    this.camera.updateProjectionMatrix();
  }
}
