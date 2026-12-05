import * as THREE from 'three';
import { Geo } from './geo';
import { Terrain } from './terrain/Terrain';
import { RoadNetwork } from './road/RoadNetwork';
import { RoadData3 } from './road3/data3';
import { loadRoadTopology } from './road/roadTopology';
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
  /** v3 数据层（默认）或 v1 RoadNetwork（`?road=v1` 回退）。 */
  roads!: any;
  buildings!: Buildings;
  nature!: Nature;
  rail!: Rail;
  props!: Props;
  landmarks!: Landmarks;
  bridges?: Bridges;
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
    // v3 数据层的宽度/合并与 v1 不同，props/nature 的旧 bake 会错位，先一律现算。
    const params = new URLSearchParams(location.search);
    const useV1 = params.get('road') === 'v1' || params.get('road3') === '0';
    const dumpProps = /(?:\?|&)dumpProps=1(?:&|$)/.test(location.search);
    const propsBakePromise = dumpProps || !useV1 ? Promise.resolve(null) : loadPropsBake();
    const natureBakePromise = dumpProps || !useV1 ? Promise.resolve(null) : loadNatureBake();
    onStep?.(0.46, '生成真实地形');
    await frame();
    this.terrain = new Terrain(this.geo);
    this.scene.add(this.terrain.group);
    // 瓦片读取与路网构建并行；setRoads 前必须就绪，首帧才能直接用离线高度。
    const terrainTilesPromise = this.terrain.loadTileSet();
    mark('terrain');
    onStep?.(0.54, '铺设 13107 公里道路');
    await frame();
    // 拓扑实体先于路网加载：buildRoundabouts 要用它覆盖几何猜出来的 mouths。
    await loadRoadTopology();
    // v1 仍然负责“已验收的纵断面拟合”，给 v3 数据层提供同一 way 的路面标高；
    // v3 接管宽度修正、短段合并、采样/物理与绘制（默认路径）。
    const donor = await RoadNetwork.create(this.geo);
    mark('donor');
    let net: any = donor;
    if (!useV1) {
      const { Road3Layer } = await import('./road3/road3Layer');
      const t3 = performance.now();
      try {
        const data = await RoadData3.build(this.geo, donor);
        data.road3 = await Road3Layer.create(
          this.geo,
          data,
          (x, z) => this.terrain.heightAt(x, z),
          data.topo
        );
        net = data;
        console.info(
          `[road3] v3 数据层 + 绘制层就绪 ${Math.round(performance.now() - t3)}ms（${data.tokens.length} token）`
        );
      } catch (e) {
        console.warn('[road3] v3 数据层未启用，回退 v1：', e);
      }
    } else if (params.get('road3') === '1') {
      const { Road3Layer } = await import('./road3/road3Layer');
      try {
        donor.road3 = await Road3Layer.create(this.geo, donor, (x, z) => this.terrain.heightAt(x, z));
      } catch (e) {
        console.warn('[road3] 外观层未启用：', e);
      }
    }
    this.roads = net;
    this.geo.carveRoads(this.roads.tokens);
    mark('carve');
    await terrainTilesPromise;
    mark('tiles');
    // 数据层切换后 v1 的 RoadNetwork 类型不再严格匹配，运行时接口一致。
    this.terrain.setRoads(this.roads as RoadNetwork);
    mark('setRoads');
    // 车辆/交通的离路贴地必须读“看到的地形”，不能读原始 DEM（两者在城区差 0.2–3m）。
    this.roads.groundSampler = (x: number, z: number) => this.terrain.heightAt(x, z);
    this.scene.add(this.roads.group);
    // v3 自绘桥梁/桥墩；v1 的 Bridges 只在回退路径挂载，否则会画出第二套桥。
    if (!this.roads.road3) {
      this.bridges = new Bridges(this.geo, this.roads);
      this.scene.add(this.bridges.group);
    }
    this.roadStream = new ChunkStream(this.roads.group, {
      // v3 是"每个 chunk 现算一次多边形"，块越大越容易在密老城爆内存/超时，
      // 所以先用 600m 小块；bake 之后可以改回 1200。
      size: 1200,
      // v3 每个块现算多边形 + 桥隧，块多了显存会顶到 3GB+（Iris Xe 直接崩）。
      loadRadius: this.roads.road3 ? 1600 : 2300,
      keepRadius: this.roads.road3 ? 1900 : 3000,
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
    this.buildings?.update(px, pz);
    this.terrain.update(px, pz);
    this.nature.update(elapsed);
    this.props.updateStream(px, pz);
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
    this.buildings.setNight(mode === 'day' ? 0 : mode === 'dusk' ? 0.32 : 1);
    const fog = this.scene.fog as THREE.Fog;
    const roadMat = this.roads.roadMaterialRef;
    if (roadMat) {
      roadMat.uniforms.uSun.value.copy(this.sky.sunDir);
      // 直射色也要跟天空同一个太阳：路面 shader 的 uSunColor 是按 sRGB 写的，
      // 而 THREE.Color 存的是线性，先转回 sRGB 再喂。之前这里是材质里写死的
      // 暖橙 (1.0,0.82,0.66)，晴天沥青被染成红棕色。
      (roadMat.uniforms.uSunColor.value as THREE.Color)
        .copy(this.sky.sunColor)
        .convertLinearToSRGB();
      roadMat.uniforms.uFogColor.value.copy(fog.color);
      roadMat.uniforms.uFogNear.value = fog.near;
      roadMat.uniforms.uFogFar.value = fog.far;
      // 环境光按时段给：原版一直沿用冷灰蓝默认值，导致夜间路面不黑、黄昏路面发蓝。
      const amb =
        mode === 'night'
          ? new THREE.Color(0.11, 0.13, 0.19)
          : mode === 'dusk'
            ? new THREE.Color(0.42, 0.31, 0.33)
            : new THREE.Color(0.62, 0.66, 0.72);
      (roadMat.uniforms.uAmbient.value as THREE.Color).copy(amb);
    }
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



