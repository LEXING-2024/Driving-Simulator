import * as THREE from 'three';
import { Geo } from './geo';
import { LandmarkGeo, Site, Solid, makePlaque, landmarkMaterial } from './landmarks/kit';
import { LANDMARK_DEFS, LANDMARK_KEEPOUT, WALL_ROADS } from './landmarks/builders';

export { LANDMARK_KEEPOUT, WALL_ROADS };

/**
 * 端州 / 鼎湖 / 四会 / 高要 的标志性建筑（真实经纬度，WGS84）。
 *
 * 全部地标合并成 2 个 Mesh（哑光 + 高光），世界模式只有 2 个 draw call。
 * 每一座的几何都在 `landmarks/builders.ts`；展厅模式（gallery.html）复用同一套
 * builder，用扁平地面重建，不改任何尺寸 —— 展厅里看到的就是路上看到的。
 *
 * LANDMARK_KEEPOUT 给 Buildings 用：地标占地范围内不再补建程序化街区。
 */
export class Landmarks {
  group = new THREE.Group();
  readonly meshes: THREE.Mesh[] = [];

  constructor(geo: Geo) {
    const site: Site = { b: new Solid(), geo: geo as unknown as LandmarkGeo, plaques: [] };
    for (const def of LANDMARK_DEFS) def.build(site);
    const g = site.b.build();
    this.meshes.push(
      ...makeMeshes(g, 'landmarks')
    );
    for (const m of this.meshes) this.group.add(m);
    for (const p of site.plaques) this.group.add(makePlaque(p));
    let tris = 0;
    for (const m of this.meshes) {
      const idx = m.geometry.getIndex();
      tris += idx ? idx.count / 3 : 0;
    }
    console.info(`[landmarks] ${Math.round(tris)} 三角面 / ${this.meshes.length + site.plaques.length} draw call / ${LANDMARK_DEFS.length} 处`);
  }
}

/** 把 Solid.build() 的材质分桶变成 Mesh。展厅与主世界共用。 */
export function makeMeshes(
  parts: { mat: number; gloss: boolean; geo: THREE.BufferGeometry }[],
  name: string,
  opts: { cast?: boolean; doubleSide?: boolean } = {}
): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  for (const part of parts) {
    const m = new THREE.Mesh(part.geo, landmarkMaterial(part.mat, part.gloss, opts.doubleSide));
    m.name = `${name}-${part.mat}${part.gloss ? 'g' : ''}`;
    m.receiveShadow = true;
    m.castShadow = opts.cast ?? false;
    out.push(m);
  }
  return out;
}
