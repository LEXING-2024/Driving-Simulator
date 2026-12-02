import * as THREE from 'three';
import { MeshBuilder } from '../geom';
import { hash2 } from '../../core/math';
import type { RoadMaterialSet } from './roadMaterial';

/** 一个分块用到的全部几何缓冲；由 RoadNetwork.buildChunk 收集后交给本函数装配。 */
export interface RoadChunkBuilders {
  road: MeshBuilder;
  under: MeshBuilder;
  mark: MeshBuilder;
  walk: MeshBuilder;
  island: MeshBuilder;
  slip: MeshBuilder;
}

/**
 * 把 6 个 MeshBuilder 装配成渲染 Group。
 *
 * 这一步只依赖几何缓冲和共享材质，不读 token / 路口 / 环岛；独立出来后，
 * 分块装配、顶点色和 renderOrder 规则可以单独演进，也方便以后换材质或加 LOD。
 */
export function buildRoadChunkMeshes(
  builders: RoadChunkBuilders,
  mats: RoadMaterialSet
): THREE.Group | null {
  const group = new THREE.Group();
  const { road: roadB, under: underB, mark: markB, walk: walkB, island: islandB, slip: slipB } = builders;
  if (underB.count > 0) {
    const under = new THREE.Mesh(underB.build(), mats.under);
    under.receiveShadow = true;
    under.renderOrder = 0;
    under.name = 'under';
    group.add(under);
    under.geometry.computeBoundingSphere();
  }
  if (roadB.count > 0) {
    const road = new THREE.Mesh(roadB.build(), mats.road);
    road.castShadow = false;
    road.receiveShadow = true;
    road.renderOrder = 1;
    road.name = 'road';
    group.add(road);
    road.geometry.computeBoundingSphere();
  }
  if (markB.count > 0) {
    const mark = new THREE.Mesh(markB.build(), mats.mark);
    mark.renderOrder = 2;
    mark.name = 'mark';
    group.add(mark);
    mark.geometry.computeBoundingSphere();
  }
  if (islandB.count > 0) {
    const mesh = new THREE.Mesh(islandB.build(), mats.island);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.name = 'island';
    group.add(mesh);
  }
  if (slipB.count > 0) {
    const mesh = new THREE.Mesh(slipB.build(), mats.slip);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.name = 'slip-island';
    group.add(mesh);
  }
  if (walkB.count > 0) {
    const walkGeo = walkB.build();
    // 人行道顶点色轻微差异，避免整片方砖完全同色。
    const colors: number[] = [];
    for (let i = 0; i < walkGeo.attributes.position.count; i++) {
      const x = walkGeo.attributes.position.getX(i);
      const z = walkGeo.attributes.position.getZ(i);
      const n = hash2(x * 0.12, z * 0.12) * 0.1;
      colors.push(0.3 + n, 0.29 + n, 0.27 + n);
    }
    walkGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const walkMesh = new THREE.Mesh(walkGeo, mats.walk);
    walkMesh.receiveShadow = true;
    walkMesh.renderOrder = 1;
    walkMesh.name = 'walk';
    group.add(walkMesh);
    walkGeo.computeBoundingSphere();
  }
  return group.children.length ? group : null;
}
