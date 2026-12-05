import * as THREE from 'three';
import { facadeTexture, roofTexture, shopTexture, signAtlas, trimTexture } from './textures';
import type { WallKind } from './types';

/**
 * 建筑材质工厂。
 *
 * 世界模式与展厅共用同一套材质，避免两边各建一份后贴图参数、夜景强度漂移。
 * 墙族按 `WallKind` 分桶，每族一张 map + normal + emissive；其它构件各一份。
 */
export interface BuildingMaterials {
  walls: Record<WallKind, THREE.MeshStandardMaterial>;
  shop: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  sign: THREE.MeshBasicMaterial;
  foliage: THREE.MeshStandardMaterial;
}

export function createBuildingMaterials(): BuildingMaterials {
  const tex = {
    office: facadeTexture('office'),
    res: facadeTexture('res'),
    old: facadeTexture('old'),
    tile: facadeTexture('tile'),
    industrial: facadeTexture('industrial'),
  };
  const mkWall = (kind: WallKind, roughness: number, metalness: number) => {
    const t = tex[kind];
    const em = kind === 'office' || kind === 'industrial' ? 0x9fc3dd : 0xffb36b;
    const m = new THREE.MeshStandardMaterial({
      map: t.map,
      normalMap: t.normal,
      normalScale: new THREE.Vector2(kind === 'industrial' ? 0.7 : 1.35, kind === 'industrial' ? 0.7 : 1.35),
      emissiveMap: t.em,
      emissive: new THREE.Color(em),
      emissiveIntensity: 0.04,
      vertexColors: true,
      roughness,
      metalness,
    });
    m.name = `wall-${kind}`;
    return m;
  };

  const shop = shopTexture();
  const mats: BuildingMaterials = {
    walls: {
      office: mkWall('office', 0.42, 0.18),
      res: mkWall('res', 0.78, 0.04),
      old: mkWall('old', 0.86, 0.02),
      tile: mkWall('tile', 0.82, 0.03),
      industrial: mkWall('industrial', 0.62, 0.22),
    },
    shop: new THREE.MeshStandardMaterial({
      map: shop.map,
      emissiveMap: shop.em,
      emissive: new THREE.Color(0xffc07a),
      emissiveIntensity: 0.16,
      vertexColors: true,
      roughness: 0.36,
      metalness: 0.12,
      side: THREE.DoubleSide,
    }),
    roof: new THREE.MeshStandardMaterial({
      map: roofTexture(),
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.03,
      side: THREE.DoubleSide,
    }),
    trim: new THREE.MeshStandardMaterial({
      map: trimTexture(),
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.03,
      side: THREE.DoubleSide,
    }),
    glass: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0x3d5a70),
      emissiveIntensity: 0.03,
      vertexColors: true,
      roughness: 0.19,
      metalness: 0.32,
      side: THREE.DoubleSide,
    }),
    metal: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.48,
      metalness: 0.42,
    }),
    sign: new THREE.MeshBasicMaterial({
      map: signAtlas(),
      vertexColors: true,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
    foliage: new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
      side: THREE.DoubleSide,
    }),
  };
  mats.sign.color.setScalar(0.72);
  mats.foliage.name = 'building-foliage';
  return mats;
}
