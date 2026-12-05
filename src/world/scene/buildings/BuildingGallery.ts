import * as THREE from 'three';
import { MeshBuilder } from '../../geom';
import { Sky, type TimeMode } from '../Sky';
import { buildBuilding } from './archetypes';
import { createBuildingMaterials, type BuildingMaterials } from './materials';
import { buildingPalette } from './style';
import { orientedSize, polyArea } from './kit';
import type { Archetype, BuildEnv, BuildingItem, BuildingStyle, FacadeKind, MassingKind, RoofKind, WallKind } from './types';

/**
 * 建筑原型展厅。
 *
 * 和 `LandmarkGallery` 同一套思路：1:1 真实尺寸、世界模式同一个 `buildBuilding`、
 * 同一套材质。区别是这里把 21 类原型 × 多种体量组合摆成 34 个样本，专门用来检查：
 *   - 体量是不是方盒子、天际线有没有高低错落；
 *   - 双塔/L 形/联排是不是由同一套墙、窗、阳台、屋顶零件拼出来的；
 *   - 骑楼/卷帘门/防盗网/晾衣架/屋顶加建这些中国城市细节是否真的生成；
 *   - 低层、镇区、CBD、工业四种语境是否能一眼分开。
 */

export type ViewName = 'front' | 'three' | 'side' | 'back' | 'top' | 'aerial' | 'close';

const VIEWS: Record<ViewName, { az: number; pitch: number; dist: number }> = {
  front: { az: 0, pitch: 0.12, dist: 1.02 },
  three: { az: 0.5, pitch: 0.26, dist: 1.12 },
  side: { az: Math.PI / 2, pitch: 0.14, dist: 1.04 },
  back: { az: Math.PI, pitch: 0.16, dist: 1.04 },
  top: { az: 0.35, pitch: 1.08, dist: 1.0 },
  aerial: { az: 0.35, pitch: 0.48, dist: 1.42 },
  close: { az: 0.2, pitch: 0.08, dist: 0.55 },
};

type GroupName = '村镇' | '普通街区' | '商圈' | 'CBD' | '工业 / 仓储' | '公共建筑';

interface Spec {
  id: string;
  name: string;
  en: string;
  group: GroupName;
  note: string;
  w: number;
  d: number;
  h: number;
  k: number;
  arch: Archetype;
  wall: WallKind;
  roof: RoofKind;
  economy: 0 | 1 | 2 | 3;
  floorH: number;
  groundH: number;
  bayW: number;
  arcade?: boolean;
  podium?: number;
  inset?: number;
  landmark?: boolean;
  massing?: MassingKind;
  facade?: FacadeKind;
}

const SPECS: Spec[] = [
  {
    id: 'tower-office',
    name: '办公塔楼',
    en: 'OFFICE TOWER',
    group: 'CBD',
    note: '裙楼 + 切角塔身 + 顶部收分，玻璃与石材竖挺',
    w: 32,
    d: 30,
    h: 96,
    k: 1,
    arch: 'tower-office',
    wall: 'office',
    roof: 'flat',
    economy: 3,
    floorH: 3.9,
    groundH: 5.2,
    bayW: 3.9,
    podium: 3,
    inset: 3.0,
    landmark: true,
  },
  {
    id: 'tower-office-podium',
    name: '裙楼办公塔',
    en: 'PODIUM OFFICE',
    group: 'CBD',
    note: '完整裙楼 + 偏置塔身；同一套幕墙/雨棚/女儿墙零件',
    w: 38,
    d: 28,
    h: 96,
    k: 1,
    arch: 'tower-office',
    wall: 'office',
    roof: 'flat',
    economy: 3,
    floorH: 3.9,
    groundH: 5.2,
    bayW: 3.9,
    massing: 'podium',
    facade: 'ribbon',
    landmark: true,
  },
  {
    id: 'tower-hotel',
    name: '酒店塔楼',
    en: 'HOTEL TOWER',
    group: '商圈',
    note: '裙楼雨棚、顶部冠名、客房层横向线条',
    w: 30,
    d: 26,
    h: 82,
    k: 1,
    arch: 'tower-hotel',
    wall: 'office',
    roof: 'flat',
    economy: 2,
    floorH: 3.8,
    groundH: 5.0,
    bayW: 3.9,
    podium: 3,
    inset: 2.6,
    landmark: true,
  },
  {
    id: 'tower-hotel-setback',
    name: '退台酒店',
    en: 'SETBACK HOTEL',
    group: '商圈',
    note: '低区满铺、高区后退，屋面形成露台；墙窗零件不变',
    w: 36,
    d: 28,
    h: 82,
    k: 1,
    arch: 'tower-hotel',
    wall: 'office',
    roof: 'flat',
    economy: 2,
    floorH: 3.8,
    groundH: 5.0,
    bayW: 3.9,
    massing: 'setback',
    facade: 'ribbon',
  },
  {
    id: 'tower-hotel-stepped',
    name: '阶梯酒店',
    en: 'STEPPED HOTEL',
    group: '商圈',
    note: '三级退台，层层收进；同一套客房窗与女儿墙重复堆叠',
    w: 38,
    d: 30,
    h: 72,
    k: 1,
    arch: 'tower-hotel',
    wall: 'office',
    roof: 'flat',
    economy: 2,
    floorH: 3.8,
    groundH: 5.0,
    bayW: 3.9,
    massing: 'stepped',
    facade: 'ribbon',
  },
  {
    id: 'tower-residential',
    name: '住宅塔楼',
    en: 'RESIDENTIAL TOWER',
    group: 'CBD',
    note: '角部通高凸窗、阳台、空调机与晾衣杆',
    w: 27,
    d: 23,
    h: 72,
    k: 0,
    arch: 'tower-residential',
    wall: 'res',
    roof: 'flat',
    economy: 2,
    floorH: 3.1,
    groundH: 4.2,
    bayW: 3.5,
    podium: 2,
    inset: 2.2,
  },
  {
    id: 'slab-residential',
    name: '高层板楼',
    en: 'SLAB BLOCK',
    group: '普通街区',
    note: '长条形板楼、楼梯间凸出、阳台与凸窗交替',
    w: 56,
    d: 14,
    h: 34,
    k: 0,
    arch: 'slab-residential',
    wall: 'res',
    roof: 'flat',
    economy: 1,
    floorH: 3.0,
    groundH: 3.6,
    bayW: 3.5,
  },
  {
    id: 'apartment',
    name: '多层住宅',
    en: 'APARTMENT',
    group: '普通街区',
    note: '6–8 层、顶部退台、封闭阳台/凸窗混合',
    w: 29,
    d: 18,
    h: 24,
    k: 0,
    arch: 'apartment',
    wall: 'res',
    roof: 'flat',
    economy: 1,
    floorH: 3.0,
    groundH: 3.6,
    bayW: 3.5,
  },
  {
    id: 'office-low',
    name: '低层办公',
    en: 'LOW OFFICE',
    group: '商圈',
    note: '大玻璃大堂、竖向线条、屋顶设备',
    w: 34,
    d: 24,
    h: 18,
    k: 1,
    arch: 'office-low',
    wall: 'office',
    roof: 'flat',
    economy: 2,
    floorH: 3.8,
    groundH: 4.8,
    bayW: 3.9,
  },
  {
    id: 'shophouse',
    name: '骑楼商住',
    en: 'ARCADE SHOPHOUSE',
    group: '普通街区',
    note: '底层退进柱廊、卷帘门、侧招、上层小阳台',
    w: 8,
    d: 18,
    h: 15,
    k: 1,
    arch: 'shophouse',
    wall: 'old',
    roof: 'flat',
    economy: 1,
    floorH: 3.6,
    groundH: 4.0,
    bayW: 3.6,
    arcade: true,
  },
  {
    id: 'townhouse',
    name: '临街商住楼',
    en: 'STREET TOWNHOUSE',
    group: '普通街区',
    note: '窄面宽、卷帘门/玻璃店、防盗网、屋顶水箱',
    w: 9,
    d: 14,
    h: 18,
    k: 1,
    arch: 'townhouse',
    wall: 'tile',
    roof: 'flat',
    economy: 1,
    floorH: 3.1,
    groundH: 4.2,
    bayW: 3.3,
  },
  {
    id: 'urban-village',
    name: '城中村自建房',
    en: 'URBAN VILLAGE',
    group: '普通街区',
    note: '窄面宽、外挂楼梯、满窗防盗网、蓝红铁皮加建',
    w: 7,
    d: 10,
    h: 21,
    k: 0,
    arch: 'urban-village',
    wall: 'tile',
    roof: 'flat',
    economy: 1,
    floorH: 3.0,
    groundH: 3.7,
    bayW: 3.3,
  },
  {
    id: 'village',
    name: '村镇自建房',
    en: 'VILLAGE HOUSE',
    group: '村镇',
    note: '3 层、坡顶/露台、瓷砖墙、院门与水箱',
    w: 10,
    d: 9,
    h: 9,
    k: 0,
    arch: 'village',
    wall: 'old',
    roof: 'gable',
    economy: 0,
    floorH: 3.0,
    groundH: 3.7,
    bayW: 3.5,
  },
  {
    id: 'villa',
    name: '别墅',
    en: 'VILLA',
    group: '村镇',
    note: '门廊、柱列、坡屋顶、院墙绿植',
    w: 13,
    d: 11,
    h: 9.5,
    k: 0,
    arch: 'villa',
    wall: 'res',
    roof: 'gable',
    economy: 0,
    floorH: 3.2,
    groundH: 3.5,
    bayW: 3.5,
  },
  {
    id: 'shed',
    name: '棚屋',
    en: 'SHED',
    group: '村镇',
    note: '小型坡顶棚屋、压型钢板、堆料场',
    w: 14,
    d: 10,
    h: 5.5,
    k: 2,
    arch: 'shed',
    wall: 'industrial',
    roof: 'gable',
    economy: 0,
    floorH: 2.9,
    groundH: 3.2,
    bayW: 4.2,
  },
  {
    id: 'mall',
    name: '商场',
    en: 'MALL',
    group: '商圈',
    note: '大进深体量、入口雨棚、巨幅广告、屋顶机组',
    w: 60,
    d: 38,
    h: 25,
    k: 1,
    arch: 'mall',
    wall: 'office',
    roof: 'flat',
    economy: 2,
    floorH: 4.4,
    groundH: 5.4,
    bayW: 3.9,
  },
  {
    id: 'market',
    name: '市场',
    en: 'MARKET',
    group: '普通街区',
    note: '大跨坡顶、连续摊位、装卸口',
    w: 30,
    d: 20,
    h: 8,
    k: 1,
    arch: 'market',
    wall: 'old',
    roof: 'gable',
    economy: 1,
    floorH: 4.2,
    groundH: 4.6,
    bayW: 3.5,
  },
  {
    id: 'civic',
    name: '公共建筑',
    en: 'CIVIC',
    group: '公共建筑',
    note: '对称体量、柱廊、入口台阶与标识',
    w: 40,
    d: 28,
    h: 18,
    k: 1,
    arch: 'civic',
    wall: 'res',
    roof: 'flat',
    economy: 2,
    floorH: 4.0,
    groundH: 4.6,
    bayW: 3.5,
  },
  {
    id: 'school',
    name: '学校',
    en: 'SCHOOL',
    group: '公共建筑',
    note: '长条教学楼、连廊、楼梯间、运动场围栏',
    w: 58,
    d: 22,
    h: 15,
    k: 1,
    arch: 'school',
    wall: 'res',
    roof: 'flat',
    economy: 1,
    floorH: 3.6,
    groundH: 4.2,
    bayW: 3.5,
  },
  {
    id: 'hospital',
    name: '医院',
    en: 'HOSPITAL',
    group: '公共建筑',
    note: '门诊裙楼、住院塔楼、连廊与救护入口',
    w: 44,
    d: 28,
    h: 32,
    k: 1,
    arch: 'hospital',
    wall: 'res',
    roof: 'flat',
    economy: 2,
    floorH: 3.6,
    groundH: 4.4,
    bayW: 3.5,
  },
  {
    id: 'factory',
    name: '厂房',
    en: 'FACTORY',
    group: '工业 / 仓储',
    note: '锯齿采光、烟囱、管廊、装卸月台',
    w: 48,
    d: 30,
    h: 13,
    k: 2,
    arch: 'factory',
    wall: 'industrial',
    roof: 'sawtooth',
    economy: 1,
    floorH: 6.2,
    groundH: 5.0,
    bayW: 4.2,
  },
  {
    id: 'warehouse',
    name: '仓储',
    en: 'WAREHOUSE',
    group: '工业 / 仓储',
    note: '大跨双坡/平顶、条形高窗、月台与雨棚',
    w: 56,
    d: 34,
    h: 10,
    k: 2,
    arch: 'warehouse',
    wall: 'industrial',
    roof: 'gable',
    economy: 1,
    floorH: 6.2,
    groundH: 4.6,
    bayW: 4.2,
  },
  {
    id: 'temple',
    name: '庙宇',
    en: 'TEMPLE',
    group: '公共建筑',
    note: '歇山顶、檐口、石阶、香炉与院落',
    w: 18,
    d: 14,
    h: 10,
    k: 1,
    arch: 'temple',
    wall: 'old',
    roof: 'hip',
    economy: 1,
    floorH: 3.8,
    groundH: 4.2,
    bayW: 3.5,
  },
  {
    id: 'parking',
    name: '停车楼',
    en: 'PARKING',
    group: '商圈',
    note: '开敞层、连续横向栏板、坡道与指示牌',
    w: 30,
    d: 24,
    h: 12,
    k: 1,
    arch: 'parking',
    wall: 'res',
    roof: 'open',
    economy: 2,
    floorH: 3.0,
    groundH: 3.2,
    bayW: 3.5,
  },
  {
    id: 'tower-office-twin',
    name: '双塔办公',
    en: 'TWIN OFFICE',
    group: 'CBD',
    note: '两座塔楼共用一套墙/窗/屋顶零件，中间加玻璃连廊',
    w: 48,
    d: 24,
    h: 96,
    k: 1,
    arch: 'tower-office',
    wall: 'office',
    roof: 'flat',
    economy: 3,
    floorH: 3.9,
    groundH: 5.2,
    bayW: 3.9,
    landmark: true,
    massing: 'twin',
    facade: 'ribbon',
  },
  {
    id: 'tower-res-twin',
    name: '双塔住宅',
    en: 'TWIN RESIDENCE',
    group: 'CBD',
    note: '一高一低两座住宅塔，阳台/凸窗按同一套立面语法展开',
    w: 40,
    d: 22,
    h: 72,
    k: 0,
    arch: 'tower-residential',
    wall: 'res',
    roof: 'flat',
    economy: 2,
    floorH: 3.1,
    groundH: 4.2,
    bayW: 3.5,
    massing: 'twin',
    facade: 'balcony',
  },
  {
    id: 'apartment-l',
    name: 'L 形住宅',
    en: 'L-SHAPE APARTMENT',
    group: '普通街区',
    note: '沿街主楼 + 后退翼楼，围出内院；不是四四方方一块板',
    w: 34,
    d: 26,
    h: 24,
    k: 0,
    arch: 'apartment',
    wall: 'res',
    roof: 'flat',
    economy: 1,
    floorH: 3.0,
    groundH: 3.6,
    bayW: 3.5,
    massing: 'l-shape',
    facade: 'bay',
  },
  {
    id: 'apartment-row',
    name: '联排商住',
    en: 'TOWNHOUSE ROW',
    group: '普通街区',
    note: '窄面宽单元并排，各自卷帘门/招牌/屋顶，形成连续街墙',
    w: 30,
    d: 12,
    h: 18,
    k: 1,
    arch: 'townhouse',
    wall: 'tile',
    roof: 'flat',
    economy: 1,
    floorH: 3.1,
    groundH: 4.2,
    bayW: 3.3,
    massing: 'row',
    facade: 'grille',
  },
  {
    id: 'office-l',
    name: 'L 形办公',
    en: 'L-SHAPE OFFICE',
    group: '商圈',
    note: '主楼沿街、翼楼后退，底层大堂与商铺带共用一套构件',
    w: 42,
    d: 30,
    h: 18,
    k: 1,
    arch: 'office-low',
    wall: 'office',
    roof: 'flat',
    economy: 2,
    floorH: 3.8,
    groundH: 4.8,
    bayW: 3.9,
    massing: 'l-shape',
    facade: 'ribbon',
  },
  {
    id: 'school-l',
    name: 'L 形教学楼',
    en: 'L-SHAPE SCHOOL',
    group: '公共建筑',
    note: '两翼教学楼围合操场，连廊、楼梯间、竖向线条复用',
    w: 60,
    d: 30,
    h: 15,
    k: 1,
    arch: 'school',
    wall: 'res',
    roof: 'flat',
    economy: 1,
    floorH: 3.6,
    groundH: 4.2,
    bayW: 3.5,
    massing: 'l-shape',
    facade: 'mixed',
  },
  {
    id: 'school-u',
    name: 'U 形教学楼',
    en: 'U-SHAPE SCHOOL',
    group: '公共建筑',
    note: '两翼 + 后楼围出内院，同一套窗/连廊/楼梯间只换体块排布',
    w: 64,
    d: 36,
    h: 15,
    k: 1,
    arch: 'school',
    wall: 'res',
    roof: 'flat',
    economy: 1,
    floorH: 3.6,
    groundH: 4.2,
    bayW: 3.5,
    massing: 'u-shape',
    facade: 'mixed',
  },
  {
    id: 'hospital-twin',
    name: '双塔医院',
    en: 'TWIN HOSPITAL',
    group: '公共建筑',
    note: '门诊/住院两座塔楼，中间连廊，屋顶直升机坪保留',
    w: 48,
    d: 26,
    h: 32,
    k: 1,
    arch: 'hospital',
    wall: 'res',
    roof: 'flat',
    economy: 2,
    floorH: 3.6,
    groundH: 4.4,
    bayW: 3.5,
    massing: 'twin',
    facade: 'mixed',
  },
  {
    id: 'urban-village-row',
    name: '城中村联排',
    en: 'URBAN VILLAGE ROW',
    group: '普通街区',
    note: '三栋窄面宽自建房并排，外挂楼梯/防盗网/铁皮棚各不相同',
    w: 24,
    d: 10,
    h: 21,
    k: 0,
    arch: 'urban-village',
    wall: 'tile',
    roof: 'flat',
    economy: 1,
    floorH: 3.0,
    groundH: 3.7,
    bayW: 3.3,
    massing: 'row',
    facade: 'grille',
  },
  {
    id: 'shophouse-row',
    name: '骑楼街',
    en: 'ARCADE ROW',
    group: '普通街区',
    note: '连续骑楼柱廊 + 三间店铺，形成老街的连续界面',
    w: 30,
    d: 10,
    h: 15,
    k: 1,
    arch: 'shophouse',
    wall: 'old',
    roof: 'flat',
    economy: 1,
    floorH: 3.6,
    groundH: 4.0,
    bayW: 3.6,
    arcade: true,
    massing: 'row',
    facade: 'mixed',
  },
];

export interface BuildingGalleryItem {
  spec: Spec;
  item: BuildingItem;
  group: THREE.Group;
  meshes: THREE.Mesh[];
  label: THREE.Sprite;
  pad?: THREE.Mesh;
  shadow?: THREE.Mesh;
  box: THREE.Box3;
  center: THREE.Vector3;
  x: number;
  z: number;
  tris: number;
}

interface GalleryBuild {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  box: THREE.Box3;
  tris: number;
  item: BuildingItem;
  floors: number;
}

function makeEnv(level: 0 | 1 | 2): BuildEnv {
  return {
    wall: new MeshBuilder(),
    wallCol: [],
    glass: new MeshBuilder(),
    glassCol: [],
    trim: new MeshBuilder(),
    trimCol: [],
    roof: new MeshBuilder(),
    roofCol: [],
    metal: new MeshBuilder(),
    metalCol: [],
    shop: new MeshBuilder(),
    shopCol: [],
    sign: new MeshBuilder(),
    signCol: [],
    foliage: new MeshBuilder(),
    foliageCol: [],
    level,
  };
}

function addMesh(g: THREE.Group, b: MeshBuilder, cols: number[], mat: THREE.Material, name: string, cast: boolean) {
  if (!b.count) return;
  const geo = b.build();
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  m.receiveShadow = true;
  m.castShadow = cast;
  g.add(m);
}

function makeLabel(name: string, en: string, group: string, h: number, floors: number, area: number) {
  const cv = document.createElement('canvas');
  cv.width = 1024;
  cv.height = 256;
  const g = cv.getContext('2d');
  if (g) {
    g.clearRect(0, 0, 1024, 256);
    g.fillStyle = 'rgba(12,15,20,0.9)';
    g.fillRect(8, 8, 1008, 240);
    g.strokeStyle = 'rgba(201,162,75,0.9)';
    g.lineWidth = 3;
    g.strokeRect(10, 10, 1004, 236);
    g.fillStyle = '#f1e8d4';
    g.font = 'bold 82px "KaiTi","STKaiti","SimSun",serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(name, 512, 92);
    g.fillStyle = 'rgba(201,162,75,0.92)';
    g.font = '30px "Helvetica Neue",Arial,sans-serif';
    g.fillText(en.toUpperCase(), 512, 162);
    g.fillStyle = 'rgba(214,206,188,0.82)';
    g.font = '26px "Microsoft YaHei",sans-serif';
    g.fillText(`${group} · ${h.toFixed(1)}m · ${floors}F · ${Math.round(area)}㎡`, 512, 210);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true })
  );
}

function contactTexture() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d');
  if (g) {
    const grd = g.createRadialGradient(128, 128, 8, 128, 128, 124);
    grd.addColorStop(0, 'rgba(0,0,0,0.6)');
    grd.addColorStop(0.5, 'rgba(0,0,0,0.28)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 256, 256);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildItem(spec: Spec): GalleryBuild {
  const w = spec.w;
  const d = spec.d;
  const pts = [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ];
  const size = orientedSize(pts);
  const area = polyArea(pts);
  const floors = Math.max(1, Math.round(spec.h / spec.floorH));
  const style: BuildingStyle = {
    arch: spec.arch,
    economy: spec.economy,
    wall: spec.wall,
    roof: spec.roof,
    floors,
    floorH: spec.floorH,
    groundH: spec.groundH,
    bayW: spec.bayW,
    vTile: spec.floorH * 2,
    pal: buildingPalette(spec.wall, spec.economy, (spec.id.length * 37 + spec.h) * 0.013),
    seed: (spec.id.length * 37 + spec.h) * 0.013,
    front: 2,
    frontP: 0.5,
    streetDist: 8,
    streetW: 20,
    streetClass: 'secondary',
    area,
    long: size.long,
    short: size.short,
    yaw: size.yaw,
    arcade: spec.arcade ?? false,
    detail: 1,
    podium: spec.podium ?? 0,
    towerInset: spec.inset ?? 0,
    landmark: spec.landmark ?? false,
    massing: spec.massing,
    facade: spec.facade,
  };
  const item: BuildingItem = {
    pts,
    base: -0.2,
    pad: 0,
    top: spec.h,
    h: spec.h,
    area,
    cx: 0,
    cz: 0,
    minX: -w / 2,
    maxX: w / 2,
    minZ: -d / 2,
    maxZ: d / 2,
    k: spec.k,
    r: style.seed,
    style,
  };
  const env = makeEnv(2);
  buildBuilding(item, env);
  const mats = createBuildingMaterialsOnce();
  const g = new THREE.Group();
  g.name = `exhibit-${spec.id}`;
  addMesh(g, env.wall, env.wallCol, mats.walls[spec.wall], 'wall', true);
  addMesh(g, env.glass, env.glassCol, mats.glass, 'glass', false);
  addMesh(g, env.trim, env.trimCol, mats.trim, 'trim', false);
  addMesh(g, env.roof, env.roofCol, mats.roof, 'roof', false);
  addMesh(g, env.metal, env.metalCol, mats.metal, 'metal', false);
  addMesh(g, env.shop, env.shopCol, mats.shop, 'shop', false);
  addMesh(g, env.sign, env.signCol, mats.sign, 'sign', false);
  addMesh(g, env.foliage, env.foliageCol, mats.foliage, 'foliage', false);
  const box = new THREE.Box3().setFromObject(g);
  let tris = 0;
  const meshes: THREE.Mesh[] = [];
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      meshes.push(o);
      const idx = o.geometry.getIndex();
      tris += idx ? idx.count / 3 : (o.geometry.getAttribute('position')?.count ?? 0) / 3;
    }
  });
  return { group: g, meshes, box, tris, item, floors };
}

let sharedMats: BuildingMaterials | null = null;
function createBuildingMaterialsOnce() {
  if (!sharedMats) sharedMats = createBuildingMaterials();
  return sharedMats;
}

export class BuildingGallery {
  group = new THREE.Group();
  items: BuildingGalleryItem[] = [];
  sky: Sky;
  fill: THREE.DirectionalLight;
  fill2: THREE.DirectionalLight;
  camera: THREE.PerspectiveCamera;
  focused = -1;
  solo = false;
  labels = false;
  tour = false;
  private tourTimer = 0;
  private target = new THREE.Vector3(0, 8, 0);
  private goalTarget = new THREE.Vector3(0, 8, 0);
  private yaw = 0.18;
  private pitch = 0.42;
  private dist = 700;
  private goalYaw = 0.18;
  private goalPitch = 0.42;
  private goalDist = 700;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private mode: TimeMode = 'day';
  private padMat = new THREE.MeshStandardMaterial({ color: 0x6f716f, roughness: 0.9, metalness: 0.03 });
  private contactMat = new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, depthWrite: false, opacity: 0.88 });

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.sky = new Sky(scene);
    this.fill = new THREE.DirectionalLight(0xd6e6ff, 0.85);
    this.fill.position.set(320, 260, 620);
    this.fill.castShadow = false;
    scene.add(this.fill);
    this.fill2 = new THREE.DirectionalLight(0xdbe7f6, 0.95);
    this.fill2.position.set(-180, 300, -640);
    this.fill2.castShadow = false;
    scene.add(this.fill2);
    scene.add(this.group);
    this.buildGround();
    this.layout();
    this.setTime('day');
    this.overview(0);
    this.applyCamera();
  }

  list() {
    return this.items.map((it, i) => ({
      index: i,
      id: it.spec.id,
      name: it.spec.name,
      en: it.spec.en,
      group: it.spec.group,
      note: it.spec.note,
      height: it.spec.h,
      floors: it.item.style.floors,
      area: it.spec.w * it.spec.d,
      economy: it.spec.economy,
      massing: it.spec.massing ?? 'single',
      facade: it.spec.facade ?? 'mixed',
      tris: Math.round(it.tris),
    }));
  }

  private buildGround() {
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(9000, 4500),
      new THREE.MeshStandardMaterial({ color: 0x343a40, roughness: 0.74, metalness: 0.05 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.06;
    floor.receiveShadow = true;
    floor.name = 'building-gallery-floor';
    this.group.add(floor);

    // 一条浅色展台，把三排原型串成“建筑大道”
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(1500, 0.1, 460),
      new THREE.MeshStandardMaterial({ color: 0x4a4e52, roughness: 0.82, metalness: 0.04 })
    );
    strip.position.y = -0.02;
    strip.receiveShadow = true;
    this.group.add(strip);
  }

  private layout() {
    const gap = 12;
    // 三排：后排高层/公共建筑，中排商业/多层，前排低层街屋与厂房。
    const row0 = new Set([
      'tower-office',
      'tower-office-podium',
      'tower-hotel',
      'tower-hotel-setback',
      'tower-hotel-stepped',
      'tower-residential',
      'slab-residential',
      'hospital',
      'school',
      'mall',
      'civic',
      'tower-office-twin',
      'tower-res-twin',
    ]);
    const row1 = new Set([
      'apartment',
      'office-low',
      'market',
      'parking',
      'shophouse',
      'temple',
      'apartment-l',
      'office-l',
      'school-l',
      'school-u',
      'hospital-twin',
    ]);
    const rows = [
      SPECS.filter((s) => row0.has(s.id)),
      SPECS.filter((s) => row1.has(s.id)),
      SPECS.filter((s) => !row0.has(s.id) && !row1.has(s.id)),
    ];
    const rowZ = [-88, 0, 88];
    for (let row = 0; row < rows.length; row++) {
      const specs = rows[row];
      const widths = specs.map((s) => s.w + 8);
      const total = widths.reduce((a, b) => a + b, 0) + gap * (specs.length - 1);
      let cursor = -total / 2;
      const z = rowZ[row];
      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        const b = buildItem(spec);
        const cx = cursor + widths[i] / 2;
        cursor += widths[i] + gap;
        const group = b.group;
        group.position.set(cx, 0, z);
        this.group.add(group);

        const box = b.box.clone().translate(new THREE.Vector3(cx, 0, z));
        const center = box.getCenter(new THREE.Vector3());
        const pad = new THREE.Mesh(
          new THREE.BoxGeometry((box.max.x - box.min.x) + 4.2, 0.18, (box.max.z - box.min.z) + 4.2),
          this.padMat
        );
        pad.position.set(center.x, -0.09, center.z);
        pad.receiveShadow = true;
        pad.name = `pad-${spec.id}`;
        this.group.add(pad);

        const shadow = new THREE.Mesh(
          new THREE.PlaneGeometry((box.max.x - box.min.x) * 1.55, (box.max.z - box.min.z) * 1.7),
          this.contactMat
        );
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.set(center.x, 0.005, center.z);
        shadow.renderOrder = 2;
        this.group.add(shadow);

        const label = makeLabel(spec.name, spec.en, spec.group, spec.h, b.floors, spec.w * spec.d);
        label.position.set(center.x, box.max.y + Math.max(4.5, spec.h * 0.1), center.z);
        label.scale.set(21, 5.25, 1);
        label.renderOrder = 20;
        this.group.add(label);

        this.items.push({
          spec,
          item: b.item,
          group,
          meshes: b.meshes,
          label,
          pad,
          shadow,
          box,
          center,
          x: cx,
          z,
          tris: b.tris,
        });
      }
    }
  }

  overview(animate = 1) {
    this.focused = -1;
    let minX = 1e9;
    let maxX = -1e9;
    let minZ = 1e9;
    let maxZ = -1e9;
    let maxY = 0;
    for (const it of this.items) {
      minX = Math.min(minX, it.box.min.x - 8);
      maxX = Math.max(maxX, it.box.max.x + 8);
      minZ = Math.min(minZ, it.box.min.z - 8);
      maxZ = Math.max(maxZ, it.box.max.z + 8);
      maxY = Math.max(maxY, it.box.max.y);
    }
    this.goalYaw = 0.08;
    this.goalPitch = 0.56;
    this.goalTarget.set((minX + maxX) / 2, Math.max(6, maxY * 0.36), (minZ + maxZ) / 2);
    const cam = this.camera.clone();
    const corners: THREE.Vector3[] = [];
    for (const it of this.items) {
      const b = it.box;
      for (const x of [b.min.x, b.max.x]) {
        for (const y of [0, b.max.y]) {
          for (const z of [b.min.z, b.max.z]) corners.push(new THREE.Vector3(x, y, z));
        }
      }
    }
    const t = this.goalTarget;
    let dist = 80;
    for (; dist < 2600; dist *= 1.05) {
      cam.position.set(
        t.x + Math.sin(this.goalYaw) * Math.cos(this.goalPitch) * dist,
        t.y + Math.sin(this.goalPitch) * dist,
        t.z + Math.cos(this.goalYaw) * Math.cos(this.goalPitch) * dist
      );
      cam.lookAt(t);
      cam.updateMatrixWorld();
      let ok = true;
      for (const p of corners) {
        const v = p.clone().project(cam);
        if (Math.abs(v.x) > 0.92 || Math.abs(v.y) > 0.86) {
          ok = false;
          break;
        }
      }
      if (ok) break;
    }
    this.goalDist = Math.min(2600, dist);
    this.setShadowRange(Math.max(120, Math.max(maxX - minX, maxZ - minZ) * 0.55));
    if (!animate) {
      this.target.copy(this.goalTarget);
      this.yaw = this.goalYaw;
      this.pitch = this.goalPitch;
      this.dist = this.goalDist;
    }
    this.refreshVisibility();
  }

  focus(idOrIndex: number | string, view: ViewName = 'three') {
    const idx = typeof idOrIndex === 'number' ? idOrIndex : this.items.findIndex((it) => it.spec.id === idOrIndex);
    if (idx < 0 || idx >= this.items.length) return false;
    this.focused = idx;
    const it = this.items[idx];
    const size = it.box.getSize(new THREE.Vector3());
    const bias = it.spec.h < 25 ? (view === 'close' ? 0.26 : 0.34) : 0.46;
    this.goalTarget.set(it.center.x, it.box.min.y + size.y * bias, it.center.z);
    const massingBias = it.spec.massing === 'l-shape' ? 1.42 : it.spec.massing === 'twin' ? 1.2 : 1;
    const base = Math.max(size.x * 1.15, size.z * 1.08, size.y * 1.48) * massingBias;
    const v = VIEWS[view];
    this.goalYaw = v.az;
    this.goalPitch = v.pitch;
    this.goalDist = Math.max(15, Math.min(900, base * v.dist));
    this.setShadowRange(Math.max(38, Math.min(150, Math.max(size.x, size.z) * 0.8)));
    this.solo = true;
    this.refreshVisibility();
    return true;
  }

  next() {
    const i = this.focused < 0 ? 0 : (this.focused + 1) % this.items.length;
    this.focus(i, 'three');
  }

  prev() {
    const i = this.focused < 0 ? this.items.length - 1 : (this.focused - 1 + this.items.length) % this.items.length;
    this.focus(i, 'three');
  }

  setSolo(v: boolean) {
    this.solo = v;
    this.refreshVisibility();
  }

  snap() {
    this.target.copy(this.goalTarget);
    this.yaw = this.goalYaw;
    this.pitch = this.goalPitch;
    this.dist = this.goalDist;
    this.applyCamera();
    this.layoutLabels();
  }

  private layoutLabels() {
    for (const it of this.items) {
      if (!it.label.visible) continue;
      const d = this.camera.position.distanceTo(it.label.position);
      const s = Math.max(8, Math.min(30, d * 0.055));
      it.label.scale.set(s, s * 0.25, 1);
    }
  }

  setLabels(v: boolean) {
    this.labels = v;
    this.refreshVisibility();
  }

  setTime(mode: TimeMode) {
    this.mode = mode;
    this.sky.apply(mode);
    if (mode === 'day') {
      this.sky.setColors(0x5b8fc4, 0xdfeaf0);
      this.sky.sunDir.set(-0.36, 0.8, 0.48).normalize();
      this.sky.sun.intensity = 2.35;
      this.sky.sun.color.setHex(0xfff2da);
      this.sky.hemi.intensity = 0.95;
      this.sky.ambient.intensity = 0.12;
      this.fill.intensity = 0.3;
      this.fill.color.setHex(0xd6e6ff);
      this.fill2.intensity = 0.95;
      const fog = this.sky.scene.fog as THREE.Fog | null;
      if (fog) {
        fog.color.setHex(0xa9bfd2);
        fog.near = 1400;
        fog.far = 6400;
      }
    } else if (mode === 'dusk') {
      this.sky.hemi.intensity = 1.25;
      this.sky.ambient.intensity = 0.3;
      this.fill.intensity = 0.5;
      this.fill2.intensity = 0.55;
      this.fill.color.setHex(0xffd9b8);
    } else {
      this.sky.hemi.intensity = 0.95;
      this.sky.ambient.intensity = 0.32;
      this.fill.intensity = 0.38;
      this.fill2.intensity = 0.3;
      this.fill.color.setHex(0x9fb6e0);
    }
  }

  private setShadowRange(half: number) {
    const cam = this.sky.sun.shadow.camera as THREE.OrthographicCamera;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.updateProjectionMatrix();
  }

  get modeName() {
    return this.mode;
  }

  private refreshVisibility() {
    this.items.forEach((it, i) => {
      const visible = !this.solo || this.focused < 0 || i === this.focused;
      it.group.visible = visible;
      if (it.pad) it.pad.visible = visible;
      if (it.shadow) it.shadow.visible = visible;
      // 总览时 21 个 3D 标签必然互相压住，名称交给左侧展签；聚焦/独显时再浮出。
      it.label.visible = this.labels && visible && this.focused >= 0;
    });
  }

  attach(dom: HTMLElement) {
    dom.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    });
    dom.addEventListener('pointerup', () => {
      this.dragging = false;
    });
    dom.addEventListener('pointercancel', () => {
      this.dragging = false;
    });
    dom.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.goalYaw -= dx * 0.0055;
      this.goalPitch = Math.max(0.04, Math.min(1.35, this.goalPitch + dy * 0.004));
    });
    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.goalDist = Math.max(10, Math.min(2400, this.goalDist * Math.exp(e.deltaY * 0.0011)));
      },
      { passive: false }
    );
  }

  private applyCamera() {
    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * cp * this.dist,
      this.target.y + Math.sin(this.pitch) * this.dist,
      this.target.z + Math.cos(this.yaw) * cp * this.dist
    );
    this.camera.lookAt(this.target);
  }

  update(dt: number, elapsed: number) {
    const k = 1 - Math.exp(-dt * 3.4);
    this.target.lerp(this.goalTarget, k);
    this.yaw += (this.goalYaw - this.yaw) * k;
    this.pitch += (this.goalPitch - this.pitch) * k;
    this.dist += (this.goalDist - this.dist) * k;
    this.applyCamera();
    this.sky.update(elapsed, this.camera, this.target);
    this.layoutLabels();
    if (this.tour && this.focused >= 0) {
      this.tourTimer += dt;
      if (this.tourTimer > 7) {
        this.tourTimer = 0;
        this.next();
      }
    }
  }

  stats() {
    let tris = 0;
    let meshes = 0;
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.visible) {
        const idx = o.geometry.getIndex();
        tris += idx ? idx.count / 3 : (o.geometry.getAttribute('position')?.count ?? 0) / 3;
        meshes += 1;
      }
    });
    return {
      items: this.items.length,
      tris: Math.round(tris),
      meshes,
      focused: this.focused < 0 ? null : this.items[this.focused].spec.id,
      labels: this.items.filter((it) => it.label.visible).length,
    };
  }
}
