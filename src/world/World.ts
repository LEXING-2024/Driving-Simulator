import * as THREE from 'three';
import { Geo } from './geo';
import { Terrain } from './terrain/Terrain';
import { RoadNetwork } from './road/RoadNetwork';
import { Buildings } from './scene/Buildings';
import { Nature } from './scene/Nature';
import { Rail } from './infra/Rail';
import { Props } from './scene/Props';
import { Landmarks } from './Landmarks';
import { Bridges } from './infra/Bridges';
import { Sky, TimeMode } from './scene/Sky';
import { ChunkStream } from './scene/Stream';
import { loadNatureBake, loadPropsBake } from './scene/StaticSceneBake';

export class World {
  scene: THREE.Scene;
  geo: Geo;
  private timeMode?: TimeMode;
  terrain!: Terrain;
  roads!: RoadNetwork;
  buildings!: Buildings;
  nature!: Nature;
  rail!: Rail;
  props!: Props;
  landmarks!: Landmarks;
  bridges!: Bridges;
  sky!: Sky;
  roadStream!: ChunkStream;
  buildingStream!: ChunkStream;

  constructor(scene: THREE.Scene, geo: Geo) {
    this.scene = scene;
    this.geo = geo;
    this.sky = new Sky(scene);
  }

  async build(onStep?: (p: number, label: string) => void) {
    const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    const t0 = performance.now();
    const mark = (label: string) => console.info(`[boot] ${label} ${Math.round(performance.now() - t0)}ms`);
    // 静态 bake 与路网构建并行读取，不占关键路径。
    // ?dumpProps=1 时强制现算并保留点位，供工具重新生成 bake。
    const dumpProps = typeof location !== 'undefined' && /(?:\?|&)dumpProps=1(?:&|$)/.test(location.search);
    const propsBakePromise = dumpProps ? Promise.resolve(null) : loadPropsBake();
    const natureBakePromise = dumpProps ? Promise.resolve(null) : loadNatureBake();
    onStep?.(0.46, '生成真实地形');
    await frame();
    this.terrain = new Terrain(this.geo);
    this.scene.add(this.terrain.group);
    mark('terrain');
    onStep?.(0.54, '铺设 13107 公里道路');
    await frame();
    this.roads = await RoadNetwork.create(this.geo);
    this.geo.carveRoads(this.roads.tokens);
    this.terrain.setRoads(this.roads);
    // 车辆/交通的离路贴地必须读“看到的地形”，不能读原始 DEM（两者在城区差 0.2–3m）。
    this.roads.groundSampler = (x, z) => this.terrain.heightAt(x, z);
    this.scene.add(this.roads.group);
    this.bridges = new Bridges(this.geo, this.roads);
    this.scene.add(this.bridges.group);
    this.roadStream = new ChunkStream(this.roads.group, {
      size: 1200,
      loadRadius: 2300,
      keepRadius: 3000,
      budgetMs: 7,
      build: (rect) => this.roads.buildChunk(rect),
    });
    mark('roads');
    onStep?.(0.68, '挤出城市建筑');
    await frame();
    this.buildings = new Buildings(this.geo);
    this.scene.add(this.buildings.group);
    if (this.buildings.enabled) {
      this.buildingStream = new ChunkStream(this.buildings.group, {
        size: 1200,
        loadRadius: 2300,
        keepRadius: 3000,
        budgetMs: 5,
        build: (rect) => this.buildings.buildChunk(rect),
      });
    }
    mark('buildings');
    onStep?.(0.78, '种植树木与水面');
    await frame();
    this.nature = new Nature(this.geo, this.roads, this.buildings, await natureBakePromise);
    this.scene.add(this.nature.group);
    mark('nature');
    onStep?.(0.86, '架设铁路与高架');
    await frame();
    this.rail = new Rail(this.geo);
    this.scene.add(this.rail.group);
    mark('rail');
    onStep?.(0.92, '安装路灯与护栏');
    await frame();
    this.props = new Props(this.geo, this.roads, await propsBakePromise);
    this.scene.add(this.props.group);
    mark('props');
    onStep?.(0.95, '安放端州古城地标');
    await frame();
    this.landmarks = new Landmarks(this.geo);
    this.scene.add(this.landmarks.group);
    mark('landmarks');
    onStep?.(0.96, '校准光照');
    await frame();
  }

  update(elapsed: number, px: number, pz: number, camera: THREE.Camera) {
    this.roadStream?.update(px, pz);
    this.buildingStream?.update(px, pz);
    this.terrain.update(px, pz);
    this.nature.update(elapsed);
    this.roads.update(elapsed);
    this.sky.update(elapsed, camera, new THREE.Vector3(px, this.geo.heightAt(px, pz), pz));
  }

  /** 出生点预热：立刻建好附近分块，避免首帧没有道路。 */
  preload(x: number, z: number) {
    if (!this.roadStream) return;
    this.roadStream.update(x, z, true);
    this.roadStream.finishPending();
    this.buildingStream?.update(x, z, true);
    this.buildingStream?.finishPending();
  }

  setTime(mode: TimeMode) {
    if (mode === this.timeMode) return;
    this.timeMode = mode;
    this.sky.apply(mode);
    this.props.setTimeOfDay(mode);
    this.buildings.setNight(mode === 'day' ? 0 : mode === 'dusk' ? 0.55 : 1);
    const fog = this.scene.fog as THREE.Fog;
    const roadMat = this.roads.roadMaterialRef;
    roadMat.uniforms.uSun.value.copy(this.sky.sunDir);
    roadMat.uniforms.uFogColor.value.copy(fog.color);
    roadMat.uniforms.uFogNear.value = fog.near;
    roadMat.uniforms.uFogFar.value = fog.far;
    const water = this.nature.waterMesh?.material as THREE.ShaderMaterial | undefined;
    if (water) {
      const day = mode === 'day';
      water.uniforms.uSun.value.copy(this.sky.sunDir);
      water.uniforms.uFogColor.value.copy(fog.color);
      water.uniforms.uFogNear.value = fog.near;
      water.uniforms.uFogFar.value = fog.far;
      // 白天水面要偏蓝、有反射，否则整片江会像一块灰水泥地，看不出是水。
      water.uniforms.uSky.value.copy(fog.color).multiplyScalar(day ? 1.0 : 0.7);
      if (day) water.uniforms.uSky.value.lerp(new THREE.Color(0x2c6c96), 0.55);
      water.uniforms.uDeep.value.setRGB(day ? 0.05 : 0.045, day ? 0.17 : 0.12, day ? 0.22 : 0.13);
      (water.uniforms.uSunColor.value as THREE.Color).setRGB(1.0, day ? 0.94 : 0.75, day ? 0.86 : 0.5);
    }
  }
}
