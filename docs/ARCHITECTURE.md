# 代码架构

本文件描述 2026-12-03 目录分层后的模块边界。目标不是把文件数量变多，而是让 **数据规格 / 纯几何 / 空间查询 / 渲染材质 / 场景对象 / 路网编排** 各自有单一职责，新增功能时知道该放哪一层。

## 分层

```
core/                 math / input / audio，无 world 依赖
  ↑
world/geo, geom,      世界公共层：高程、地面采样、MeshBuilder、投影、类型
world/types, projection
  ↑
world/road/           道路领域
  roadSpec            规格常量：标高、摩擦、限速、路肩、查询结果类型
  roadGeometry        纯几何：凸包、面积、线交、自交、重采样、点在多边形内
  roadTypes           路口/进口/斑马线内部数据结构
  alignment           纵断面纯函数（RoadNetwork 与 Rail 共用）
  bridgeSpec / tunnel-specs  桥梁/隧道事实表
  roadSurface         路面线段空间索引：sample / nearestCenter / 覆盖判断（预计算向量 + 平方距离早退）
  roadJunctionIndex   路口空间索引：分块候选 / 近路口 / 收线 / 铺面抬升
  roadCorridors       同路名并行走廊的高程均衡
  roadNodeHeights     路口 OSM 节点并组与节点高程索引
  roadJunctionFlatten 42m 同层路口拉平与进口锚点过渡
  roadPadGeometry     整板导向、鼻端补面、轮廓外扩、内部走廊多边形
  roadCornerGeometry  1/4 圆转角沥青/人行道、贝塞尔转角人行道
  roadMarkings        箭头、斑马线、停止线绘制
  roadRoundabout      环岛铺面与环道标线
  roadChunkMesh       under/road/mark/island/slip/walk 六个 Mesh 装配
  roadQueries         pickSpawn / districtAt
  roadMaterial        路面共享 ShaderMaterial
  RoadNetwork         路网门面：构建流水线、纵断面编排、路口/分块调度
  RoadJunctionCache / RoadBakeStatic  烘焙协议与构建期缓存
  ↑
world/scene/          Buildings / Nature / Props / Sky / Stream / StaticSceneBake
world/infra/          Bridges / Rail
world/terrain/        Terrain
world/landmarks/      地标构件与画廊
  ↑
world/World          组合根：按顺序创建上述对象、统一 setTime/update
  ↑
main.ts              浏览器入口：设置、循环、自动降级、UI 接线
```

依赖方向只能向下。`world/road` 不依赖 `scene` / `infra` / `terrain`；`scene` 可以依赖 road 的公开查询；`World` 是唯一知道全部对象的组合根。

## 关键边界

| 模块 | 负责 | 不负责 |
| --- | --- | --- |
| `roadSpec.ts` | 数值规格与共享类型 | 任何构建/渲染逻辑 |
| `roadGeometry.ts` | 无状态二维几何 | Three.js、Geo、token 状态 |
| `roadSurface.ts` | 路面线段索引与查询 | 路口铺面、token 生成 |
| `roadJunctionIndex.ts` | 路口索引、收线判定、铺面抬升 | 路口几何构建 |
| `roadCorridors.ts` | 并行走廊高程均衡 | token 生成、路口 |
| `roadNodeHeights.ts` | 节点并组与节点高程索引 | 纵断面拟合 |
| `roadJunctionFlatten.ts` | 路口标高拉平与进口过渡 | 路口几何、斑马线 |
| `roadCornerGeometry.ts` | 转角沥青/人行道与避让实体 | 主路 ribbon |
| `roadMarkings.ts` | 箭头/斑马线/停止线 | 车道线 shader |
| `roadRoundabout.ts` | 环岛铺面与环道标线 | 环岛高程 |
| `roadChunkMesh.ts` | 分块六个 Mesh 装配 | 几何生成 |
| `roadMaterial.ts` | 共享材质与 shader | 几何、分块生命周期 |
| `RoadNetwork.ts` | 构建 token/纵断面/路口/分块，编排渲染 | 场景对象生命周期 |
| `scene/Stream.ts` | 通用分块建删 | 具体 chunk 几何 |
| `World.ts` | 组合根、时间联动 | 各对象的内部算法 |

## 数据流

1. `Geo` 读取 `public/data/world.json` + `dem.bin`。
2. `RoadNetwork.create()` 优先读构建期 `road-bake.json.gz`；版本不符才完整计算并写 IndexedDB。
3. `RoadNetwork` 产出 token、路口、整板、专用道与路面索引。
4. `Terrain.setRoads()` 用真实路基重建近景/远景；`Props` / `Nature` 使用静态 bake 或现算。
5. `World.update()` 固定顺序：道路分块 → 建筑分块 → 地形 → 自然 → 道路 uTime → 道具 → 天空。

## 烘焙版本

`vite.config.ts` 的源码指纹覆盖所有会影响 token/路口几何的文件：

```
road/RoadNetwork.ts
road/RoadJunctionCache.ts
road/roadGeometry.ts
road/roadSpec.ts
road/alignment.ts
road/bridgeSpec.ts
road/tunnel-specs.ts
road/roadCorridors.ts
road/roadNodeHeights.ts
road/roadJunctionFlatten.ts
road/roadPadGeometry.ts
road/roadCornerGeometry.ts
geom.ts / geo.ts / types.ts / core/math.ts
```

改这些文件后必须 `npm run bake:roads`，否则启动会检测到版本不符并回退到完整计算（约 40s）。只改 `roadSurface.ts` / `roadJunctionIndex.ts` / `roadMarkings.ts` / `roadRoundabout.ts` / `roadChunkMesh.ts` / `roadQueries.ts` / `roadMaterial.ts` / 场景对象不需要重烘焙。

`roadSurface.ts` 的热路径（`sample / nearestCenter / nearOtherRoad / coveringCarriageway`）已改为：
- 线段构建时预计算 `dx / dz / inv2`，查询不再重复减法与除法；
- 网格键使用数值 `gx * 65536 + gz`，避免每帧拼字符串；
- 先用平方距离早退，只在最终命中时开方。

`roadJunctionIndex.ts` 同样使用数值网格键，并按分块裁剪路口候选。

## 新增代码放哪

- 新的纯几何算法 → `road/roadGeometry.ts`。
- 新的路面查询/空间索引 → `road/roadSurface.ts`。
- 新的路口索引/收线/抬升 → `road/roadJunctionIndex.ts`。
- 新的路口转角、斑马线、箭头 → `road/roadCornerGeometry.ts` / `road/roadMarkings.ts`。
- 新的纵断面辅助 → `road/roadCorridors.ts` / `road/roadNodeHeights.ts` / `road/roadJunctionFlatten.ts`。
- 新的材质/ shader → `road/roadMaterial.ts`。
- 新的道路规格常量/类型 → `road/roadSpec.ts`。
- 新的路口/进口数据结构 → `road/roadTypes.ts`。
- 新的场景对象 → `world/scene/`。
- 新的桥梁/铁路对象 → `world/infra/`。
- 新的地形算法 → `world/terrain/`。

`RoadNetwork.ts` 仍是主编排类（约 6.1k 行），但已把环岛铺面、分块 Mesh 装配、整板纯几何、转角、标线、路口索引、出生点/行政区查询、走廊均衡、节点高程、路口拉平委托出去。当前剩余大方法为 `buildChunk()`（分块主流程）、`buildJunctionInfo()`（路口信息构建）、`buildElevations()`（纵断面编排）、`fitTunnelRuns()`、`buildJunctionPlates()`。下一步若继续拆，优先把 `buildChunk()` 的 token ribbon 段和 `buildJunctionInfo()` 的进口检测段拆成 builder；这两处与缓存协议耦合，必须先补几何回归再动。
