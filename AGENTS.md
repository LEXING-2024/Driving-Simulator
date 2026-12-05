# AGENTS.md

> 给 AI 编码助手的项目约束。**改代码前读完这一页。**
>
> 本文件每个数字都来自 `public/data/world.json`、`dem.json` 实测，以及 `src/` 54 个文件逐行核对（2026-12-03 模块化拆分后）。
> **`README.md` 和源码注释里有若干过时数字，以本文件为准**（差异清单见 §12）。

---

## 0. 命令与端口

```bash
npm run dev        # vite --host 127.0.0.1，唯一端口 5173
npm run build      # tsc --noEmit && vite build，必须零报错
npm run bake:roads # 构建期预烘焙路网 → public/data/road-bake.json.gz（改几何后必须重跑）
npm run bake:props # 构建期预烘焙路灯/护栏/树位 → props-bake.json.gz / nature-bake.json.gz（需路网 bake 已就绪）
npm run bake:terrain # 构建期烘焙 5m/1m 离线地形瓦片 → public/data/terrain（需路网 bake 已就绪）
npm run preview
npm run data:map   # node tools/build-map.mjs → public/data/world.json
npm run data:dem   # node tools/fetch-dem.mjs  → public/data/dem.json + dem.bin
npm run data:water # node tools/merge-water.mjs → 把水系 relation 并进 data/raw/layers.json
```

**数据重建顺序（顺序错了会静默丢数据）**：

```
抓取(data/raw/osm/_test_*.json)
  → normalize-osm.mjs <out> <in...>      只保留 way；**relation 会被丢掉**
  → merge-water.mjs [water-raw.json...]  把 natural=water / waterway=riverbank 的 relation 与 way 补回 layers.json
  → compact-osm.mjs <file>               删孤立 node（只对 nodes+ways 同文件有效）
  → build-map.mjs                        → public/data/world.json
```

`merge-water` / `compact-osm` 都必须带文件参数（`data:water` 无参时自动扫描 `data/raw/osm/*water*.json`）。**重跑 normalize 会覆盖 `data/raw/layers.json`，西江/星湖这些水系关系随之消失** —— 一定记得再跑一次 `data:water`，否则地图上大江大湖整片不见，只留小水塘。

**dev server 只有 5173 一个，不要再开第二个。** `vite.config.ts`、`tools/*-shot.mjs`、`tools/qa-shots.mjs`、`bake:terrain`、`启动游戏.bat` 全部走 5173，统一由 `tools/lib/dev-server.cjs` 的 `ensureDevServer()` 处理：先探 `http://127.0.0.1:5173/@vite/client`，已在跑就直接复用，没跑才自己起一个 `--strictPort`，脚本结束时只关自己起的那个。

`bake:roads` / `bake:props` 用的是 `vite preview`（4185 / 4186），服务 `dist/` 构建产物的一次性进程，不是 dev server，跑完即退 —— 这两个不用改，也不要拿它们当日常预览端口。

告诉用户访问地址时只给 `http://127.0.0.1:5173/`。

`tsconfig` 是 `strict: true` + `noEmit`，`include: ["src"]`，`target ES2022`，`isolatedModules`，并且已开启 `noUnusedLocals` / `noUnusedParameters`。`tools/` 下的 `.mjs` 不参与类型检查。

### 0.1 目录分层（2026-12-03）

```
src/
  world/
    road/                 道路领域：几何、纵断面、路口、烘焙、查询
      RoadNetwork.ts      路网门面 / 构建流水线 / 路口与分块渲染
      roadSpec.ts         标高、摩擦、限速、路肩、ChunkRect/SurfaceHit
      roadGeometry.ts     凸包、面积、线交、线段相交、重采样等纯函数
      roadSurface.ts      路面空间索引与 sample()/nearestCenter()
      roadJunctionIndex.ts 路口空间索引：分块候选/近路口/收线/抬升
      roadCorridors.ts    同路名并行走廊的高程均衡
      roadNodeHeights.ts  路口 OSM 节点并组与节点高程索引
      roadJunctionFlatten.ts 42m 同层路口拉平与进口锚点过渡
      roadPadGeometry.ts  整板导向、鼻端补面、轮廓外扩、走廊多边形
      roadCornerGeometry.ts 1/4 圆转角沥青/人行道与贝塞尔转角
      roadMarkings.ts     箭头、斑马线、停止线绘制
      roadRoundabout.ts   环岛铺面与环道标线
      roadChunkMesh.ts    under/road/mark/island/slip/walk 六个 Mesh 装配
      roadQueries.ts      pickSpawn / districtAt
      roadMaterial.ts     路面共享 ShaderMaterial
      roadTypes.ts        路口/进口/斑马线内部类型
      alignment.ts        纵断面纯函数（RoadNetwork 与 Rail 共用）
      bridgeSpec.ts       跨江桥技术参数
      tunnel-specs.ts     隧道事实表
      RoadJunctionCache.ts / RoadBakeStatic.ts  缓存协议与构建期 bake
    scene/                Buildings / Nature / Props / Sky / Stream / 静态 bake
    infra/                Bridges / Rail
    terrain/              Terrain / 离线地形瓦片加载与烘焙
      Terrain.ts          运行时多分辨率网格、隧道洞口开挖、exportTileSet
      TerrainTiles.ts     manifest 读取、int16 解码、zonesFor 取块
    landmarks/            地标构件与画廊
    Geo / geom / types / projection / World  世界公共层
  vehicle/ ui/ sim/ core/ 车辆、界面、规则、数学/输入/音频
data/
  README.md               数据目录约定
  raw/                    OSM/DEM 原始输入（不打包，见 data/README.md）
  queries/                Overpass 查询快照（不打包）
public/data/              运行时数据（含 dem.bin、地形瓦片、路网/道具 bake）
archive/                  备份、旧烘焙、QA/临时产物（不打包）
```

`RoadNetwork` 的外部入口仍是 `src/world/road/RoadNetwork.ts`；它 re-export `roadSpec` 的常量与类型，所以 Terrain / Props / Vehicle / Stream 不需要知道规格层拆到了哪个文件。新增道路几何代码时：纯函数放 `roadGeometry.ts`，查询放 `roadSurface.ts`，路口索引放 `roadJunctionIndex.ts`，路口转角/标线放 `roadCornerGeometry.ts` / `roadMarkings.ts`，纵断面辅助放 `roadCorridors.ts` / `roadNodeHeights.ts` / `roadJunctionFlatten.ts`，不要再堆回主类。

### 0.2 质检基建（改完路网先跑这两个）

```bash
npm run qa:map                 # 全图体检：拓扑/断面/纵断面/地形 四层，约 20s
npm run qa:map -- --only=profile --max=2000 --out=qa-profile
npm run qa:map -- --strict     # 有 P0 时退出码 1（CI 用）
npm run qa:shots -- --update   # 30 个固定机位建/更新黄金图基线（自动复用/启动 5173）
npm run qa:shots               # 拍当前图并与 .qa/shots/golden 逐像素比较 → .qa/shots/report.md
```

`tools/qa-map.mjs` 直接读 `public/data/road-bake.json.gz` 的**最终** token/elev，所以必须 `npm run bake:roads` 之后再跑，否则测的是旧几何。四个容易踩的坑：

1. **token.id 不唯一**（一条 OSM way 被路口切成多段共享 id，54,004 token / 33,646 unique）。任何 per-token 查表只能用**数组下标**；junction 进口的下标是 `outside[].tokenIndex`（-1 是合成进口，要跳过）。
2. **地形检查必须复刻 `Terrain.nodeHeight()`**：先按 `buildRoadTop` 把地面道路路基标高压到 20m DEM 节点，再取 3×3 最低值 -0.02 封顶，最后按 `buildNear` 的 `(a,c,b)/(b,c,d)` 三角剖分插值。直接拿原始 DEM 比路面会把设计上的路堑/路堤全判成穿模（实测 99 万条假 P0）。
3. **双幅判据用“砍半前”的宽度**：`splitSharedWidthRoads` 按 `(wA+wB)/2-1` 配对，拿砍半后的 7.3m 反推只会得到 6.3m，合法配对全变“回归”。
4. **台阶检查要排除发卡弯**：≤8m 内 >2m 在回头弯上是正常爬升，判据看前后段方向差 >60° 就跳过。
5. **qa 读的是 bake 里的 `baseTokens`**（`public/__bake-export.html` 只导出 `baseTokens` + 路口数据）。改纵断面的 pass 必须排在 `this.baseTokenCount = …` 之前，才会写进 `road-bake.json.gz`；放在 `buildSurface` 之后只会改运行时内存，qa 看不到。
6. **`bake:roads` 失败先看 `dist/assets` 被占用**（`ENOTEMPTY`）——先 `Remove-Item -Recurse -Force dist\assets` 再重跑；另外**删 token 级别的 pass 会让导出页崩**（`dropTwinFragments` 试过一次就炸，页面直接不返回），要删就删整条 way。

当前基线（2026-12-03 第六轮烘焙，78.1MB）：**P0 275 · P1 2271 · P2 4622**。四项已知残留：
- T1 2 对（吉庆大道 11974/8965、11975/9162）：同向全宽双线，`splitOverlappingTwins` 已把中距 ≤6.5m 的 19 对减半，这几对因 OSM 里两条 way 长度差 3~5 倍、分位判据够不上；
- S2 8 条（四莲公路 1148、永安大道 9363、滨河路 4096 等）：减半后的半幅与对幅中距 14~21m，`restoreOrphanHalves` 只在**同侧 3/5 采样点都能找到反向对幅**时才还原，这几条在路口附近能“借”到对幅，需要按段而不是按 token 判；
- P1a 1 处（33662，无名 unclassified，7.2m 内 2.2m）：`limitLocalSpikes` 在纵断面收口后和 surface 前各跑一次（两次分别命中 4 / 6 条），这一条仍未命中，待查（不是判据漏，是它被后续 pass 重造）；
- G2 8 / G5 134：汕湛高速桥与地面的分层判据问题，未动。

纵断面最后有两道收口（`RoadNetwork.finalizeProfiles`）：`buildCorridors` / `relieveBridgeApproachGrades` 之后做一次全局限坡（修 2–6m 的孤立台阶与超限坡），路口统一/拉平/桥头焊接之后再只做**局部台阶扩散**（不整体重限坡，否则会把进口标高改走、P2a 反而变多）。改这两处后必须重跑 `bake:roads`。

`tools/qa-shots.mjs` 第一次运行会把“路名 + 里程比例”解析成 `.qa/shots/cameras.json` 固定下来；基线在 `.qa/shots/golden/`，变化超过 1.5% 像素即判 changed。机位坐标用的是世界米制（与 `world.json` 同一套投影），不要手改，改 SPEC 里的路名/比例。

---

## 1. 坐标系与单位

```ts
// tools/build-map.mjs 与 tools/fetch-dem.mjs 各有一份，值必须相同
const M_LON = 111320 * Math.cos(23.05 * Math.PI / 180);   // = 102432.6036875
const M_LAT = 110540;

x = (lon - 112.5) * M_LON;
z = -(lat - 23.05) * M_LAT;    // 负号：北 = -z
```

- `dem.json` 里 `metersPerLon = 102432.603687533`，与上式一致（已验算 cos(23.05°) = 0.9201635）。
- **改投影常数必须同时改 `build-map.mjs` 与 `fetch-dem.mjs` 两处**（`Minimap` 里还有第三处，见下）。只改一处，路网与 DEM 每 1km 漂移约 0.4m，且是静默错位。
- 单位统一 **米 / 弧度 / 秒**。`y` 向上，地面是 `x/z` 平面。
- `src/world/projection.ts` 统一 `M_LON/M_LAT/projectLonLat`，`Minimap` 不再内联投影常数。改常数时必须同时改 `build-map.mjs` / `fetch-dem.mjs` / `projection.ts` 三处。

---

## 2. 数据真相（`public/data/world.json` 实测）

```json
roads: 33960   vehicleRoads: 27395   pathRoads: 6565   km: 13107
junctions: 26192  bridges: 2808   tunnels: 343   rails: 567
water: 5272   land: 1374   islands: 41   buildings: 6006
districts: 4
```

文件体积：`world.json` ≈ 17.1 MB，`dem.bin` ≈ 37.8 MB（3638×5197×2 字节，int16）。

三件必须知道的事：

1. **没有红绿灯。** 信号灯数据字段、`buildSignals()`、灯杆/灯位、相位判定和闯红灯规则已在 2026-12 全部删除；`world.json` 里也没有 `signals` 字段。不要按旧文档去恢复。
2. **`RoadDef.s`（OSM `maxspeed`）没有被使用。** `RoadNetwork.speedLimit()` 只返回 `CLASS_SPEED[t.c]` 查表值。想改限速 → 改 `CLASS_SPEED` 或改 `speedLimit()`，改数据不会生效。
3. **`buildings` 只是 OSM 原始栋数。** `Buildings.infillCityCores()` 还会在 6 个城区锚点程序化补建（每锚点 cap 2400 栋）。屏幕上看到的建筑数 **大于 6006**。

**`water` 的数字特别脆弱**：西江、绥江、星湖、九坑河水库都是 OSM `relation(natural=water)`，`normalize-osm.mjs` 只留 way，**重建一次图层就会把它们删干净**（数字会掉到 5,200 以下、且最大单片从 ~40km² 掉到几百 m²）。见 §0 的重建顺序。

---

## 2.1 水位只有一份真相（改水面之前必读）

水面高度**只有一个实现**：`Geo.levelForArea(pts, holes)`（`src/world/geo.ts`）。

- 算法：在多边形 bbox 内做 3×3 ~ 8×8 栅格采样，只取**多边形内部、且不在洞内**的点，取 DEM 高度的 **30 分位 + 0.06m**。水体内部点数 < 3 时退化为「首顶点高度 - 0.1」。
- 结果按 `pts` 数组引用缓存进 `WeakMap`，`Geo.buildWaterIndex()` 与 `Nature.buildWater()` 各调一次只算一遍。
- **对外只有 `Geo.waterLevelAt(x, z)`**：命中水体返回该片 `level`，未命中返回 `4`（哨兵值，调用方必须先 `isWater()` 判定再用）。

**四个消费方，全部读同一个值，不要再各算一套**：

| 消费方 | 位置 | 用途 |
| --- | --- | --- |
| `Nature.buildWater()` | `Nature.ts` | 水面 mesh 的顶点 y |
| `RoadNetwork.buildBridgeProfile()` | `RoadNetwork.ts:775` | 跨水桥的净空 → 桥面标高 |
| `Rail` | `Rail.ts:35` | 铁路跨水桥高 = `waterLevelAt + 12` |
| `Props` | `Props.ts:146` | 桥墩 / 水中物件的基底高度 |

历史教训：后三处曾各用「多边形首点高度」，而水面 mesh 用「三角面重心 30 分位」，两套差几米 → 跨江桥悬空、桥墩插不到水里。**任何改水位的需求，只改 `levelForArea()`。**

---

## 3. `RoadDef` 与 `w` / `l` 的真实来源

```ts
interface RoadDef {
  i: number;        // 道路 id
  c: string;        // OSM highway：motorway / trunk / primary / secondary / tertiary /
                    //   residential / unclassified / living_street / service /
                    //   footway / pedestrian / path / cycleway / steps / track …
  n: string;        // 路名，可能为空串
  w: number;        // 总宽（米，双向合计）—— 可能是推导值，见下
  l: number;        // 车道数（双向总数），≥1
  o: 0 | 1;         // 单行道（含 junction=roundabout）
  b: 0 | 1;         // 桥
  u: 0 | 1;         // 隧道
  y: number;        // layer，桥默认 +1，隧道默认 -1
  p: 0 | 1;         // 主干等级（motorway/trunk/primary/secondary = 1）
  s: number;        // maxspeed —— 死字段，运行时不用
  r?: number;       // 环岛分组编号，0/undefined = 非环岛
  x: number[][];    // 中心线采样点 [x, z]，米，已投影，保留 1 位小数
  id: number[];     // OSM node id，与 x 等长
}
```

`w` 与 `l` 的推导（`tools/build-map.mjs:110-121`）：

```js
let lanes = Math.max(1, Math.round(num(tag.lanes, spec.lanes)));  // spec.lanes 是等级默认值
let width = num(tag.width, 0);
if (width > 0) {
  lanes = Math.max(1, Math.round(width / spec.lane));  // 有 width：反算车道数，width 保留原值
} else {
  width = lanes * spec.lane + (isPath ? 0 : 0.6);      // 无 width：width 是推导值
}
if (!isPath && width > 46) { width = 46; lanes = Math.max(2, Math.round(46 / spec.lane)); }
```

**结论：`w` 有两种来源。** 有 OSM `width` 标签时是实测；没有时是 `lanes × 车道宽 + 0.6` 反推。**不要假设 `w` 是实测值，也不要假设 `w / l` 是整数。**

`spec.lane` 按等级：motorway 3.75 / trunk 3.5 / primary 3.5 / secondary 3.5 / tertiary 3.25 / residential 3.0 / service 2.75 / footway 2.0。

---

## 4. `Tokens` —— 运行时唯一的道路对象

`RoadNetwork` 在构造时把 `RoadDef` 全量转成 `Tokens[]`，之后全项目只认 `Tokens`。

```ts
interface Tokens {
  id: string; n: string; p: number[][];   // p 已重采样，点距约 10m
  w: number; b: number; u: number; o: number; l: number; c: string;
  d: number;          // 累计长度（米）
  laneW: number;      // = w / max(1, l)
  elev: number[];     // 与 p 等长的路面标高
  maxHalf: number;    // = w / 2
  ra?: number;        // 环岛分组
  rcx?, rcz?, rr?: number;              // 环岛圆心/半径/统一标高
  tunnelKind?: 'mountain' | 'cut' | 'shallow';
  portalA?, portalB?: number;           // 暗埋段起止里程
  coverTop?: number; clearance?: number;
  bb?: [number, number, number, number]; // [minX, minZ, maxX, maxZ]
  uturn?: boolean;    // 中央分隔带回转段，几何已改成半圆
  drop?: boolean;     // 落在环岛中心岛内，整条剔除（缓存）
}
```

**不要重复实现 `laneW` / `maxHalf` / `elev` / `bb`，直接用。**

### 4.1 关键常量（`RoadNetwork.ts:64-103`）

```ts
CYCLE = 74;  NS_GREEN = 30;  YELLOW = 3;  ALL_RED = 2;
EW_START = 35;  EW_GREEN = 30;  PED_START = 70;   // ← PED_START 从未被使用
```

`getState()` 只有两相位：NS 0–30 绿 / 30–33 黄 / 33–74 红；EW 35–65 绿 / 65–68 黄 / 68–74 红。**没有行人相位**，`SignalController.cycle` 字段也没人读（`getState` 直接用常量 `CYCLE`）。

`CLASS_SPEED`（km/h）：motorway 120 / trunk 100 / primary 60 / secondary 50 / tertiary 40 / residential 30 / living_street 20 / service 20 / unclassified 30 / busway 60，默认 40。

`CLASS_FRICTION`：motorway–secondary 1.0 / tertiary 0.98 / residential 0.95 / living_street 0.9 / service 0.88 / unclassified 0.92 / footway·pedestrian 0.82 / path 0.72 / cycleway 0.8 / steps 0.7 / track 0.6。

### 4.2 查询接口

```ts
roads.sample(x, z, yHint?) → SurfaceHit
// { y, onRoad, friction, width, dist, token, bridge, tunnel, water }
```

- 网格 `cell = 90`，扫 3×3 格；`dist > half + 1.8` 直接跳过。
- 路面高度 = `segY + 0.36 - (d/half)² × 0.035`（**路拱 3.5cm**）。
- 超出半宽时 `friction × 0.55`（路肩）。
- 非路面：陆地 0.72 / 坡 > 0.5 时 0.6 / 水面 0.35。
- **`yHint` 必须传当前车身高度**，否则桥下辅路会被吸到桥面上（`sample` 里有 `yHint` 时按"离车身最近"选层，无 `yHint` 时优先桥/隧）。
- `junctionLiftAt()` 会把路口圆盘范围内的路面抬高到路口标高，9m 内 smoothstep 过渡。环岛和隧道不走这条逻辑。

其他入口：`nearestCenter(x, z, maxDist=18)`（地形压平用，返回 `{d, y, half}`）、`nearestSignal(x, z, maxDist=80)`（返回 `d = hypot - radius` 最小的控制器）、`speedLimit(t)`、`headingAt(t, dir)`、`nextWay(t, dir, rnd)`、`randomRoad(rnd)`、`nearestRoad(x, z, max)`、`pickSpawn(x, z, max=1200)`、`districtAt(x, z)`。

### 4.3 `splitSharedWidthRoads()` —— 对向幅砍半，判据是"真的叠在一起"

构造 token 后会按同名/同宽度/近似平行配对，把"同一条街的两幅被写了全宽"的 token 砍成半幅（`w/2`、`l/2`）。

- **判据只有一条：中心线中位距 `dmin < (A.w + B.w)/2 - 1`**（两条 ribbon 真的叠住/几乎贴住）。`dmin < 4` 视为同一条路（首尾相接），跳过。
- 旧写法把 `o=1` 的允许间距放宽到半宽和 **+9m**，结果把分离式主干路当成"重复写了全宽"：实测全图 **3947 条 token（占 7%）** 被砍成 `w7.3 / l2`，迎宾大道／商业大道／工业大道／时代大街全在内。用户报的"东进大道只有 2 车道，不是 4 车道"就是 `7666/9094`、`12891/13191` 两对（各 14.6m/4 车道、中心线相距 20–24m、中间 7m 中央绿化带）被砍成 7.3m/2 车道。
- 改判据后仍被砍的约 1900 条（`dmin` 4–13.6m，即两幅确实重叠），那才是这条规则该管的。
- **这条规则在 bake 阶段生效**（`baseTokens` 是砍半后的结果），改完必须 `npm run bake:roads`。复核方式：`.qa/probe-halved.cjs` 对比运行时 `roads.tokens` 与 `world.json` 的 `w/l` 差异；`.qa/probe-tokens.cjs <名字片段>` 看某一族道路的 `w/l` 分布。

---

## 5. 启动流水线

`World.build()`（每一步之间 `await` 一帧，避免主线程卡死）：

```
Sky(scene)  →  Terrain(geo)  →  await RoadNetwork.create(geo)
            →  terrain.setRoads(roads)      // 用真实路基标高重建 roadTop + 远景 + 近景
            →  roadStream(ChunkStream)      // size 1200 / load 2300 / keep 3000 / budget 7ms
            →  Buildings(geo)
            →  buildingStream               // 同上，budget 5ms
            →  Nature(geo, roads, buildings)
            →  Rail(geo)
            →  Props(geo, roads)
```

`World.update()` 顺序固定：`roadStream → buildingStream → terrain → nature → roads(uTime) → props.updateSignals → sky`。

**路网缓存（`RoadJunctionCache.ts` / `RoadBakeStatic.ts`）**：正式启动优先读构建期 bake `public/data/road-bake.json.gz`（`npm run bake:roads` 生成，`RoadBakeStatic.ts` 解压并校验 `JUNCTION_BAKE_VERSION`）；没有/版本过期才读 IndexedDB `realdrive.roadcache / junction`，再没有才完整计算。bake 里是 **完整基础 token（几何 + 纵断面 + 环岛/隧道派生字段）** 和 `buildJunctionInfo / buildJunctionClusters / flattenJunctions / buildSlipLanes / buildJunctionPlates` 的结果。缓存 key 必须用 `geo.stats.junctions`（源数据 26,192），**不能用 `geo.world.junctions.length`** —— 构造过程会追加合成路口群变成 27,815，保存和读取会得到两个 key。缓存版本 = 手动协议版本 + `vite.config.ts` 从 `RoadNetwork.ts / RoadJunctionCache.ts / roadGeometry.ts / roadSpec.ts / alignment.ts / roadCorridors.ts / roadNodeHeights.ts / roadJunctionFlatten.ts / roadPadGeometry.ts / roadCornerGeometry.ts / geom.ts / geo.ts / types.ts / math.ts` 算出的源码指纹，改这些文件自动失效，必须重新 `npm run bake:roads`。换后端实现 `JunctionBakeStore` 传给 `create(geo,{store})`；强制重算用 `{forceRebuild:true}`。首次写盘在 `main.ts` 发出 `realdrive:ready` 后异步执行，避免 100MB 级 token 数据卡住启动。

**Props / Nature 静态 bake（`StaticSceneBake.ts`）**：路灯点位、护栏折线、树位也只跟 token 几何和规则有关，构建期用 `npm run bake:props` 生成 `public/data/props-bake.json.gz`（约 20MB）与 `nature-bake.json.gz`（约 0.16MB）。运行时 `Props` 直接按折线重建护栏 ribbon、按点位重建路灯 InstancedMesh；`Nature` 跳过行道树扫描与绿地撒树，只重建 InstancedMesh。没有这两个文件/版本不符时自动回退现算（Props 约 12s、Nature 优先行道树约 3s）。**改了 `Props.ts` / `Nature.ts` 或路网几何后要重跑 `bake:props`**；`PropsBake.version` / `NatureBake.version` 不符会回退。`?dumpProps=1` 会强制现算并保留 `lightPoints / guardrailPlan`，供 `bake-props` 导出。

**禁止对 26k 路口做全量两两比较**：`buildJunctionClusters()` 必须用 12m 网格、`flattenJunctions()` 必须用 42m 网格、`buildJunctionInfo()` 末尾的“34m 内邻路口计数”也必须用 34m 网格。旧的全量 `for a / for b` 在 26,192 路口时是 3.4 亿~6.9 亿次 `hypot + heightAt`；网格化后冷启动路口阶段从 24.2s 降到约 3s（2026-12-02 实测 3.1s）。

`ChunkStream`（`src/world/Stream.ts`）：按玩家位置分块建/删，`disposeObject` **只 dispose geometry，不 dispose material**（材质全局共享，dispose 了整图会黑）。

`World.preload(x, z)` 在出生点立刻建好附近分块并 `finishPending()`，否则首帧没有路。

`World.setTime(mode)` 一次联动 5 处：`sky.apply` / `props.setTimeOfDay` / `buildings.setNight(0 | 0.55 | 1)` / 路面材质 `uSun + uFogColor + uFogNear + uFogFar` / 水面材质 `uSun + uFog + uSky + uDeep + uSunColor`。**新增受时间影响的材质，必须在这里挂上去。**

---

## 6. 路面是 shader 画的，不是几何画的

这是本项目最容易被改错的地方。

`RoadNetwork` 有 **4 套共享材质**（`ensureMaterials()`）：

| 材质 | 类型 | 用途 |
| --- | --- | --- |
| `mats.road` | `ShaderMaterial` | 沥青、车道线、桥缝、车辙 |
| `mats.under` | `MeshStandardMaterial` | 路基垫层（比路面低 0.05m，宽 +1.0m） |
| `mats.mark` | `MeshBasicMaterial` | 标线：斑马线、停止线、转角岛（不受光照） |
| `mats.walk` | `MeshStandardMaterial` + vertexColors | 人行道 |

`roadMesh` / `underMesh` / `markMesh` / `walkMesh` 是**占位空网格**，只为让外部通过 `roadMesh.material` 拿到共享材质。真正的几何在每个分块的 `group` 里。

### 6.1 顶点属性 → 片元着色

`addRibbon` 写入 7 个自定义属性，shader 靠它们画一切：

| 属性 | 含义 | 关键取值 |
| --- | --- | --- |
| `aLanes` | 车道数 | `t.l`；环岛 `rb.lanes`；垫层/标线 0 |
| `aOneWay` | 单行 | `t.o` |
| `aKind` | 渲染类型 | **0 机动车道 / 1 人行道铺装 / 3 铁路道砟 / 4 步道按沥青 / 5 路肩·边缘带** |
| `aBridge` | 桥 | `t.b` → 每 42m 一道伸缩缝 |
| `aWidth` | 总宽 | 决定线宽占 UV 比例 |
| `aLen` | 总长 | 路口前后 9m 收线用 |
| `aMark` | 标线许可位掩码 | 1=左侧边线 / 2=右侧边线 / 4=中心线·车道线 / 8=设计速度≥60km/h；0 = 路口进口区，不画 |

`uv.x` = 横向 0…1，`uv.y` = 沿路里程（米）。

片元逻辑（`roadMaterial.ts`）：
- `kind > 1.5` → 沥青 ×0.92（道砟/步道）
- `kind > 0.5` → 人行道方砖（`uv * (width, 1.9)` 打格）
- 否则是机动车道：**只在 `aLanes > 0.5 && aMark > 0.5` 时画线**，白、黄两套掩码各自累加、最后分别 mix（同一条 ribbon 左右两侧可能一黄一白）
  - 线宽：`band()` 第三参是**半宽**且带软边，按 `0.10 / aWidth` 写（旧值 `0.15/w` 实际铺出 20cm 以上）
  - 边缘线：右侧 `uv.x = 0.972` 恒白；左侧 `0.028` 在 `aOneWay > 0.5` 时取黄实线（GB 5768.3-2025 单向幅左侧是中央分隔带），双向路两侧全白
  - 中心线：`aLanes ≥ 3.5` 双黄实线（线心 `±0.15/w`、缝 15cm）；`≤3` 车道单黄虚线 `0.5`
  - 车道线：双向 `0.5 ± i/laneHalf × 0.5`，单行 `i/lanes`，全白虚线
  - 虚线：实段占 40%，周期 10m（2m 实 4m 空）或 15m（6m 实 9m 空），由 `aMark` 位 8 按设计速度选档
  - 车辙磨损：按 `fract(uv.x × lanes)` 压暗
  - 湿滑：`asphalt *= mix(1, 0.72, uWet)`

**改车道线外观 = 改 shader；改车道数 = 改数据。** 两者不要混。

### 6.2 分块几何（`buildChunk`）

- **环岛**：128 段整圆铺面，原环岛 way（`t.ra`）跳过不铺，中心岛内的 service/footway（`t.drop`）整条剔除。
- 路口 22m 内的路会按 5m 重新采样，只为让 `aMark` 精确断开。
- **人行道**：偏移 `±(w/2 + 0.95)`、宽 1.8m、**高出路面 0.42m**（路缘石）。条件：非 path/桥/隧/uturn、`w ≥ 6`、`t.n` 存在或 `w ≥ 9`；单行道且 `w ≥ 11` 只在右侧铺。两端都不接路口的路段直接跳过（避免悬空水泥板）。
- **斑马线 / 停止线只有一处生成**：`RoadNetwork.buildChunk()` 里那段 `markB`（标线 MeshBuilder），数据来自 `junctionInfo.outside`（每个进口的 `x/z/bearing/width`）。没有第二个地方画斑马线，改就改这里。
  - 条件：`kind ∈ {cross, t, skew, multi}`、`r ≥ 5`、**`outside.length ≥ 3`**、非 `suppress/roundabout/grade`。**`skew` / `multi` 是要画的**（曾经文档写成"不画"，与代码相反）。
  - 为什么卡 `≥ 3`：2 腿及以下的节点是路段接缝 / way 端点对接，不是路口。全图有 1687 个这种节点（`kind` 默认回落成 `cross`），画出来只是路中间一条莫名其妙的横杠 —— 卡掉后 4255 → 2568 个路口、10829 → 7483 组斑马线。
  - **进口识别用的 `CLASS_RE` 必须带上市区连接线**：`^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|primary_link|secondary_link|tertiary_link)$`。全图 2556 条 `*_link` 挂在路口端点上，锚定匹配漏掉它们时，4653 个三岔以上路口里 **2110 个（45%）少腿**，斑马线跟着缺一整条边（用户报"两边的道路都应该有"）。`motorway_link` / `trunk_link` 仍排除（高速匝道口没有行人过街）。
  - **同转角去重判据是「方向差小 且 距离近」**（`da < 0.6 && dist < 10`）。曾经写成 `dist < 15 || da < 0.9`（用 `||`），小路口相邻两条腿间距只有 9~13m、恒小于 15，第二个进口被无条件跳过 —— 实测 1377 个路口（34%）因此少画斑马线，`2/3` 905 个、`2/4` 200 个。改完只裁真正叠在一起的近邻分叉（212 个）。
  - 横向：**扫描点必须落在斑马线自己要铺的那一段**（`o + dir × bandLen/2`），沿法向 `±8m` 扫真实路面，取连续条带做 `shift` / `halfW`。扫不到 3.2m 就整条跳过。
    - **容许并入「对向幅」**（`par`）：双向分离式道路在断面上是两条平行 token，宽度常常不同（主幅 7.6m / 对向幅 14.6m，宋城一路、叠翠路都是）。旧写法只认 `|token.w - o.width| < 2.2` 的同宽条带，另一幅被整体过滤，斑马线只铺一半、对向车道一条白杠都没有（用户报"一条路有对向车道却没有"）。并入必须同时满足：`dw = |token.w - o.width| ∈ [2.2, 12)`、方向平行（`|差| < 0.5rad` 或 `> π-0.5`）、与同宽段间隙 ≤ 4m、合并总宽 ≤ `2×o.width + 10`，且**最多并一段**（不链式合并）。全图 5383 条进口里命中 332 条（6.8%），不会把整排路口铺满。
    - **没并到对向幅时必须夹回本幅**：`halfW = min(bestW/2, o.width/2)`、`shift` 夹进 `±(o.width/2 - halfW)`，并且只接受**盖住本幅中心（`a ≤ 0.5 && b ≥ -0.5`）**的段。斜交路口两条腿夹角只有 37°，扫描法向会扫到隔壁那条腿的路面（它同宽、不算 `par`），不夹就会把斑马线拉宽/拉偏 2m 到隔壁腿上，两组白条叠成一片交叉网格（端州四路五岔口实测）。
    - **两段都是同宽段时不要合并**：那多半是隔壁那条腿，合并后中心偏 2.25m，斑马线斜着挪到一边。只有「本段或右邻是 `par`」才允许合并。
    - **不能前移固定 6m**（曾经的写法）。6m 在短进口/斜交处已经越过本进口、扎进横向道路或下一个路口，扫描点被相邻 ribbon 抢走 —— 实测有个进口只扫到 3.5m（该进口宽 6.1m），斑马线就只画了一小截还偏在路的一侧。
    - 车道线的收线范围要盖到**停止线以外**：`junctionMarkAt` 用 `j.markReach`（= 各进口 `edge + bandLen + 1.4` 的最大值，无斑马线/被 suppress 的节点回落 `radius + 8.5`）。只收到 `radius + 8.5` 时，本路和紧贴的相邻幅的车道线会直接穿过斑马线，白条像被划了一道。
  - 纵向：斑马线**进深** `bandLen = clamp(o.width × 0.72, 3.0, 5.2)`，从 `near = 0` 起算（中心 `mid = bandLen/2`），即行人通道宽 3–5.2m。停止线在 `bandLen + 0.9`（**不写死 4.2m**，否则 bandLen 一变间距就在 0.8–2.9m 之间飘）。
  - **`outside[].x/z` 不是统一圆盘，是每条进口自己的路口外缘**：`o = token端点 + dir × (edge + 0.2)`，`edge = clamp(max(radius + 2.4, 各相邻角弧顶投影 + r + 1.8), ≤ radius + 8)`，其中 `radius = min(max(nodeWidth/2 + 3.8, maxArmWidth/2 + 3.2), 14)`，`r = clamp(min(wA,wB) × 0.45, 4.5, 7.5)`。弧顶公式与 `addJunctionSurface()` 里的 `C + r` **必须同步**，改一处就要改另一处。
  - **双幅路的斑马线必须对齐**（`buildJunctionInfo()` 末尾的并查集 pass）。每一幅各挂一个 OSM 节点、甚至分属两个 junction，各自算出的 `edge` 差 3~8m，同一断面的两条斑马线就前后错开（用户报"道路的斑马线有些要对上"）。对齐判据：方向平行（<0.3rad）**且** 端点并排（两 node 连线近似垂直于道路，`|along| < 0.6`）**且** 横向间距 3~16m；用并查集把连续并排的 2~3 幅并成一组，整组取同一个 `max(edge)` 重新落位，并同步抬高 `markReach`。全图实测 451 对，全部对齐（差 < 0.2m）。**`|along| > 0.6` 的是同一幅路前后两个接缝节点，不能并进同一组** —— 那会把斑马线整体推到下一个路口去。
  - **路口转角的几何只有一份**（`cornerSolids()`）：铺沥青（`addJunctionSurface`）、画缘石弧、算斑马线避让边界三处都调它。以前是同一套 `C + r` 的 1/4 圆 + 外侧 1.8m 人行道各写一遍，改一处另外两处就不同步 —— 斑马线压在铺面/人行道上就是这么来的。**新增任何转角形态（切角、渠化岛、导流线）都要加进 `cornerSolids`，别再另起一套。**
  - **斑马线的位置不靠常数，靠"测实体"**。`buildJunctionInfo()` 把「路口核心凸包 + 转角沥青 + 转角人行道」存成 `info.solids`（每个多边形带 bbox 做快速排除），`buildChunk()` 画之前拿整条带子（沿 `dir` 从 0 到 `bandLen + 1.15`、沿 `n` 从 `shift - halfW` 到 `shift + halfW`）逐点 `pointInPoly`，压到就整组外移 0.5m 重试（最多 12 次 / 6m）。这一段**没有任何 `+0.5 / +1.8 / radius+2.4` 常数**，所以对三岔/五岔/斜交/双幅一律成立；改路口几何后也不用回头调斑马线。
  - 为什么不能直接用 `radius`：`radius` 是按**最宽进口**算的统一圆盘（cap 14m），而路口真实边缘是各进口各自的路缘圆角 + 1.8m 人行道。中等/窄进口的弧顶常常超出 `radius`，斑马线会压到转角人行道砖上（用户报的"感觉斑马线很靠前"就是这个）。实测 10306 个进口：50% 外移 0.2m、10% 外移 ≥1.2m、最多 5.8m。
  - 每个标线四边形**两端各采一次高程**（`surfY(前端)` / `surfY(后端)` 各写两条边），整条只取中心一个 y 会在路口纵坡上翘头或埋尾。停止线同样处理。
  - 白条**长边沿 `dir`（车行方向，长 bandLen）**，沿法向 `n` 一条条排开覆盖整条路宽；条数 `count = max(4, floor(2×halfW / 1.05))`，条半宽 `W = 0.21`（条宽 0.42m，沿 `n` 量）。**长边和车头同向**是真实斑马线的形态，反过来就是"一排横贯路面的减速带"（§15 坑 25）。
  - **`cx` 与 `cz` 必须共用同一组偏移标量**（`dir×mid` 与 `n×(shift+off)` 一起算），不能一个轴用 dir、另一个轴用 n（§15 坑 25）。
- 斜交/多岔的渠化靠完整圆角铺面 + 斑马线表达，不再往路面里塞孤立灰三角。
- 路口核心区用 `junctionCore()` 多边形补沥青，`roundabout` / `grade` 不补。
- 路面 `castShadow = false`，`receiveShadow = true`。

### 6.2.1 路肩 / 边缘带（`aKind = 5`）

`w` 是**行车道净宽**（`l × 车道宽 + 0.6`，每侧只留 0.3m），不含硬路肩，也不含缘石带。实测肇庆大桥单幅桥板 15.8m 对 `w=14.6`，差的那 1.2m 就是边缘带+护栏。路肩是**渲染层补的**，不进 `w`（`w` 是等级常量查表，没有可修正的真实值；改它要连带重验路口半径/斑马线/人行道/碰撞体）。

- 规则只有一处：`shoulderWidthFor(c, b, u, w)`（`RoadNetwork.ts` 模块级导出）。桥 0.4 / motorway·trunk 2.5（`*_link` 1.5）/ primary·secondary 且 `w≥9` 为 0.6 / **隧道 0** / 其余 0。乡道两侧是裸土，没有可辨路缘，一律不加。
- 画法：`addOffsetStrip(roadB, rp, re, side*(t.w/2+sh/2), sh, lift-0.003, {lanes:0, oneway:1, kind:5, width:sh})`，`aLanes=0` → 不画任何标线；掉头弧与环岛弧（`t.uturn || t.ra`）跳过。
- **单向幅只铺外侧（`+1`）一侧**：`for (const side of t.o === 1 ? [1] : [-1, 1])`。单向幅内侧是中央分隔带，现实只留 0.5–0.75m 左侧余宽，两侧都铺会在分隔带边上多出 2.5m 无标线沥青（用户报"车道左边多出一部分道路"）。`+1` = 行进方向右侧，与同文件人行道 `t.o === 1 && t.w >= 11 ? [1] : [-1, 1]` 同一约定。垫层跟着走：`oneSide` 时 `underExtra = shW`、折线用 `offsetPath(rp2, shW/2)` 右移，否则中央分隔带一侧会露出 1.75m 深色薄板。
- **-3mm 不只是防 z-fighting**：路口 core 和环道铺面都画在它之上，路肩在路口/环口处的重叠段会被自然盖住，所以不需要额外裁剪。
- 改 `shoulderWidthFor` 必须同时看三处连带：人行道偏移 `t.w/2 + shW + 0.95`、垫层宽度 `t.w + (oneSide ? shW : 2*shW)`（不扩会露出悬空薄板）、护栏偏移 `Props.ts` 的 `t.w/2 + grSh - 0.18`（不跟会扎在路肩中间）。
- **不要拿影像去"校准" `w`**：0.55 m/px 下 0.15m 标线只有 0.27px，52 个分段实测峰位复现率最高 31%，数不出车道数；影像只能测总宽（0.5m 级特征，±0.5m）。远端乡道用绿度判路幅会把裸土/场院算进去，量出 30–48m 的荒唐值。

### 6.3 几何与工具基元（`src/world/geom.ts` / `src/core/math.ts`）

新增任何网格，用这两组东西，不要直接 `new THREE.BufferGeometry()` 拼：

```ts
MeshBuilder      // vertex(x,y,z,u,v, nx,ny,nz) / quad(a,b,c,d) / tri(a,b,c) / attr(name, v) / build()
addRibbon(b, pts, elev, width, yOff, attrs, ?, ?, marks?)   // 沿折线铺带，miter 有限幅
addPolygon(b, poly, y, attrs)                               // 平铺多边形（路口核心）
addOffsetStrip(b, pts, elev, offset, width, height, attrs)  // 沿法向偏移铺条（人行道/护栏）
canvasTexture(draw, size, repeat)                           // 程序化贴图，anisotropy 4
```

```ts
clamp / damp / smoothstep / wrapAngle / rad / hash2(x,z) / RNG(seed)
```

`hash2` 是**确定性**的（同输入同输出，用于稳定随机分布）；`RNG` 是有状态的伪随机流。写"每次刷新都一样"的分布用 `hash2`，写"生一次就不变"的撒点用 `RNG(固定种子)`。

**`addRibbon` 的属性双写是硬要求**：每个采样点生成 2 个顶点，7 个属性（`aLanes / aOneWay / aKind / aBridge / aWidth / aLen / aMark`）必须写 **2 份**（函数里是 `for (let k = 0; k < 2; k++)`）。少写一份 → 属性数组长度只有顶点数一半 → 整条路车道线/桥隧标记错位甚至全丢。`addOffsetStrip` 内部复用它，`addPolygon` 是一顶点一属性。**新增任何顶点属性时，两处都要跟着检查。**

---

## 7. 地形

`Terrain` 是**多分辨率瓦片集**：近景由 20m 底网 + 5m 城区块 + 1m 重点块叠成，远景一张粗网。

| | 近景 | 远景 |
| --- | --- | --- |
| 尺寸 | `nearSize` 2800（low 2400 / high 3200） | 整图 384×432 |
| 网格步长 | 20m 底网；端州/鼎湖 5m；牌坊/大冲/隧道洞口与明挖洞身两侧 1m | 约 189.4m × 240.5m |
| 对齐 | 所有块按 20m DEM 节点对齐（`x0 = minX + k×20`） | — |
| 跟随 | 玩家移动 > 160m 重建；5m 只做玩家周围 800m，1m 只做 600m | 用片元 `discard` 在近景矩形内挖洞（`uNearCutCenter/uNearCutHalf`，§15 坑 18） |

`Terrain.nearTiles` 是 `TerrainTile[]`，每块带 `step/x0/z0/nx/nz/hs/mesh`。20m 底网在 5m/1m 覆盖处**不生成对应 quad**；5m 块在 1m 覆盖处同理；高精度块外沿有 2.6m 裙边盖 T 形接缝。**不同精度不混排进同一张规则栅格**，而是同一数据集下的分块瓦片；`heightAt()` 按“最高精度块优先”采样 `hs`，车辆贴地与画面同源。

### 7.1 离线分发包（`public/data/terrain`）

**这是可直接分发的数据，不是运行时才生成的“伪瓦片”。** 20m 全图层沿用 `public/data/dem.bin`，5m/1m 由构建期烘焙落盘：

```
public/data/terrain/
  manifest.json           版本/格式/20m base 指针 + 313 条瓦片索引
  5m/5m_<x0>_<z0>.bin     202 块，端州/鼎湖，按 600m 切块
  1m/1m_<x0>_<z0>.bin     111 块，牌坊/大冲/隧道洞口与明挖洞身，按 300m 切块
```

- 当前实测（2026-12-05 重烘）：**313 块 / 11.64 MiB**（含 manifest 11.74 MiB）；加 `dem.bin` 36.06 MiB，离线地形总包约 **47.8 MiB（50.1 MB）**。不要凭 1m 块数 × 300×300 估大小，很多块是 20–160m 的洞口/边条。
- 格式固定 `int16-le`，`heightScale 0.1`、`heightOffset 0`；采样数是 `(nx+1)*(nz+1)`，按行优先。manifest 的 `base` 指向 `../dem.bin`，不要另拷一份 20m 数据。
- `TerrainTileSet.load()` 在首屏**并发 8 路全量读取**所有块并解码成 `Float32Array`（运行内存约两倍于磁盘）。`Terrain.loadTileSet()` 在路网之后、`setRoads()` 之前 await，保证首帧就近块用离线高度。
- **任意一块缺失/字节数不符，整套 tileset throw，Terrain 自动回退运行时生成**（`console.warn` 会打印具体文件）。所以发布前必须核对 `manifest.tiles.length` 与实际 `.bin` 数量、每条 `bytes`。
- 烘焙命令：`npm run bake:terrain`（`tools/bake-terrain.cjs` 复用 5173 上已有的 dev server，没有才自起一个、烘焙完自动关；Puppeteer 调 `terrain.exportTileSet()`，先写 `F:\terrain-bake-tmp`，完整后再整体 rename）。**改了路网几何、隧道 `portal/coverTop`、`flattenRoundabouts`、`relaxRoadCutSlopes`、`roadTopNear`、`carveTunnelOpenings` 或 `allBakeZones` 后必须重跑**；只改运行时材质/颜色不用重跑。
- `allBakeZones()` 先按 20m 对齐、`mergeZones` 合并重叠区、再 `splitZone` 切块；5m 600m / 1m 300m。**不要绕过 merge 直接 split**：分离式隧道两幅的洞口矩形常常重叠 1–20m，不合并就会生成同名文件（历史故障：549 条 manifest 只有 524 个唯一文件）。
- **隧道洞口回填不能压到另一幅车行道**：`carveTunnelOpenings().restoreOutside()` 只跳过 `hit.tunnel`、本 token、以及 `trenchNearCut` 里的下沉引道；**不能退回到 `hit.onRoad` 全跳过**。后者会把洞口附近的新园六街/罗隐路也跳过，1m 瓦片留下几十米宽低槽，视觉上就是地面塌陷（鼎湖山牌坊前隧道 2026-12-04 实测）。

近景建块顺序不能反：

1. `nodeHeight()` = `groundAt - 0.03`，再按 `roadTop` 20m 节点压低：**路基格点用自己的格点值 `roadTopAt()`**（取 3×3 最小值会把盘山路上下两幅压到同高，上面那幅悬空），非路基格点用 `roadTopNear()` —— 12m 内压到路面，再往外按 **1:0.8** 允许抬升（早期直接取 3×3 最小值 = 60m×60m 全压平，坡地上就是几十米竖直崖壁，2026-12-04 修）
2. `markTrenchNearCut()` 先标出洞口 220m 内的下沉引道；`buildRoadTop()` 跳过这些 token（以及桥/隧道），否则 3×3 会把洞口压成 60m 宽低槽
3. `buildRoadTop()` 把**实际路基标高**（已平滑的 `t.elev`）写到 20m 节点栅格：路基节点直接压到 `roadTop`，相邻节点只挖不填 → 三角面自然形成路堤/路堑边坡
4. `flattenRoundabouts()` 把环岛削成低于路面 0.28m 的平台，外扩 14m smoothstep 接回
5. `relaxRoadCutSlopes()` 把切方一侧的崖壁削成 1:1 坡（只削不填、路基格点不动、80m 掩膜）；必须在 `carveTunnelOpenings` **之前**，洞口断面是设计形状
6. `carveTunnelOpenings()` 只挖敞开引道和洞口；明挖 `cut` **洞口开挖半径只到 `w/2+0.6`（挡墙在 `w/2+1.15`）**，并在墙外 `w/2+1.25` 起把地形抬回原地形下 0.25m，防止墙脚黑槽。下沉引道用 `w/2+0.6` 窄半径单独 `lower()`，**墙外回填只跳过 `hit.tunnel` / 本 token / `trenchNearCut`，不能退回 `sample().onRoad` 全跳过**：后者会把新园六街等地面道路也跳过，留下大坑（§7.1）。
7. `updateTunnelMask()` 写 1024² DataTexture，片元里 `discard` 掉洞顶以下的地形；明挖 `cut` 两端各退 2m 并把半径在 12m 内渐收
8. `addTileSkirt()` 给 5m/1m 块外沿加 2.6m 裙边

远景额外做 `clearRoadPokes()`：逐条地面道路采样，凡三角插值高于路面就把该三角三顶点整体下压（MARGIN 0.9m）。

`colorAt()` 三档配色：城区（h<80 且落在 3 个 URBAN 锚点内）灰 / h>120 深绿 / 其余草绿；坡度 > 0.5 往岩灰插值。颜色按 20m DEM 节点索引缓存（上限 40 万条后整体清空；1m 顶点共享同一格颜色）。

**高程查询统一走 `Terrain.heightAt()`（玩家看到的地形），不要自己插值；远景/加载前才退回 `Geo.heightAt()`。**

### 7.2 DEM 是混合底图，重建必须用 SRTM 原始备份

`public/data/dem.bin` 不是单一 DEM，而是 **FABDEM 地面 + SRTM 堤顶 + OSM 水面** 的四区融合结果（`dem.json source` 字段可证）。重建链路：

```bash
node tools/build-dem-hybrid.mjs   # 产物在 outputs/dem-hybrid/，不直接写 dem.bin
node tools/apply-dem-hybrid.mjs   # 把融合窗口（i=29,j=44, 3573×5098）盖进 public/data/dem.bin
npm run bake:roads && npm run bake:terrain && npm run bake:props
```

三个必须知道的点：

1. **`build-dem-hybrid.mjs` 的 SRTM 源必须读 `archive/backups/dem-swap-20261203/dem-srtm-original.bin`**。`public/data/dem.bin` 在 12-03 已被混合结果覆盖，拿它当 SRTM 用等于把已经削平的 FABDEM 地面再写一遍，堤顶永远补不回来（2026-12-04 实测）。
2. **`LEVEES` 必须同时包含端州/高要 10 条和鼎湖 5 条**。鼎湖：沿江路 12725（坑口）/ 15482（广利）/ 12887（永安）、堤坝路 7734（沙浦）、黄布沙堤围巷 14024。漏掉任何一条，该段就直接吃 FABDEM，6~10m 宽的堤顶在 20m 栅格里被压成缓坡（永安/广利实测堤顶低 2.1~2.6m，2026-12-03 的回归就是漏了这 5 条）。
3. 写堤是 `if (top > h[idx]) h[idx] = top`（**只抬不压**）。对 FABDEM 已经高于 SRTM 脊的段（沙浦堤坝路）不会降回去，这是故意的；想压低必须另写规则，不要直接改成赋值。

改完 DEM 必须按顺序重烘：`bake:roads`（路面纵断面跟 DEM 重拟合）→ `bake:terrain`（5m/1m 瓦片）→ `bake:props`（护栏按 `fill` 判定，填方变了护栏就变）。

---

## 8. 建筑 / 自然 / 铁路 / 道具

### 8.1 `Buildings`

- **`RENDER_BUILDINGS` 现在为 `true`**（2026-12-03 打开）。关闭时 OSM 楼和程序化补建都不生成、不渲染、不参与碰撞，城区就是一片空地；单栋楼只是 12 面的盒子，实测开启后三角面只多 5 万级，代价可以忽略。
- 3 套共享材质：`wallMat`（facade map + emissiveMap）、`shopMat`（橱窗）、`roofMat`。
- 每栋：`base = 最低角点 - 0.7`，`top = 中心高程 + b.h`，`wallBase = base + bandH`（2.2–4.4m 高的底层商铺带）。
- 几何按分块懒生成（`buildChunk(rect)`），`castShadow = false`。
- 碰撞：`collide(x, z, r)` → 返回推出向量，网格 `cell = 60`，多边形逐边最近点。
- `setNight(k)`：`wallMat.emissiveIntensity = 0.04 + k×0.86`，`shopMat = 0.08 + k×1.05`。
- `infillCityCores()`：6 个锚点（四会东城 33800,-31050 / 四会大沙 25000,-25800 / 高要南岸 -5100,3300 / 高要金利 4900,21300 / 高要白土 11200,9600 / 鼎湖坑口 7200,-11600），沿街每 16m 左右各一栋，`off = r.w/2 + 4.5 + max(bw,bd)/2 + h*3`（最后一项是按楼高退让，别删），`wallBase: base` 无商铺带。每锚点 cap 2400 栋，`taken` 用 45m 网格去重。**改建筑密度先看这里，不是改 OSM。**

### 8.2 `Nature`

- 绿地/山林多边形按 `land[].k` 上色（k ≤ 2 建成区跳过，交给地形）。
- 水面是 `ShaderMaterial`：正弦波法线 + Fresnel + 高光 + 雾。
- **水面高度一律取 `this.geo.levelForArea(pts, holes)`，不要在 `Nature` 里再写一套采样**（算法与消费方见 §2.1）。整片水体是**一个统一高度**的平面，不逐顶点取地形。
- 水面在 `World.setTime()` 里按 day / dusk / night 换 `uSky` / `uDeep` / `uSun` / `uSunColor`；白天是偏蓝的江色，别只改一个 uniform。
- 行道树：`primary/secondary/tertiary`，间距 34m，两侧偏移 `w/2 + 4.2`；绿地内按面积撒点（k=3 每 2500m² 一棵，k=6 每 4000m² 一棵）。
- 过滤：路面上（dist < 3.2）、建筑 2.2m 内、水里、坡度 > 0.9 都不种。**总数上限 4200**。
- 2 个 `InstancedMesh`（树干 / 树冠），`castShadow = false`。

### 8.3 `Rail`

- 独立类，**不进 `RoadNetwork`**，玩家不可驶入。
- 道砟带宽 7.4m（`kind = 3`），双轨在 `±0.7175m`、宽 0.14m（`kind = 4`）—— 直接复用路面 shader。
- 桥：`elev = max(base, 跨水 waterLevel+12 / 跨陆 maxH+7.5)`，端部 35m 坡道过渡，桥墩间距 28m。
- 隧道：`elev = max(minH, h - 6)`。
- 接触网杆 44m 一根，2 个 `InstancedMesh`。
- `r.k === 'waterway'` 的记录**完全跳过**（河只在地图上画）。

### 8.4 `Props`

| 物件 | 生成规则 | 实例化 |
| --- | --- | --- |
| 路灯 | primary/secondary 34m、tertiary 44m，偏移 `w/2 + 1.4`，杆高 9.2m | 1 个 InstancedMesh（杆+臂+头合并 geometry） |
| 护栏 | 桥（d>25）+ motorway/trunk，桥上 3 道 | 合并 Mesh |
| 桥墩 | `b \|\| fill > 6 且 d > 120`，桥 58m / 高架 90m 一根，`h < 2.0` 跳过，墩位落在下层车行道上整根跳过 | 合并 Mesh |
| 桥台 | `b && d ≥ 8`，两端各一堵 `w+1.0 × 1.8` 挡墙，`h < 1.5` 不画 | 合并 Mesh（与桥墩同一 geometry） |
| 隧道内衬/顶棚/顶板/门脸/门牌/覆土 | 按 `tunnelKind` 分支 | 合并 Mesh + 门牌逐块 Plane |
| 隧道灯带 | 双排、4.2m 长，按 18m 分段各一排（`s % 12 < 18` 恒真，原意是 12m） | 1 个 InstancedMesh（**不用 PointLight**） |
| 环岛草岛/路缘/灌木 | 半径 `r - w/2` | 独立 Mesh + 1 个灌木 InstancedMesh |

**没有信号灯、没有锥桶、没有行人、没有非机动车。** 信号灯的灯杆、灯头、实例化、位置计算和更新方法已全部从 `Props` 删除；不要按旧文档恢复。

**灯杆与护栏都按 1200m 网格分块**（`LIGHT_CELL` / `LIGHT_RANGE`，`Props.updateStream(px,pz)` 每帧按距离开关）。全图一次画完是 101,419 根灯 + 15,506 段护栏，实测 10,846,709 面 → 分块后 1,778,611 面，同一机位 FPS 20 → 35（Intel Iris Xe，1600×900）。新增全图实例化物件必须同样分块，不要再往 `group` 里塞一个合并 Mesh。

路灯判定有个坑：`roads.sample()` 的半宽容差是 `half + 1.8`，而灯位偏移只有 `half + 1.4`，所以**不能**用 `if (sample(x, z).onRoad) continue` —— 那会把全图每一根灯杆都跳过（2026-12-03 实测 `lights 0`）。只跳过“压到别的 token 上”的点（`hit.token !== t`）；桥上灯杆的 y 必须用 `hit.y`，用 `geo.heightAt` 会把 9.2m 灯杆埋进谷底。

### 8.5 桥/高架的真实净高（2026-12-03）

`alignment.ts` 的 `fitBridge` 里，陆上点的约束不再是「地面 + 0.25」：

```
targetClear = 5.0（motorway/trunk）/ 4.5（primary|secondary）/ 3.5（其余）
climbCap    = 0.85 × spec.maxGrade × (t.d / 2) × 1.2
minLand     = min(targetClear, max(0.9, climbCap))
```

- **只对旱桥生效**：`opt.water` 里有任何一个水面点，陆上点仍用 `0.25`，控制净高交给水面。否则跨河桥会被陆上净高整体抬高一整层（端州四路实测 9→13m）。
- 为什么要 `climbCap`：桥长不够时按限坡根本爬不到规范净高，硬顶的结果是桥台/引道接缝两处断崖。折下来的剩余量写进 `BridgeFit.short`，日志里那句「净空受桥长限制，仍差 xm」就是它。**`<40m` 的桥按涵洞看，`fill` 中位仍在 0.1m 是预期，不是 bug。**
- 引道抬升上限仍是 `Math.min(6, lift)`：引道链普遍只有 100~300m，放大到 30m 试过，断崖从 1 处变 2 处。
- 现状（493km 桥）：`fill` p50 2.0m、p90 16.4m；`>6m` 394km，`<3m` 只剩 55km，其中 25km 是 40m 以下的涵洞级。
- 高架（无 `bridge` 标签但 `fill > 6` 且 `d > 120` 的机动车道）走同一套桥墩/桥台，`Props` 里 `viaduct` 分支，阈值别再调回 10。
- **桥头短引道**（8–90m、纵坡超过 `max(4.5%, 0.9×maxGrade)`、另一端是桥）由 `relieveBridgeApproachGrades()` 把上游路口整体抬高（单点 ≤2.2m），沿引道全长渐收、桥头端不动，沿相交道路按 120m 渐收。它只改**地面引道**，不碰桥面净空；大冲东进大道辅路的 42.6m/6.4% 段因此降到约 2.5%。该 pass 只做一次，静态 bake 里已经包含；改完必须重跑 `npm run bake:roads`。
- **平行桥面找平**（2026-12-03）：`alignParallelBridgeDecks()` 在 `buildCorridors()` 之后跑，把同名/同宽/同层的平行单行桥按 9 点采样互相对齐，**只抬高较低的一条**，抬升量本身做 8% 限坡（`canGrade` 只校验“新增坡度”，不拿既有陡坡否决整对），桥端抬升量按**坐标**传给相邻地面引道（和 `weldBridgeEnds` 同一归并方式，不能用 OSM 节点 id）。大冲东进大道 8930/8932 从 2.62m 中位差降到 **0.24m**，7548/10118 地面双幅降到 **0.65m**。改完同样必须重跑 `bake:roads`，并补 `bake:props`。

### 8.6 隧道分类、洞口与地形（2026-12-03）

**分类**（`RoadNetwork.fitTunnelRuns`，25m 等距地面重采样 `sr[]/gg[]`）：

- 分类只看等距剖面，**不能拿几何点**：广佛肇 4.2km 的 way 只有 5 个点，其中 3890m 无节点，按几何点采样会让 `relief=0`，山岭隧道被判成明挖、洞身压到全线最低地面以下 60m（洞口变 50m 深的天坑，桥面与洞口差 73.7m）。
- `relief ≥ 13 且 d ≥ 130` → `mountain`；否则 `cut`；`d < 55 且 relief < 5` → 不是隧道。
- `mountain` 洞口标高：`portalArm()` 只按「同坐标 12m 内 + 方向连续」找对接臂，**不再用 `|arm - 地形| <= 10m` 拒绝桥面**；`mountainPortalHeights()` 直接把洞门钉到臂端，两洞高差超过 `0.028 × d` 时先压低较高一侧的桥/引道、再抬高较低一侧（桥/引道线性过渡，隧道端 smoothstep）。二广高速 37/1202 的桥面比洞口地形高 15~21m，旧 10m 规则会拒绝真实桥面、再把洞门按到地形上，形成洞口陡坡；现在桥端（3124/39/1205/1201）会被压到洞门标高，洞内实测最大坡 2.4~2.8%。
- **短山岭隧道不能用「洞门抬到桥面」硬顶**：37/1202 这类 203~283m 的浅埋隧道，洞门抬到 56m 后洞身会悬在地面以上，`fitTunnel.minCover < 0.6`。此时先按 **6%** 桥/引道限坡（长度 90%）把对接臂拉回洞口地形、重新分摊并重拟合；只有拉完仍无覆土才降级 `cut`。**不要直接 `kind='cut'`**——那会把桥留在 56m、隧道压到 38m，错台比原来更大。
- `weldTunnelPortals()` 在 `finalizeProfiles(true)` 之后、`buildSurface()` 之前做最后一轮洞门—对接臂焊接，只处理 `mountain`，且只在 fresh build 执行；热启动直接复用 bake，不能每次启动重焊。改这段后必须重跑 `npm run bake:roads`（bake 备份已移到 `archive/`，不能再放 `public/`，否则 Vite copyDir 会 EBADF）。
- `cut` 两道护栏：`min(两端地面) - (洞顶) > 12` 或 `d > 900` → 不按隧道修；**另一道是「全段埋在土里 ≥0.6m 的断面不足 60%」→ 同样不按隧道修**（二广高速那几段 283m 的「隧道」洞顶一直露在地面上，画出来就是两口搁在谷底的水泥箱）。

**地形**（`Terrain.carveTunnelOpenings` / `updateTunnelMask`）：

- 洞口槽 `lower()` 有 `step*blendMul` 的 smoothstep 过渡（明挖 2 格、山岭 1.1 格）和限深 `ground - (净空+12)`。旧写法是硬 `min`、无过渡，20m 网格上只圈住一两个节点 → 一圈 20m 见方的竖直台阶，边界外那个节点立成 50m 高的针。
- **山岭隧道只挖洞口 12m**（`half = w/2 + 2.6`）。旧写法 26m 长 + 53m 半径（≈106m 宽的大平台）会把山脚整片削平，洞口外一片平地、衬砌箱体悬在平地上方。
- **隧道遮罩只遮洞身内部**：山岭 `[portalA+30, portalB-30]`、明挖 `[portalA, portalB]`，`rad = w/2 + 3.0`（明挖 5.5）。遮罩是「世界 y < 洞顶就 discard」，遮到洞口那一段就会把山坡沿洞顶水平削平，露出一块屋顶高的平台（就是用户看到的「悬空灰板」）。

**洞门**（`Props.buildTunnels`）：

- 洞门**分两类**：山岭隧道用**半椭圆拱圈**（20 段）：`spring = elev + clamp(净空*0.42, 1.9, 2.5)`、`arcA = w/2+0.4`、`arcB = max(1.4, 洞顶+0.35-spring)`；环厚 0.85、进深 1.7，含正面环带 / 拱腹 / 外弧面 / 石材压边 / 拱脚门柱 / 拱顶石檐 / 名牌（`crown+0.78`）。明挖/下沉箱涵用**矩形门洞**（两柱 + 顶梁，内缘与洞内平顶、侧墙对齐），不要套半圆拱；**明挖隧道不是城门**。

**明洞断面**（`gallery()` / `headWall()` / `footOf()` / `face()`，2026-12-03）：

- 只对 `mountain` 建，两端各一段：`gallery(a, gA, -1)` / `gallery(gB, b, 1)`，`gA/gB = exposedEnd()` 找「洞顶刚被地面埋住」的里程。埋进山体以后整段跳过（`prev.top < prev.ground-1.2 && cur.top < cur.ground-1.2`），否则会在坡面上摊出几十米长的绿色台子。
- 断面：`capHalf = half+1.05`（必须宽出拱圈外缘 0.85，土才盖得住墙）、`coverUp = 1.15`（顶板 0.4 + 土层 0.75，洞口上方留一道草皮）、`slopeK = 1.2`（1:1.2）。每 3m 一段做四件事：两侧管身墙（墙底 `min(e-0.35, ground-1.0)`，箱体不悬空）、暗色顶棚（`e+clearance-0.02`）、混凝土顶板（`addBox(capHalf*2+0.2, 0.4, seg)`，朝向 `Math.atan2(-cur.nz, -cur.nx)`）、覆土四条带（左坡→顶左→顶中→顶右→右坡，**显式十点**，不要索引表）。坡脚裙边落到 `min(坡脚-1.6, ground-0.4)`，落差大的地方也不露悬空板边。
- **断面宽度只算一次**（洞口那一格），整段同一个棱柱。逐段各自求坡脚时，边线会在「地面刚高过洞顶」的那一格突然收进来，覆土侧坡就变成一片悬空的三角帆。**洞口 9m 内坡脚从墙宽渐放到全宽**（`flare()`），相当于翼墙张开；否则端墙外侧会突然立起一片齐平的绿墙（10073 双幅洞口那块绿板）。
- `footOf()` 横向最多 8m：地形网格 20m，放开到 20m 会把端墙摊成一片平缓斜板（两片「绿翼」）。
- `headWall()` 端墙外轮廓 = 覆土断面本身（上窄下宽，`xAt()` 与坡面共用 `slopeK`）：宽 `W0 = capHalf+3.2`、顶 `spring+holeB+0.5`、底 `min(三处 ground, e-0.3)-0.8`；从拱心做扇形 20 段连到外轮廓，起拱线以下补两条墙腿。**不要做成大矩形**（那会变成一堵深色大框），也不要让墙宽跟到 24m 坡脚。
- 棱柱两端都要收口：埋没端补一块端面（上半 + 坡脚到路基以下），否则地形一凹就能看见顶板断面（长明洞远端那道黑三角）。
- **端墙材质必须给自发光**：朝北的 `MeshStandardMaterial` 只剩环境光，纯 Standard 会黑成一堵剪影（现为 `color 0x8a8880 / emissive 0x5a5850 / 0.85`）。
- 衬砌（`aIn..bIn`，18m 步长，侧墙 + 暗色顶棚）**从明洞段末尾直接接上**（`aIn = max(gA, a+1.7)`），中间不留裸洞；暗埋段**不画混凝土顶板**（头顶是岩体，一露出来就是两块灰板），顶板只属于明洞段。`buriedFrom()` 读的是 `geo.groundAt`（挖之前的地形场），所以必须再用 30m guards 兜住被路堑切掉的那段。
- 翼墙只给 `shallow`；`cut` 洞口外已经有连续挡墙，再补 8m 翼墙会在驾驶视角里横切车道。

---

## 9. 车辆 / 相机 / 输入 / 音频

### 9.1 `Vehicle`（`src/vehicle/Vehicle.ts`）

```
mass 1580kg   a 1.32   b 1.46   L 2.78   track 1.62   hCG 0.52   wheelR 0.34
Iz 2450（m·k²，k≈1.245——不是 m(L²+track²)/12 的 1363）   maxSteer 34°   Cf 78000   Cr 86000
gears [3.62, 2.08, 1.42, 1.02, 0.8, 0.65]   finalDrive 3.85
侧向加速度上限 7.8 m/s²   |u| 上限 58 m/s（208.8 km/h）
```

- **每帧 4 次 `roads.sample()`**：FL / FR / RL / RR 四角各带自己的 `yHint`，不是旧的"前后轴 + 左右轮 + 中心"五连采。`pitch/roll` 由四角高差反算，`wheelComp[4]` 是每轮悬挂补偿（±0.08，damp 14），直接传给 `CarModel.update()` 做轮位升降——车身俯仰/侧倾只动 `model.body`，车轮永远贴地。
- **转向是速度敏感的**：`gripAngle = atan(L × 7.8 / max(9, u²))`，`highSpeedTrim = 1/(1 + max(0, u−6) × 0.022)`，`maxAngle = min(34°, gripAngle × trim)`。高速只有 1~2°，键盘按满也不会瞬间横摆。输入先做 `sign(i)·|i|^1.25`，再用 `moveTowards`（2.8/(1+u×0.08) rad/s）逼近。
- 轮胎侧向力 `Fy = −Fmax · tanh(C·α/Fmax)`（FmaxF = mu·max(360, Fzf)，FmaxR 同理），不是硬 clamp；`rDot = (a·Fyf·cosδ − b·Fyr)/Iz − r×0.12`。
- `bodyRoll` 目标 `+ay × 0.0075`（**右转 ay > 0 → 右侧抬起**，旧代码 `-ay` 是反的）；`bodyPitch = +ax × 0.0045`；`bodyHeave = −|ax| × 0.00018`。
- 碰撞用 3 个圆：中心 r=1.0、前 1.5m r=0.75、后 1.5m r=0.75，调 `buildings.collide`。撞上时 `u ×= 0.28`，`v ×= 0.5`。
- `onImpact(severity)` / `onWater()` 回调由 `main.ts` 挂。
- `setWet(v)` 由雨的开关驱动（`uWet 0.85`），湿滑 `mu × 0.82`，手刹后轮 `× 0.55`。
- 自动换挡：升挡 rpm > 5950，降挡 rpm < 1750（重踩 1150）。

### 9.2 `CameraRig`

| 模式 | 位置 | FOV |
| --- | --- | --- |
| `chase` | 车后 6.2m（滚轮 4.4–13，步进 0.6）、高 2.35m | `56 + min(10, speed × 0.12)` |
| `hood` | 车头前 0.15m、高 1.18m | `70 + min(8, speed × 0.08)` |
| `cinematic` | 半径 11m 环绕，7 秒换角 | 46 |

**动态 FOV 已经实现了**，不要再"新增"。隧道内（`v.token?.u`）相机固定 `v.y + 3.0` 抬升，不能按地表抬（地表在洞顶之上）。鼠标拖拽 `orbit -= dx × 0.005`，2.2 秒无操作且 speed > 8 时 damp 回正。

### 9.3 `CarModel`

**不是盒子拼的**（旧文档已过时）。1:1 车模，尺寸与 `Vehicle` 硬对齐：

```
LENGTH 4.62   WIDTH 1.84   HEIGHT 1.45   WHEELBASE 2.78   TRACK 1.62   WHEEL_R 0.34
FRONT_AXLE_Z −1.32   REAR_AXLE_Z +1.46
```

- **车身是一整张连续曲面**：`bodyProfile(z)` 给出「左门槛 → 左侧围 → 左肩 1/4 圆角 → 引擎盖/后备箱（带 crown）→ 右肩 → 右侧围 → 右门槛」的 U 形剖面，`bodySkin()` 沿 z 放样成一张网格；肩部圆角 R≈0.045–0.055，法线连续。**别再拆回"侧围 + 顶面"两块**——接缝在白色车漆下会直接露出来。车头/车尾端面 `endCap()` 用同一张剖面做扇形封面，并共用下方的收腰（`tuck`：保险杠两角向内收 10%），边缘才严丝合缝。
- **座舱是 12 点环放样**（`cabinRing`），`bandIsGlass` 把 12 条环带分成玻璃/漆面：0/11 顶带（前风挡·车顶·后风挡）、1/10 C 柱三角窗、2/9 窗框、3/4/7/8 侧窗、5/6 底边；B 柱漆面由 `BP_A..BP_B` 控制，前风挡两侧按 0.94 收窄让出 A 柱，玻璃上沿挂 `dripTrim()` 黑色饰条。
- 层级：`group → body(y=0.5) → inner(y=−0.5)`；车轮是 `group` 的兄弟节点，`wheelRoot`（定位 + 前轮 `rotation.y`）→ `spin`（滚动 `rotation.x`）。**转向与滚动必须分两个 Group**，否则 Euler 'XYZ' 下转向时滚动轴不跟轮子走，轮子会"斜着晃"。
- 滚动符号：前进（+u）时 `wheelSpin -= u / 0.34 × dt`（绕 +X 为正会让轮顶向 +z，也就是倒转）。
- 前轮转角带 Ackermann：内侧轮 `atan(L/(R−track/2))`、外侧轮 `atan(L/(R+track/2))`，`ackermann = false` 可关（调试台有开关）。
- 轮辋是"外圈唇 + 5 辐 + 轮毂 + 刹车盘"，辐条之间要露刹车盘；不要做成一张实心圆盘（远看像轮毂盖）。
- `merge()` 用局部 `idx` 数组，**不要**改回模块级累加器（多实例会串 index）。
- `measure()` 会先把车身姿态/转向/滚动临时归零再量 AABB 并还原——否则旋转会让 AABB 膨胀，4.62m 的车长会量成 4.7~4.9m。

**车身规格（`CarSpec`）**：`CarModel` 不再写死一套尺寸，构造时 `applySpec()` 把规格写进模块级变量（`ZF/ZR/HW/ROCKER/BELT_Y/ROOF_Y/ARCH_R/CAB_*/CROWN/TAPER/BULGE/SAIL/…`），所有曲面函数都读它们。现有两套：

| | 轿车 `SEDAN` | SUV `SUV` |
| --- | --- | --- |
| 长×宽×高 | 4.62 × 1.84 × 1.45 | 4.70 × 1.89 × 1.68 |
| 轴距 / 轮距 | 2.78 / 1.62 | **2.78 / 1.62（同平台，物理不用改）** |
| 轮胎 | Ø0.68（r 0.34） | Ø0.71（r 0.355） |
| 门槛 / 腰线 / 车顶 | 0.155 / 0.995 / 1.43 | 0.21 / **1.155** / 1.622 |
| 轮拱开口 | 0.362 | 0.398 |
| 座舱 | -0.7 → 1.52 | -0.92 → 2.28（尾门近垂直） |
| SUV 专属 | — | 车顶行李架、黑色轮眉/侧裙包围、格栅镀铬框、银色下护板 |

**座舱底边跟着 `yTopAt(z)` 走**（`yB = min(BELT_Y, yTopAt(z)) - 0.012`），所以 SUV 的后风挡能落到尾门上沿，不会浮在"后备箱"上方；轿车也因此更贴合。

材质：车漆 `MeshPhysicalMaterial`（clearcoat 1 / roughness 0.3 / envMapIntensity 1.45），玻璃 `envMapIntensity 2.2`——0 金属度的白漆全靠清漆层和环境反射，别退回 `MeshStandardMaterial`。切换：`new CarModel(color, SUV)`（调试台默认白 `0xeef1f4`）；`?body=suv` 或底部「轿车 / SUV」按钮会重建车模、尺寸线与视角并同步 URL。
### 9.3.1 车辆调试台（`car.html` + `src/car.ts`）

- 独立 Vite 入口（`vite.config.ts` 的 `build.rollupOptions.input.car`），**不加载 `world.json` / DEM**，2 秒内打开；主菜单右下角"车辆调试台"新窗口打开。
- 场景是摄影棚：`RoomEnvironment` + PMREM 环境贴图（金属漆/镀铬没有 env 会发黑，只有调试台加，主游戏不要加，性能与风格都不合适）。
- 左侧实测面板：车长/宽/高/含镜/轴距/轮距/轮胎直径/最低离地 + 5 条一致性 checks + 四轮触地值（`tireDiameter()` / `wheelGround(i)`，都不受滚动角影响）。
- 右侧滑块：前轮转向 ±34°、车轮滚动 −30~120 km/h、车身侧倾 ±4°、俯仰 ±3°、升降 ±6cm，以及 Ackermann / 自动旋转 / 网格 / 尺寸线 / 参照物 / 线框 / 阴影 / 玻璃开关。
- 所有状态写进 URL（`view/steer/spin/roll/pitch/lift/ackermann/auto/grid/dims/refs/wire/shadow/glass/ui`），"复制调试链接"可把当前姿态原样发给别人。
- `window.__car` 暴露 `state / model / scene / camera / setView / readout`，`.qa/car-stage.cjs`、`.qa/car-probe.cjs` 直接驱动它做回归。

### 9.4 `Input` / `Audio`

- `Input`：`keys` / `pressed` / `mouseDX` / `mouseDY` / `wheel` / `dragging`，**没有手柄、没有触摸**。`endFrame()` 每帧清 `pressed` 和鼠标增量。
- `AudioEngine`：WebAudio 程序化合成。2 个振荡器（sawtooth + square）→ lowpass → gain；风噪是白噪声 buffer → bandpass。**没有轮胎声、碰撞声、环境声。** `horn()` 是 410/520Hz 双频。

---

## 10. 规则

### 10.1 `Rules`

```ts
SPEEDING       3 分 200     SPEEDING_HIGH  6 分 1000
WRONG_WAY      3 分 200     FOOTWAY        2 分 200
COLLISION      1 分 500     NO_YIELD       3 分 100     // ← 定义了但从未触发，死规则
```

实际生效 **5 类**。判定细节：

| 违章 | 触发条件 | 冷却 |
| --- | --- | --- |
| 超速 | `kmh > limit × 1.1 + 4` 且持续 1.4s；`kmh > limit × 1.5` 升级为严重超速 | 6s |
| 逆行 | `token.o === 1 && kmh > 8 && token.d > 20`，且航向差 `> 2.5 rad`（143°）持续 1.2s | 8s |
| 占人行道 | 所在 token 类型是 `footway/pedestrian/path/steps/cycleway` 且 `kmh > 12` | 10s |

- **「占人行道」是按道路类型判的，不是按空间位置判的**。车压上人行道砖但仍在机动车 token 上，不会触发。
- `heat = min(5, heat + 0.7)`，每秒衰减 0.012，`wanted = min(5, round(heat))` → HUD 5 颗星。
- `cooled()` **调用即写入时间戳**，必须用 `if (!this.cooled(code, sec))` 的写法。

### 10.2 车流

**没有 AI 车流。** `src/sim/Traffic.ts` 已删除，场景里只有玩家一辆车；小地图不再画 AI 车圆点，`UI.attach()` 只接收 `vehicle` 和 `map`。

---

## 11. UI 与地图

### 11.1 `UI` / `Settings`

```ts
{ quality: 'low'|'medium'|'high', shadows: boolean, rain: boolean,
  time: 'dusk'|'day'|'night', volume: number, steer: number,
  mapRotate: boolean, mapTheme: 'dark'|'light' }
默认：medium / true / false / **'day'** / 55 / 100 / true / 'dark'
```

存档 key `realdrive.settings.v1`（只存设置，**没有存档/进度**）。`steer` 是转向灵敏度百分比（`settings.steer / 100` 乘到输入上），历史档里 `< 40` 会被迁移成 100。

`applySettings()` 的落点：`pixelRatio`（low 0.72 / medium min(1,dpr) / high min(1.5,dpr)）、`shadowMap.enabled` + `sky.sun.castShadow`、`terrain.setQuality`、`world.setTime`、`uWet 0.85|0`、`rain.setVisible`、`vehicle.setWet`、`traffic.setCount(16|26|30)`、`audio.setVolume`。

HUD 刷新 **0.06s（≈16.7Hz）**，小地图 **0.08s（12.5Hz）**。UI 里每帧用 `getElementById` 取 10+ 个节点 —— 这是**现有实现**，别照着学，新代码请缓存引用。

**DOM 在 `index.html` 里，不在 TS 里。** 新增面板 / HUD 字段必须同时改两处：`index.html` 加元素 + `UI.ts` 的 `$('id')` 引用，漏一处就会在运行时 `null.classList` 崩（`$()` 用了非空断言 `!`，编译期查不出来）。

### 11.2 `MapRenderer`（`src/ui/Minimap.ts`）

三块画布，同一套 `renderWorld()`：

| 画布 | 形状 | 视角 | 缩放 |
| --- | --- | --- | --- |
| `bigmap`（大地图） | 矩形全屏 | 北向上 | `minK`–1.3 px/m（`minK = max(视口宽/全域宽, 视口高/全域高)`，1600×900 约 0.022） |
| `pause-map`（暂停） | 矩形，被左侧 `.pause-shell` 挤让 | 北向上 | 同上 |
| `minimap`（小地图） | **竖长圆角矩形 360×418**（CSS `width: clamp(160px,13.9vw,208px)` + `aspect-ratio: 360/418`，圆角 24px） | 车头向上（可关） | **随车速动态**：`0.6×(W/360) / (1 + min(80,speed)×0.012)`，0.14 系数平滑。静止时横向约 **600m**、车心到顶约 **418m** |

- 两套配色 `PALETTES.dark / light`，各 40+ 个颜色字段。
- 数据直接读 `Geo.world`（land / water / islands / buildings / rail / roads / districts），**不走 `RoadNetwork`**。改 `world.json` 后地图自动同步。
- **铁路 7 类样式**来自 `RAIL_STYLES`，类型取 `RailDef.t`（`high_speed / intercity / normal / service / light_rail / subway / tram`），由 `tools/build-map.mjs` 的 `railType()` 从 `railway` / `highspeed` / `usage` / `maxspeed` 推出来。**图例文案就是这套分类。**
- 道路 15 类样式，**每类都带 `minK`**（`ROAD_STYLES[k].minK`，单位 px/m）。`drawRoads()` 里 `if (style.minK && view.k < style.minK) continue;` —— 比例尺不够细时只画骨架（motorway/trunk/primary/secondary），放大到 ~1km 比例尺才出 residential/service，footway/path 要更近。**这是用户点名要的地图 LOD，别为了"看得全"把它去掉**（去掉后全图一次画 3.4 万条路，拖动掉到 3fps）。
  现行阈值：`footway/path/cycleway/track 0.14`、`steps 0.16`、`pedestrian 0.12`、`service 0.10`、`living_street/residential/unclassified 0.062`、`tertiary 0.034`、`secondary 0.013`、`primary/trunk/motorway 不设`。调高一档 = 更早出细路；调低 = 更早隐藏。**用户要的是"只有放大到一定程度才出细路"**，别往回降。
- 道路层还有第二道抽稀：`drawRoadLayer()` 里「屏幕 bbox 两个方向都 < 1.6px 的路直接跳过」+「相邻点不足 0.7px 丢点」。全图视图靠这两条把 3.4 万条压到可画的量，删掉立刻卡。
- 面要素（land / water / islands）走 `drawTerrain()`，其中「屏幕 bbox 都 < 1.6px（水面 2.4px）」直接跳过。**绝对不要把几千个多边形合并成一条 path 再 fill** —— Canvas2D 对超大自交路径的扫描线填充会退化，实测把 5272 片水面合一次后单次重绘 900ms+（逐片 fill 只要 15ms）。道路能合并是因为细描边，面不能。
- 地形晕渲 `drawRelief()` 每次按视口重算 DEM 法线，**采样步长按 k 分级**：`k<0.02 → 12px`、`k<0.08 → 7px`、否则 `4px`，拖动时再降到 `max(8, 2×)`。全图固定 4px 是 20.7ms，分级后 1ms，视觉无差（全图 1px≈127m）。半透明擦除沿用「1 次 heightAt/px + 邻格高差求法线」，别退回 5 次/px。
- 大地图/暂停图画布 **dpr 上限 1.5**（小地图 2）：`prepare()` 里按 `canvas.id` 区分。矢量图 1.5× 已足够锐，再往上只是多烧一倍填充。
- **全屏地图打开时 `main.ts` 跳过 `renderer.render()`**（`ui.bigMapOpen`）。地图是不透明覆盖层，暂停态以前每帧还在白画一整个 3D 场景，和地图重绘抢主线程。
- 手写地名 9 个（七星岩 / 鼎湖山 / 肇庆东站 / 四会城区 / 高要南岸 / 金利 / 大沙 / 贞山 / 西江），岛屿标签优先 4 个（砚洲岛 / 琴沙岛 / 沙洲岛 / 老鸦洲），路名标签上限 26 条。
- **重绘必须走 `requestAnimationFrame` 合并**：`redraw()` 只置 `pendingKind` + 排一帧 `redrawTick()`，拖动时一帧最多画一次。不要在任何事件里直接同步 `renderWorld()`（多点触控/滚轮连发会把主线程占死）。
- **小地图是竖长 1:1.16，不是正方形，也别再拉长**。`MINI_ANCHOR_Y = 0.6` 让车心落在 60% 高度，前方比后方多 50% 空间。上限就在这附近：车头向上时整张图跟着转，**矩形的短边会变成转向 90° 后的"前方"视野** —— 1:1.16 时只掉 14%（几乎无感），拉到 1:1.4 就掉 29%，转弯会明显感觉"视野一缩"。要做更长的竖向比例，必须同时给 `k` 加朝向补偿（`k×(1+Δ·|sin h|)`），否则别动。
- **小地图圆角只做一层**：`#minimap` 是 360×418 的 canvas，圆角由 CSS `.minimap-wrap` 负责（`border-radius` + `overflow:hidden`）。**不要在 canvas 里再画一次 `roundRect` 裁剪** —— 两个半径对不上，四角会露出双层圆角的缝。
- **指北针 `N` 沿内框那条线走矩形轨道**（`drawNorthMark(ctx, W, H, cx, cy, a)`，GTA 风格）。**用户明确要求这个形态，不要再改成"固定圆盘、N 在盘内小幅转"** —— 固定版更稳定，但用户原话是"改回 N 绕着圆环跑"。圆盘 `R = 17`、字 `16px`。
- 轨道是**射线与内框圆角矩形求交**，且**圆心就压在那条线上**（不是圆盘外沿切线——用户在这一点上反复纠正过两次）。直边段解 `x∈[pad, W-pad]` / `y∈[pad, H-pad]` 的矩形交点；交点落进角区域时改用该角的圆弧（半径 `rc`）求交，取 `t = -b + √disc` 的远根。**别再退回分段椭圆**（角上内缩），**也别退回直角矩形**（角上圆心会离那条线 4px）。
- `pad = 18`、`rc = 25.2`、`R = 17`，全部是 canvas 360×418 下的值，换算自 CSS：`.minimap-ring { inset: 10px; border-radius: 14px }`（`10 × 360/200 = 18`、`14 × 1.8 = 25.2`）。**`R` 必须 ≤ `pad`**，否则圆盘会捅出 canvas 被 `overflow:hidden` 切掉；`R = 17 < 18` 时直边余量 1px、角上最远点距 CSS 圆角圆心 42.2px < 43.2px，两头都安全。想放大 N，得同时把 `inset` 和 `pad` 一起加，别只改 `R`。
- 车心在 `H × 0.6`（偏下），到上边 250px、到下边 167px，**射线求交天然吃这个不对称**，所以不需要像椭圆那样分上下半轴，也不会在正下方顶出框。
- **语义：圆盘在哪 = 世界北在哪个方向。** 车头正朝北时它才在正上方；朝东北 17° 时它在左上 17° —— **这是正确行为，不是 bug**，别为了"让它永远在正上方"去改算法（之前改过一次，被要求改回来）。
- 圆盘必须显**控件**：实底 `rgba(9,10,14,0.95)` + accent 1.6px 描边 + 9px 投影 + 盘内一个朝外的低透明度短针（`globalAlpha 0.3`）。只画裸字母会飘在地图上被当成地名。
- **不要改回 HTML 绝对定位元素**（原 `.minimap-n` 就是因此永远钉在顶部、且完全不转，见 §15 坑 18）。
- **小地图不画视野扇形**（曾经有 ±24° 的半透明橙楔，已删）。理由：扇形正好盖住车前最需要看清的路网，`rgba(...,0.10)` 在深色底上又只是一片灰雾，纯属遮挡。车前方向靠箭头本身表达。
- **玩家箭头带深色描边**（`lineWidth 1.2`，深色主题用 `rgba(8,9,12,0.8)`）。没有扇形之后箭头要自己撑起辨识度，压在浅色主干道上也要看得清。箭头朝向：`rotate` 为假时 `ctx.rotate(v.heading)`。

**全屏大地图手势架构（2026-12-03，别再退回逐帧矢量重绘）**

- 取景有 `frame` / `fullFrame` / `focusFrame` 三个 rbox：`frame` 与 `fullFrame` 都是全域，`focusFrame` 是端州+鼎湖两片城区的取景（`build()` 用两区行政范围宽度 + 两区中心中点算，宽高比 1.62）。`drawBig(reset)` 用 `containView(..., focusFrame)` 作为默认视图；`zoomTo()` 的最小缩放是 `max(canvas.clientWidth/worldW, canvas.clientHeight/worldH)`，缩小到全域也不会露黑边。
- DOM 分层固定：`.map-world-layer` z0（低分辨率全域垫边）、`#bigmap-canvas`/`#pause-map` z1（事件面）、`.map-preview-layer` z2（手势快照，只改 CSS transform）、`.map-final-layer` z3（停手全质量帧淡入）、`.map-label-layer` z6（始终按屏幕尺寸重画）。**手势中绝不能再调用 `renderWorld()`**；`preview()` 只做 transform + `drawLabelsLayer()`。
- 缩放状态机：`zoomTo()` 只改 `zoomState.target`，`stepZoom()` 用 55ms 时间常数追；**停手 420ms** 才 `settleZoom()` → `commitView()` 全质量渲染 + 180ms 淡入。180ms 太短，触控板惯性会在淡入里再来一格，表现为“一格一跳/越缩越糊”。
- `captureGestureSnap()` 只在手势开始时把底图复制到预览层；`bakeFade()` 把顶层全质量帧压回底图后**必须隐藏 `previewLayers[kind]` 并置 `previewReady=false`**，否则下一轮 capture 会把旧低分辨率快照盖回底图。
- 拖拽必须用独立的 `dragCaptured`：`pointerdown` 只置 false，**第一次真正移动（>3px）时无条件重拍快照**，不能拿上一轮遗留的 `gestureSnap` 判断。`pointerup` 时若 `dragRaf` 还挂着，先同步 `preview()` 再 `commitView()`，否则快速拖拽的所有 move 落在同一帧，rAF 被取消，画面会停在拖动前、松手才跳。
- `pointerdown` **不要**立刻 `cancelZoom()/cancelFade()`：单击选点会让视图冻结在中间帧且预览层常驻。停动画放到拖拽真正开始的那一帧做。
- 标签：岛屿只画 4 个江心大岛（砚洲岛/琴沙岛/沙洲岛/老鸦洲），星湖小岛名不再批量出现；字号随 `fontT = clamp((k-0.032)/0.04)` 连续变化，不在 k=0.06 处硬跳；路名 k=0.052→0.068 逐渐淡入；地名贴顶/贴底直接跳过，防止半截字。
- 实测（1600×900，dpr1.5）：`preview` 平均 0.2ms / p95 0.6ms，`drawLabelsLayer` 平均 0.03ms，CSS transform ≈0；全质量 `renderSurface` 仍是 40–60ms，但只发生在停手后。**任何把全量 `renderWorld` 塞回 pointermove/wheel 的改动都会回到 20–40ms/帧。**
- 对应 QA：`.qa/map-continuity.cjs`（连续 5 格滚轮 + 快速拖拽 + 单击抖动）、`.qa/map-continuity-out.cjs`（连续缩小/最小缩放/淡入后缩放）、`.qa/map-frame-perf.cjs`、`.qa/map-css-perf.cjs`；生产验收用 `map-continuity-prod.cjs`（4185）。

---

## 12. 文档、注释与代码不一致（**改之前先看这节**）

| 位置 | 文档/注释说 | 代码实际 |
| --- | --- | --- |
| ~~`README.md` §数据统计~~ | ~~21,259 条路 / 5,894km / …~~ | **已按实测改成 33,960 / 13,107km / 5,722 / 2,808 / 343 / 567 / 5,272 / 1,374 / 6,006** |
| ~~`README.md` 开头~~ | ~~"30m DEM 地形"~~ | **已改成 20m（`dem.json` `step: 20`）** |
| `架构与画质方案.md` | 阴影 1024、正交 ±38m | `Sky.ts` 是 `2048`、`±130m`、`near 1 / far 600` |
| `架构与画质方案.md` | 有 PerfGovernor，3 秒 P95 降级阶梯 | **不存在**。只有 `guards()` 一档：攒满 180 帧求均值，`> 0.028` 记一次，累计 90 次后**一次性关阴影**并锁死 |
| `架构与画质方案.md:245` | 累加器"最多 6 步" | `main.ts:343` 是 `steps < 5` |
| `架构与画质方案.md:245` | "F3 性能面板（FPS/帧时间/P95/tier/DPR/draw calls/tris）" | **不存在**。`handleKeys` 只处理 Esc/C/R/H/L/Q/E；性能数据只能从 Console 读 `__rd.stats` / `__rd.fps` |
| `架构与画质方案.md:249` | "以 `HEADED=1 node .qa/gpu-probe.cjs` 为核显验收口径" | **该文件不存在**，`.qa/` 里没有 `gpu-probe.cjs`。现成可用的只有 `meshtris.cjs`（三角形）和 `bootstate.cjs`（启动态） |
| `架构与画质方案.md` | React 18 + R3F + cannon-es | 早就不用了。`package.json` 只有 `three 0.169.0` |
| `Terrain.ts` 顶部 | "近景网格必须对齐 DEM 节点（16m）" | 已改为多分辨率瓦片：20m 底网 + 5m/1m 块，全部按 20m 节点对齐 |
| `main.ts` 加载文案 | "铺设 13107 公里道路" | 与 `world.json` 的 `stats.km` 一致（这条是对的） |
| `RoadNetwork.ts` 注释 | 多处提到"1024 阴影""88 calls"等历史快照 | 以 `__rd.stats` 实测为准 |

**要改动这些文档时，先确认代码，再改文档。不要按老文档反推代码。**

---

## 13. 改动影响面

### 13.1 改数据 → 自动同步

`RoadNetwork` / `Minimap` / `Rules` / `Nature` / `Props` 读的都是同一份 `Geo.world`。改数据后只需：

```bash
npm run data:map && npm run build
```

（`dist/` 不会自动更新。若这次改动了 `data/raw/layers.json` 或重跑过 normalize，先按 §0 补 `npm run data:water`。）

一套数据要改对，得同时确认这 5 个地方（少一个就是"只改一处"）：

| 层 | 位置 | 检查点 |
| --- | --- | --- |
| 原始 | `data/raw/**` | relation 是否被 normalize 丢掉（§0） |
| 编译 | `tools/build-map.mjs` | `wayPts/wayLL` 走全局 nodeMap；派生规则（宽度/等级/桥隧） |
| 产物 | `public/data/world.json` | `stats` 数字是否变；体积是否暴涨 |
| 运行时 | `Geo` / `RoadNetwork` / `Nature` / `Props` / `Rail` / `Rules` | 谁读这个字段（§13.2） |
| 地图 | `Minimap` | 直接读 `Geo.world`，**不经过 `RoadNetwork`**，两套渲染互不影响 |

### 13.2 改派生规则 → 必须逐个检查

| 改了什么 | 连带影响 |
| --- | --- |
| `laneW` 算法 | `RoadNetwork` 车道线位置（shader 用 `aLanes`，实际位置按 UV 等分）、任何按车道定位的逻辑 |
| `maxHalf` / 路口半径 | 路面 ribbon 收边、`junctionCore`、人行道偏移、碰撞体、`sample` |
| `elev` 采样 | 路面高程、桥隧标高、`Terrain.roadTop`、车辆贴地、远景 `clearRoadPokes` |
| `Tokens` 增删字段 | 所有 `import type { Tokens }` 的模块（RoadNetwork / Rules / Vehicle / Props / Nature / Minimap） |
| `CLASS_SPEED` | `Rules` 限速判定、HUD `hud-speedlimit` |
| `CLASS_FRICTION` | `Vehicle` 抓地、ABS |
| 信号灯相位常量 | **已删除**。不要按旧字段去恢复；路口没有信号灯控制 |
| 路面 shader | **只影响 3D**；`Minimap` 是 Canvas 矢量绘制，**两套独立**，改一边另一边不会变 |
| `build-map.mjs` 的 `railType()` | `Minimap` 的铁路图例与配色 |

**判断方法**：改完全局搜字段名，逐个确认。

---

## 14. 性能与画质档

### 14.0 设备下限（判定"能不能跑"的唯一基线）

**这是地板，不是靶子。** 低于它不保证可玩，也不为它做特判。

| 项 | 下限 | 说明 |
| --- | --- | --- |
| GPU | ≈ Intel Iris Xe G7 80EU（2021 核显） | 参照系：Vega 8 更弱、GTX 1050 略强。必须支持 WebGL2 + instanced arrays |
| CPU | 4 核 8 线程，单核 ≥ 2.5 GHz（i5-8250U 级） | **本项目吃单核**：主线程串了 `roads.sample` ×5、AI 车流、规则判定。核多没用 |
| 内存 | 8 GB **双通道** | 核显共享内存，单通道带宽腰斩，同机型帧率掉 30%+。**这条最容易被人忽略** |
| 分辨率 | 1920×1080，`devicePixelRatio = 1.0` | 2K/4K 屏必须靠 `pixelRatio` 上限压回去，不能直接跑原生 |
| 浏览器 | Chrome / Edge 100+ | 需要 WebGL2 |
| 帧率 | **30 fps 可玩**（p95 ≤ 33ms）；**60 fps 达标**（p95 ≤ 20ms） | 两档都要过，只过一档算不合格 |

实测锚点（i5-12500H + Iris Xe 80EU + 16GB 双通道，medium 档 1080p）：p50 ≈ 16ms / p95 ≈ 25–30ms / 88 draw calls。这是历史快照，**改动后必须重测**。

### 14.1 画质档：地板之上向上放开

**原则：下限决定"最低能看"，上限由 `settings.quality` 三档决定，不写死天花板。** 好机器就该看到更好的东西。

现有三档（`applySettings()` 的真实落点）：

| | low | medium | high |
| --- | --- | --- | --- |
| `pixelRatio` 上限 | 0.72 | `min(1, dpr)` | `min(1.5, dpr)` |
| 地形 `nearSize` | 2400 | 2800 | 3200 |
| AI 车流 | 16 | 26 | 30 |
| 实时阴影 | 关 | 开 | 开 |

三条硬规则：

1. **所有画质开关必须走 `applySettings(settings)` 一个入口。** 不允许出现"检测到好显卡就自动开某个效果"的隐式分支 —— 否则用户永远不知道自己的画面为什么变了，也没法关掉。
2. **给高配加效果 = 扩 high 档参数，不是新增分支。** 例如把 high 档从 `min(1.5, dpr)` 提到 2.0、阴影 2048→4096、`nearSize` 3200→4200、车流 30→40，都是加一行的事；但一律挂在 high 档下，由用户选。
3. **自动降级只能降，不能升。** 现在 `guards()` 只会一次性关阴影（见 14.3），没有向上自适应。要做"高配自动变好"，必须先补 GPU 探测或基准跑分，再写新逻辑 —— 在那之前不要假装有。

**预算怎么花**（核显上这三类代价完全不同，加效果前先分清）：

- **填充率**（最贵）：后处理、大范围半透明（雨幕/雾）、大尺寸阴影贴图、高 `pixelRatio`
- **顶点**（中等）：`nearSize`、树/建筑数量、三角形总数
- **draw call**（最便宜但有硬上限）：拆散 `InstancedMesh`、每栋独立 `Mesh`

核显上一条通用的红线：**任何全屏后处理（Bloom / SSAO / FXAA）至少吃 3–5ms**，在 p95 已 25–30ms 的基线上加一条就直接跌破 30fps。所以后处理只在 high 档提供，且必须能一键关。

**"质感"往上走的梯子**（都还没做，按性价比排序；做的话优先挂在 high 档）：

1. 天空 IBL（把 `Sky` 的 dome 过 PMREM 当环境贴图）—— 所有材质一次变透亮，CPU 几乎零成本，收益最大
2. 接触阴影 / 屏幕空间 AO —— 车贴地、建筑落地不再"飘"，是"廉价感"的主要来源
3. Bloom，**只在 `time === 'night'` 开** —— 夜景招牌与车灯质感的最大来源，白天开是纯浪费
4. 材质细化：路面法线贴图、建筑窗格的 PBR 分区

不要为了"看起来高级"先加后处理再做别的 —— 顺序反了会在核显上直接塌到 20fps。

### 14.2 验收（**没有 F3 面板**；HUD 右上角有常驻 FPS，Console 仍可读原始值）

```js
__rd.stats   // { calls, tris, textures } —— 实时
__rd.fps     // 最近 180 帧平均帧率
```

想量 p50/p95 就在 Console 里挂一个 `requestAnimationFrame` 采样器自己统计。

`.qa/` 里已有无头测量基建（puppeteer-core + 本机 Chrome，`--use-angle=d3d11 --ignore-gpu-blocklist`，正是给核显用的）：

- `.qa/meshtris.cjs` —— 遍历场景按三角形数排序前 25 个 mesh，可直接量"三角形"这项
- `.qa/bootstate.cjs` —— 启动后读 `__rd` 状态
- **`.qa/gpu-probe.cjs` 不存在**（`架构与画质方案.md:249` 说它是验收口径，是幻觉）
- **没有现成的帧时间 p50/p95 采样脚本** —— 要量这一项得自己写，或先把 `meshtris.cjs` 的骨架复制一份改成 rAF 采样

| 指标 | 60 fps 线 | 30 fps 线 |
| --- | --- | --- |
| draw calls | < 100 | < 140 |
| 三角形 | < 300k | < 450k |
| 帧时间 p50 | ≤ 16.7 ms | ≤ 25 ms |
| 帧时间 p95 | ≤ 20 ms | ≤ 33 ms |

**现状（146km×104km 全域分块后实测，2026-12）**：`tris ≈ 3.1–3.2M`、`calls 128–189`，**三角形超标约 7 倍，这条红线目前是红的**，不要误以为达标。原因：分块半径 2300m 内的 3.4 万条道路 ribbon + 6000 栋建筑 + 4200 棵树同时在场。要压这个数只有三条路，按性价比排序：① 缩小 `ChunkStream.loadRadius`（2300 → 1600，最直接，代价是远景抽空）；② 按距离给 `aLanes`/人行道做减面（近处才铺人行道、斑马线）；③ 走 LOD 网格（未实现）。**不要通过削减 `world.json` 里的路来"达标"。**

> `架构与画质方案.md` 里的 "88 calls / 16ms" 是某一时刻的历史快照，**不是基准**；它提到的 "F3 性能面板" 在代码里**不存在**（只有 `__rd`）。

### 14.3 已知性能债（**不要以为现在的代码是干净的**）

- `CameraRig.update()` 每帧 `new THREE.Vector3()` ×3–4。
- `World.update()` 每帧 `new THREE.Vector3()` ×1。
- `UI.update()` 的 HUD 元素引用已改为构造时缓存，且只写变化的文本节点；剩下的高频成本是小地图 12.5Hz 全量重绘。
- `Vehicle` 每帧 5+ 次 `roads.sample()`，每次扫 9 个 90m 网格。
- `guards()` 的自动降级非常迟钝（约 4.5 分钟才可能触发），**只降不升**，且只关阴影，不降 traffic / pixelRatio。
- **没有 GPU 探测，也没有基准跑分。** `quality` 只能由用户在设置里手动选，代码里没有任何"好机器自动给高画质"的能力。想实现 14.1 说的向上放开，必须先补一层探测（`WEBGL_debug_renderer_info` 读显卡串，或启动时静默跑 120 帧测速），再把结论落到 `applySettings()`。**在那之前不要假装有自动画质。**

**已经付过代价、别再退回去的地图优化**（2026-12 实测，全屏 1440×900 全图视图，`drawBig` 各阶段 min-of-12）：

| 优化 | 不做时的耗时 | 做了 |
| --- | --- | --- |
| 道路按层合并 path + 一次 stroke（`drawRoadLayer`） | 逐条 stroke 1.8 万次 ≈ 110ms | **2.5–6.5ms** |
| `drawRelief` 用 1 次 `heightAt`/px + 邻格法线，并**按 k 分级 step**（全图 12 / 中距 7 / 近景 4，拖动 ×2） | 5 次 `heightAt`/px ≈ 33ms；固定 step 4 ≈ 20.7ms | **1–2ms**（全图） |
| `drawTerrain` 对「屏幕 bbox < 1.6px（水 2.4px）」的面跳过 | 6600 次 fill ≈ 22ms | **15ms** |
| 道路空间索引 `roadCells`（2km 网格）+ `minK` LOD | 每次重绘全量扫 3.4 万条 | 小地图只扫 1–4 格 |
| `drawRoadLayer` 跳过整条 < 1.6px 的路 | 全图仍遍历 45 万点 | 砍掉大半细路 |
| 全图视图（k<0.012）不画 casing | 每层多一次全图 stroke | 少 ~12ms |
| 地图打开时停画 3D（`ui.bigMapOpen`） | 暂停态每帧白画一整个场景 | 省 20–30ms/帧 |

叠加后单次全图重绘 **118ms → 36ms → 14–24ms**，拖动 **≈8–15ms/帧**。**任何一项被"优化掉"，卡顿会立刻回来。**

> 反例（别学）：把 5272 片水面合并成一条 path 再 `fill()`，单次重绘 **900ms+**。面要素合并是毒药，只有细描边的道路能合并。

**新代码不要再加重这些。** 模块级临时变量复用是更合适的做法。

### 14.4 渲染现状

- 已实例化：`Nature`（2）、`Rail`（2）、`Props`（路灯 1 + 隧道灯 1 + 环岛灌木 1）。**没有 AI 车流，也没有信号灯。**
- **`castShadow = true` 的只有 3 类**：玩家车（车身/玻璃/轮胎）、桥墩、环岛灌木。路面、建筑、树、铁轨、路灯全部不投。
- 单方向光 `2048×2048`，正交 `±130m`，`near 1 / far 600`，`bias -0.0006`，`normalBias 0.04`。**不要把阴影范围拉到全城**，精度会塌。
- 渲染器：`antialias` + `ACESFilmic` + `PCFSoftShadowMap`，另开着 `localClippingEnabled`（**现在没有任何材质用 clippingPlanes**，远景挖洞已改成片元 discard，见 §15 坑 18；保留这个开关无害，但别以为它在起作用）。**没有后处理管线，没有 EffectComposer。**

---

## 15. 已知坑

1. **`z` 必须带负号**，写成正的整城南北翻转。
2. **`w` 是总宽不是半宽**，且可能是推导值（§3）。
3. **`M_LON` 在 `build-map.mjs` / `fetch-dem.mjs` / `Minimap.ts` 三处各有一份**，改一处必须改三处。
4. **AI 车流已删除**（`src/sim/Traffic.ts` 不存在）。不要再按旧文档去恢复 `Traffic` 或信号灯；做新交通参与者时从零设计。
5. **改 `world.json` 后必须 `npm run build`**。
6. **不要用独立 `Mesh` 替换现有的合并几何或 `InstancedMesh`**，即使写法看起来更现代。
7. **`sample()` 不传 `yHint` 会让桥下道路被吸到桥面**。车辆、规则、地形都必须传当前高度。
8. **`ChunkStream.disposeObject` 只 dispose geometry**。手动 `material.dispose()` 会让全图变黑。
9. **`roadMesh` / `underMesh` / `markMesh` / `walkMesh` 是占位空网格**，拿几何要去分块 `group.getObjectByName('road'|'under'|'mark'|'walk')`。
10. **`PED_START`、`RoadDef.s`、`NO_YIELD` 都是死的。** 信号灯相关常量/字段已随红绿灯整体删除；不要以为有行人相位 / 有 OSM 限速 / 有让行判定。
11. **`CarModel` 的模块级 `idxArr`** 单实例能跑，多实例会串。
12. **`CarModel` 的 `brakeMat` 是共享材质**（只有一辆玩家车，所以没出问题）。现在没有 AI 车；做 AI 车需要自己建 InstancedMesh。
13. **水位只有 `Geo.levelForArea()` 一份实现**（§2.1）。改水面高度、桥高、桥墩入水深度，都只动它；在 `Nature` 里另写一套采样就会让桥和水面对不上。
14. **`data/raw/layers.json` 的 relation 是 `merge-water.mjs` 追加的**，`normalize-osm.mjs` 重跑一次就会把它们清空 —— 大江大湖整片消失、只剩小水塘。重建顺序见 §0。
15. **`geom.addRibbon()` 每点写 2 个顶点、7 个属性各写 2 份**（`for k<2`）。当初漏写一份，全部车道线/桥隧标记整体错位；`addOffsetStrip()` 复用它所以自动修好，`addPolygon()` 是一顶点一属性。**新增属性时两处都要检查。**
16. **`Sky.mode` 的默认值必须与 `DEFAULT_SETTINGS.time` 一致（现在都是 `'day'`）。** `Sky` 构造函数里 `apply(this.mode)`，只改 `UI.ts` 不改 `Sky.ts`，首帧会闪一次黄昏。
17. **地图 `ROAD_STYLES[k].minK` 是性能红线**（§11.2），别关掉。
18. **`Terrain` 的远景挖洞只能走片元 `discard`，不能用 `material.clippingPlanes`。**（已修，2026-12）原实现用 4 个平面"围出近景方块"，但 three.js 的裁剪面是**交集**语义 —— 4 个面只会「只保留」近景方块，方块外的整片世界被裁光，`renderer` 直接露出 clearColor（纯黑）。玩家在车内时近景块跟着走看不出来，一用 `freeCam` 抬到 100m 以上、或飞到近景块外，就是「江岸成片黑三角」（用户报的就是这个，不是低洼节点法线朝下）。现在改为 `installNearCut()` 往 `farMat` 注入 `uNearCutCenter/uNearCutHalf`，片元在世界坐标落在近景矩形内就 `discard`，`updateNearCut()` 只改 uniform 不重建几何。**别再改回 clippingPlanes，也别把 discard 矩形收得比 `nearSize/2` 小**（会露出黑缝）。`renderer.localClippingEnabled` 现在已无人使用。
19. **小地图的 `N` 不能是 HTML 元素**。原先 `.minimap-n` 是 `position:absolute; top:6px; left:50%` 的 div，而小地图本身会随车头旋转 —— 结果是地图在转、N 永远钉在屏幕正上方，等于一个假的指北针（用户原话"N 一直不会动"）。现在由 `MapRenderer.drawNorthMark()` 画在 canvas 上、沿内框做**矩形轨道**绕圈。**用户要的就是这个"绕圈"**，别改成固定圆盘，也别退回椭圆（§11.2 有完整求交公式和两次被退回的理由）。
20. **小地图缩放不是常量**。`miniK` 随车速在 `0.6 → 0.31` px/m 之间平滑（0→80km/h），`drawMinimap` 里做 `+= (target - miniK) * 0.14`。改缩放别写死，也别丢了 >260m 位移时的复位判断（否则传送/重置后要花半秒拉回来）。**基准别往 0.27 那种数量级退**：那是 1.3km 宽的视野，整个区缩成一张图、路口挤成一根线，看着"全"其实什么都没法判断。
21. **小地图尺寸是 360×418（1:1.16），车心 `MINI_ANCHOR_Y = 0.6`**。`<canvas width height>` 与 CSS `aspect-ratio: 360/418` 必须等比，否则路网会被拉伸变形 —— 改宽度时高度自动跟，但**别只改 CSS 宽度不改 canvas 属性**。想拉得更长（>1.3）之前先读 §11.2 关于"短边就是转弯后的前方视野"那段。
22. **`drawTerrain()` 的 6600 个面要素只能逐片 `fill`。** 试过按颜色合并成一条 path 一次 fill，`fill()` 在超大自交路径上退化：5272 片水面合并后单次重绘 **900ms+**（逐片 15ms）。道路能合并是细描边，面不能。降载靠「屏幕 bbox < 1.6px（水 2.4px）跳过」。
23. **深色主题的水色保持 `#0a3045` / 岸线 `#1d5b74`，不许提亮。** 曾经因为"全图看不清江面"把水提亮成 `#17618a`，用户直接要求"改回去"。定论：**水系偏暗是这个主题的一部分**，江面靠 `waterEdge` 描边和周围林地对比来辨认，不靠把水体调亮；全图上看不清就用缩放，别改配色。同理别顺手给水面加发光/渐变。
24. **地图打开时 `main.ts` 必须停画 3D**（`ui.bigMapOpen`）。地图是不透明全屏覆盖层，暂停态以前每帧还白画整个场景，和地图重绘抢同一个主线程 —— 用户报的"点击地图后很卡"一半来自这里。
25. **斑马线白条的「长边」必须沿车行方向 `dir`，沿法向 `n` 排开。** 曾被写反（长边沿 `n` 横跨路面、沿 `dir` 排开），渲染出来是一排横贯车道的减速带，用户两次报"方向错"。判据一条：白条的**长边与车头平行**，行人横穿时依次跨过每一条。同时 `cx`/`cz` 必须共用同一组偏移标量 —— 曾经写成 `cx` 用 `(-1.8+along)`、`cz` 用 `(0.6+along)`，两个轴基准差 2.4m，东西向路口的白条会全叠在一条线上。`W = 0.21` 是**条半宽**（条宽 0.42m，沿 `n` 量），当全宽用会出来 0.84m 的胖条。改完拿一个东西向、一个斜向路口各看一眼，别只看出生点那条南北路。
26. **斑马线/停止线的「路口外缘」必须按每条进口各算，不能拿统一 `radius` 顶。** `radius` 是按最宽进口算的（`max(nodeWidth/2+3.8, maxArm/2+3.2)`，cap 14m），而真实边缘是各进口自己的路缘圆角 `C + r`（`addJunctionSurface`）+ 1.8m 人行道。中等/窄进口的弧顶常超出 `radius`，斑马线就压到转角人行道上，用户三次说"斑马线很靠前"。现在 `buildJunctionInfo` 里的落点是 `edge = max(radius + 2.4, 弧顶投影 + r + 1.8)`、`o = 端点 + dir × (edge + 0.2)`。**弧顶公式与 `addJunctionSurface` 必须同源**，只改一处会让两家错开。反过来，宽路进口仍会偏后（被 `radius` 的 2.4 兜底顶住），这是已知偏差，别为了它去压低 `radius`——那会把窄进口重新推进路口。
27. **进口识别的 `CLASS_RE` 必须包含 `primary_link / secondary_link / tertiary_link`。** 用 `^(...|service)$` 锚定时全图 2556 条 `*_link` 被整批过滤，45% 的三岔以上路口少腿，斑马线缺整条边。判断有没有漏：`node .qa/analyze-arms.cjs`（离线读 `world.json`）看 `short_d3plus_but_filtered`，或 `node .qa/probe-armgeom.cjs`（浏览器内 14m 圆周采样数真实腿数）。
28. **同一转角的两组斑马线去重，判据必须是「方向差小 **且** 距离近」。** 曾经的 `dist < 15 || da < 0.9` 是「或」，小路口腿间距恒小于 15m，第二条腿被无条件跳过（1377 个路口/34%）。改判据时用 `node .qa/probe-cwcount.cjs` 看 `cut` 从 1377 → 212 这类量级变化，不要只看某一个路口。
29. **2 腿以下的节点不是路口，不画斑马线/停止线。** `outside.length` 要卡 `>= 3`。全图 1687 个路段接缝 / way 端点对接的节点，`buildJunctionInfo` 的 `kind` 默认回落成 `'cross'`，之前会在一条路中间画出 1–2 组孤立横杠。卡掉后路口 4255 → 2568、斑马线 10829 → 7483，3 腿以上一个不受影响（用 `.qa/xw11-arms.png` 那种 4 腿路口对照）。
30. **斑马线的两个"怪"都是扫描点位置错了，不是宽度公式错了。** ① 扫描点曾固定前移 6m，短进口/斜交处已经越过本进口，横向扫到的是横向道路，`bestW` 只剩 3.5m（进口宽 6.1m）→ 斑马线只画一小截、偏在一侧；改成 `o + dir × bandLen/2` 即可。② `junctionMarkAt` 的收线半径曾只用 `radius + 8.5`，而斑马线+停止线落在 `radius + 9~14m`，本路和紧贴相邻幅的车道线直接穿过白条 —— 用 `j.markReach = max(edge + bandLen + 1.4)`。对照图 `.qa/cw-before-a.png`（旧，有竖线）/ `.qa/cw-fixed-a.png`（新，干净）。**改宽度公式（比如放宽 `o.width/2` 的 clamp）没有用，反而会让宽路的斑马线铺成一大片盖住路口。**

31. **"一条路有对向车道却没有斑马线"= 扫描只认同宽 token，另一幅被过滤。** 双向分离式道路（中央分隔带，或 OSM 把一条路拆成两条平行 way）在路口断面上是**两条平行 token**，宽度常常不同（宋城一路 7.6m + 14.6m、叠翠路 7.6m + 14.6m、世纪大道 6.1m + 11.1m）。`|token.w - o.width| < 2.2` 只留本幅，另一幅一条白杠都没有。修法是允许并入一条平行邻幅（§6.2 的 `par`），**但三条反例必须记住**：
   - **不要放宽 `halfW` 到 `o.width × 1.15`**，也不要按"最长段"合并链式多段 —— 宽路会铺成一大片盖住整个路口，实测出现大片浅色多边形 + 黑色圆缺（已回退两次）。
   - **不要把 `o` 改成按 token 弧长取点**（`pointAtDistance` 并同步 `o.bearing`）—— 短 token 被 clamp 到另一头、长弯道弧矢大，几乎所有路口的斑马线整体位移 10–20m，路口铺面几何也全变（已整体回退）。
   - **不要用「2 腿节点也画斑马线」的办法补另一幅**：全图 1598 个 2 腿直行节点里绝大多数是路段接缝 / way 端点对接，画出来就是路中间一条莫名其妙的横杠。曾按"2 腿 + 12m 内有平行伙伴"筛出 94 对（60 个节点）标记 `dual` 放行，截图显示接缝上多出一条横道，且与相邻进口叠加，已整套删除。
   - 判定"是不是真双幅"不能只看方向平行：还要**两节点连线近似垂直于道路走向**（`|along| > 0.5` 排除），否则同一幅路前后相距 8m 的两个接缝节点会被误判成双幅。

32. **斑马线"没对上"是两幅各算各的 `edge`，不是画错方向。** 双幅路的两幅分属不同 junction，`edge` 依赖各自的 `radius`（按本节点最宽进口算）和相邻角弧顶，实测差 3~8m，同一个断面上两条斑马线就前后错开 5~8m（用户 `check-5leg3` 截图：一个十字路口八组白条两两错位）。修法是 `buildJunctionInfo()` 末尾的**并查集对齐 pass**：平行 + 并排 + 3~16m 的三条进口并成一组，整组取同一 `max(edge)`。实测 451 对全部对齐。
   - **不能只和"最近的一个 mate"两两对齐**：三条幅并排时会漏掉一对（实测剩 1 对差 0.88m），必须用并查集求连通分量、整组取 max。
   - **不能把前后相邻（`|along| ≈ 1`）的进口也并进来**：那是同一幅路的两个接缝节点，并进来会把斑马线整体推到下一个路口。
   - 对齐后 `o` 会外移，**必须同步抬高该 junction 的 `markReach`**，否则车道线收不到新位置，会横穿加宽后的斑马线。

33. **斑马线"跑到路口里面"= `edge` 兜底值比路口铺面还近。** `edge` 的兜底是 `radius + 2.4`，而 `buildJunctionInfo()` 里铺路口的 **mouth 凸包**是 `radius + 3.0` 沿每条进口再横向 `±width/2`（`junctionCore` / `addJunctionSurface` 都吃它）。兜底永远差 0.6m，白条第一排就压在沥青上（用户 `afe80f42` 截图：正隆一街东南进口整组埋进铺面）。修法是在 `edge` 循环里加**硬边界**：遍历 `cornersHull` 的每个顶点，只取**横向与本进口重叠**（`|lat| ≤ width/2 + 0.6`）的，取 `along + 0.5` 的最大值。**横向过滤不能省** —— 相邻 90° 进口的嘴角沿本方向投影是 0、横向却是 `radius+3`，不过滤就会把窄进口的斑马线推到十几米外。反过来也**不能只看 `radius`**：斜交/五岔的凸包顶点在侧前方，投影往往比 `radius + 3` 大得多。

34. **复杂路口（OSM 把一个路口拆成几个节点）的斑马线，靠"合成路口"统一，四道判据缺一条就散架。** `buildJunctionClusters()` 把邻近节点并成群，`arms.length >= 3` 时建一个负 id 的 `synthetic` 节点，**斑马线只由它画**（`buildChunk` 里 `!inCluster` 挡住群内真实节点）。
   - **合并半径是 8m，不是 28m**。28m 会把两个独立路口并成一个巨圈：斑马线被推到两个路口中间，四条臂互相挤在同一个角上。实测降到 8m 后全图 cluster 从 ~200 掉到 121，正隆一街两个 4.2m 节点仍合、两个 30m 外的独立十字不再合。
   - **2 腿节点也必须进合并候选**（`outside.length >= 2`）。拆节点时常常一半只剩 2 条臂，排除掉就只剩 1 个成员 → 不建合成路口 → 两个节点各画一组、沿路错开 4m，白条叠成前后两排（`c-NE.png` 实测 5 条 + 7 条并排）。
   - **`through` 臂（`o.t == null`）不能丢**。只有 `o.t && o.t.d < 32` 才是群内接缝；把 `!o.t` 也过滤掉，那个方向就一条进口都不剩（实测只剩 2 个方向，另两组斑马线直接消失）。
   - **四条臂必须落在同一个半径 `R` 上**：`R = max(radius + 2, ...along + edge)`，`dist = R - along`。只补偿 `along` 会让 `R` 小于真实路口外缘（又压回铺面）；各用各的 `edge` 则同一路口四条差 6.8m（用户"要对上"）。
   - **同方位去重用法向距离，不用点距**：`da < 0.35 && |横向差| < 3`。点距 `<7` 判不出来 —— 同一条路被拆成两段时两条臂相距 8.6m，会被当成两个不同进口。
   - 回归口径：`node .qa/probe-around.cjs`（按坐标 dump 30m 内所有 junction 的 arms/edge）看得出的臂数和 `edge` 是否一致；截图看 `.qa/al-g1.png`（正隆一街）与 `.qa/al-g2.png`（端州四路五岔）。

35. **"斑马线怎么调都不对"的根子是同一块几何被算了三遍。** 路口转角（`C` 处 `r` 的 1/4 圆 + 外侧 1.8m 人行道）原来在三个地方各写一份公式：`addJunctionSurface`（铺沥青）、`addJunctionCurbArcs`（画缘石）、`buildJunctionInfo`（算斑马线落点）。三份只要差一行，斑马线就压进铺面或压上人行道，而且**改一处只会让另外两处更错**。现在抽成 `cornerSolids()` 一份，三处共用。
   - **位置不再用公式估算，改成测实体**：`buildJunctionInfo` 把「路口核心凸包 + 转角沥青 + 转角人行道」存成 `info.solids`（每个多边形带 bbox 做快速排除），`buildChunk` 画之前拿**整条带子**（沿 `dir` 0 → `bandLen+1.15`、沿 `n` `shift±halfW`）逐点 `pointInPoly`，压到就整组外移 0.5m 重试（最多 12 次/6m）。
   - 这一段**没有任何 `+0.5 / +1.8 / radius+2.4` 常数**，所以对三岔/五岔/斜交/双幅一律成立。改路口几何后不用回头调斑马线。
   - 贝塞尔切点那块也已抽出 `cornerBezierSolids()`，`addJunctionCorners` 画它、`buildJunctionInfo` 拿同一份坐标加进 `info.solids`，不再是第二套公式。

36. **`buildJunctionClusters()` 产出的 synthetic arms，方向和位置都不能直接当"真实进口"用。** 四条硬约束：
   - `o.bx/o.bz` 是**外推前**的端点，`o.edge`（= `R - along`）是"从群中心沿 u 走多远"。`addClusterCrosswalks` 里把两者相加（`bx + u×(edge+bandLen/2)`）等于**双重计数**，落点会到 `R + edge`（实测 28m 外），`midHit` 判失败后整组消失 —— 4 岔只出 2 组就是这么来的。落点必须直接用 `o.x/o.z`（已在 R 上），`d = 0`。
   - `edge` 的"弧顶投影"必须从**路口中心** `j.x/j.z` 起画路缘线，不能用 `o.x`（已在 15m 外）。从外推点起画，交点随外推距离一起变远，`edge` 会越算越大（实测一条腿 19.19m），形成正反馈。
   - `t == null` 的 through 臂（OSM 在节点处把 way 断开）不能整条跳过。`addClusterCrosswalks` 曾经 `if (!t) continue`，4 岔直接少两组。没有 token 就用 `o.width`，靠 `midHit` 验路面。
   - `R` 取 `max(...cand.map(c => c.r))` 会被单条异常 edge 放大到所有进口，改用中位数再夹 `[radius+2, radius+12]`。

37. **白条方向由 `pushArm` 的 `bearing` 决定，而 `bearing` 曾经取错源。** 原来用 `pts[0]→pts[1]`，这是**路口外侧第一个采样段**的方向；OSM 的 way 常在路口节点上带一个急弯，这一段是**弯道切向**，于是整组斑马线被画成南北向（正隆一街四条腿全是竖条，而路是 30°/60° 斜交）。修法是双判据：
   - 正常情况**保留** `pts[0]→pts[1]`（真实行车方向，同一断面的两幅平行、能对齐）；
   - 只有当它与「路口中心 → 进口点」的方向差 **> 45°（0.78 rad）**时，判定为急弯 way，改用中心方向。
   - 不能一律用中心方向：分幅路两幅相距 10m、距中心 15m，角度差可达 38°，会把同一断面的斑马线拆成两个方向，并让"两幅对齐"的判据失效。
   - 去重判据同步改成 `da < 0.2 && dd < 6 && |Δw| < 1.5`：同一条路被 OSM 拆成两个相邻节点（相距 4~5m）时，必须只留一条臂；分幅路宽度常差 2m 以上，不会被误吞。
   - 规范依据：GB 5768.3—2025 5.8.4「人行横道线宜与行车方向垂直……粗实线应与行车方向平行」；5.8.2 条宽 40/45cm、间隔 60cm 最大 80cm（本项目 `W=0.21`、周期 1.05m 合规）；停止线在横道前 1~3m（B.4.2.2，本项目 `bandLen + 1.2`）。

---

## 16. 目录职责

```
src/main.ts      装配与主循环，不放业务逻辑（目前约 450 行，已偏大）
src/core/        math / Input / Audio
src/world/       Sky / Terrain / RoadNetwork / Buildings / Nature / Rail / Props / Stream / geo / geom / types
src/vehicle/     Vehicle（物理）/ CarModel（外观）/ CameraRig
src/sim/         Rules（违章判定）
src/ui/          UI（HUD 与面板）/ Minimap（MapRenderer）/ RulesContent（规则文案）
tools/           OSM / DEM 抓取与地图编译
public/data/     world.json / dem.json / dem.bin
```

- `world/` 不 import `ui/`
- `ui/` 只读数据和事件，不直接改场景
- `sim/` 依赖 `three`（见坑 4），不要按纯逻辑层改
- `RulesContent.ts` 是**纯字符串常量**（两段 HTML），改文案不涉及任何逻辑

---

## 17. 调试入口

```js
__rd.ui / .scene / .input / .vehicle / .world / .rules / .traffic / .renderer / .camera
__rd.freeCam(x, y, z, tx, ty, tz)   // 固定机位
__rd.free = undefined               // 解除
__rd.fps                            // 最近 180 帧平均
__rd.stats                          // { calls, tris, textures }
```

`world.roads.tokens` 可以直接遍历改字段做实验（`t.w`、`t.elev` 改了要重建分块才看得到）。

---

## 18. 路面高程基准与地标（2026-12 新增）

### 18.1 `ROAD_LIFT` —— 路面到底抬多高

`RoadNetwork.ts` 顶部导出三个常数，**铺路、路口、环岛、`sample()` 必须全部引用它们，不许再写死数字**：

```ts
export const ROAD_LIFT = 0.06;   // 路面网格相对 t.elev 的抬升
export const UNDER_LIFT = 0.01;  // 路基垫层（宽 +1m）
export const CURB_H = 0.15;      // 人行道 / 路缘石高度
export const WALK_LIFT = ROAD_LIFT + CURB_H;
```

历史事故：路面写 `0.36`、`Terrain.buildNear()` 又把路基压到 `rt - 0.12`，**实际高差 0.48m**，每条路都像半米高的水泥台；车压上人行道会明显侧倾。这就是用户反复说的"路口一高一低"。

现在：地形路基 = `elev - 0.02`，路面 = `elev + 0.06`，可视路缘 8cm；人行道 = `elev + 0.21`（路面 +15cm）。

改这个常数要同时改 5 处：`addRibbon(roadB)`、`junctionMarkAt`、`addMouthBridge`、`sample()`、`buildJunctionInfo` 的 `tops`。改一处就是错台。

### 18.2 `Landmarks.ts` —— 地标建模

`src/world/Landmarks.ts`，在 `World.build()` 的 props 之后构建，**一个合并 BufferGeometry、一个材质、1 个 draw call**；两块匾额各 1 张 canvas 纹理、1 个 draw call。当前 **40,252 三角面 / 3 draw call**。

- 坐标一律 **WGS84**（DBpedia / Wikipedia / 文保名录 / Wikivoyage）。高德、百度给的是 GCJ-02，直接用会整体偏 500m 左右。
- 投影用与 `build-map.mjs` 相同的 `M_LON = 102432.6036875` / `M_LAT = 110540`。
- `LANDMARK_KEEPOUT` 导出给 `Buildings`：圈内的 OSM 楼与程序化补建都跳过（否则红墙古塔里会长出白楼）。
- 已建：崇禧塔、阅江楼、丽谯楼、披云楼、七星岩牌坊、鼎湖山牌坊、梅庵、包公祠、庆云寺、六祖寺、肇庆东站、文昌阁、宋城墙。
- **七星岩牌坊与鼎湖山牌坊不是同一形制，禁止再共用 `archway()`**：
  - 七星岩：四柱三门、朱红圆柱、彩画额枋、三层绿琉璃，实尺 17.5m × 12m，匾额"七星岩"。
  - 鼎湖山：六柱五间、整石花岗岩、石檐、无红柱无琉璃，约 30m × 15m，匾额"鼎湖山"。
- 屋面用 `Solid.frustum()` 三段折面 + 横向正脊（`roofMass()`），不要再堆一摞平板（会变成"绿帐篷"）。侧屋顶与中屋顶同基高，低 5cm 就能消掉中间那条露天的缝。
- 匾额走 `makePlaque()` 的 canvas 纹理；`PlaqueDef.z` 必须比额枋正面再靠前 ≥ 5cm，否则会被彩画板挡住中间的字。
- `Solid.boxRot()` 给任意朝向的长方体（城墙沿折线走用）。

`Solid` 里 `gable()` 的山墙三角绕向必须朝外（`tri(a, d0, e)` / `tri(b, f, c)`），写反了背面剔除会在屋顶两端留下两个黑洞。

### 18.3 宋城墙

- 墙线不再用矩形，沿 `WALL_ROADS = ['宋城一路','宋城二路','城中路','康乐南路','睦民路','正东路']` 的 OSM 中心线闭环，`dedupe()` 去掉双向分离的另一幅，横向偏移 7m 压在街沿。
- 丽谯楼处在南墙留 18m 城门缺口。
- `Buildings.prepare()` 用 `nearWall()` 沿这些路留 11m 走廊：OSM 楼和程序化补建都跳过，避免墙穿楼。

### 18.4 地面场沿路网下压

`Geo.carveRoads(tokens)` 在 `RoadNetwork` 建好后调用（`World.build` 里 `new RoadNetwork` 之后、`terrain.setRoads` 之前）。把每个路面采样点所在 20m 格的 `gbox` 写成 `min(原值, t.elev - 0.05)`，只降不升。

原因：`buildGroundField()` 在 `Geo` 构造期只能读 DEM，路面标高要到 `RoadNetwork` 才有，两者能差 0.15m；地标台基/建筑裙边读 `groundAt` 就会比路面高出一圈细台阶。实测 `GAP` 从 `ground 9.564 > road 9.419`（高 0.145m）变成 `ground 9.343 < road 9.419`（低 0.076m）。

### 18.5 已知未做

- 雕花、斗拱细部、瓦垄、栏杆、人群仍未做；匾额只有文字，没有纹样。
- 宋城墙是"沿街中心线偏移"的近似，不是文保测绘折线。
- 站前广场/鼎湖山牌坊周边仍缺街道家具、停车与树池阵列。




---

## 0.3 中间文件统一放 `.tmp/`（2026-12-04 清理后）

**AI 每次任务产生的临时物一律进 `.tmp/`，不许落在项目根。** 目录约定：

```
.tmp/road3/      v3 截图、探针输出、单次对拍数据
.tmp/cleanup-<日期>/  清理时从别处挪出来的旧文件（保留可回溯，不删）
.tmp/vite.log    dev server 日志
```

- 根目录只放：源码、配置（package/tsconfig/vite）、入口 html、AGENTS/README/方案文档、`.gitignore`。
- `qa-*.json` / `qa-*.md` 这类报告文件**不再留在根**，跑完就进 `.tmp/qa/`；要长期留的结论写进 AGENTS.md 或 docs。
- `.qa/` 只保留 `shots/golden`（黄金图基线）与 `shots/cameras.json`；`puppeteer` 的 `chrome-*` 临时 profile 目录（单个 100–180MB，48 个曾占 6.2GB）跑完即删。
- `public/data/` 才是运行时数据唯一位置；根目录出现 `dem.bin` / `road-bake.json.gz` 等同名文件一律视为残留，移进 `.tmp/cleanup-*/root-data/`。
