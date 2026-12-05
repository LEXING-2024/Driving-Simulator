# 端州 · 鼎湖 · 高要 · 四会 | REAL DRIVE

一个基于真实地理数据的 3D 开放世界驾驶模拟器：以肇庆市**端州区、鼎湖区、高要区、四会市**为舞台，按 OSM 道路中心线、宽度、桥隧、铁路与 20m DEM 地形生成可驾驶城市。纯 Three.js + TypeScript + Vite，无 React。

## 快速开始

```bash
git clone https://github.com/LEXING-2024/Driving-Simulator.git
cd Driving-Simulator
npm install
npm run dev
```

浏览器打开 `http://127.0.0.1:5173/`（全项目唯一端口）。Windows 也可以直接双击 **`启动游戏.bat`**（已在跑就直接开浏览器，不重复起服务）。

生产构建：

```bash
npm run build
npm run preview
```

## 目录结构

```
src/
  world/
    road/       路网、纵断面、路口、材质、空间查询、缓存烘焙
    scene/      建筑 / 自然 / 道具 / 天空 / 分块流 / 静态 bake
    infra/      桥梁 / 铁路
    terrain/    地形与道路走廊
    landmarks/  地标构件与画廊
    geo.ts / geom.ts / types.ts / projection.ts / World.ts
  vehicle/      车辆物理、车模、相机
  ui/            HUD、地图、规则页
  sim/          交通规则
  core/         数学、输入、音频
data/
  raw/          OSM / DEM 原始输入（不入库、不打包）
  queries/      Overpass 查询快照（不打包）
public/data/    运行时数据（构建复制；road-bake 等大 bake 产物不入库，terrain 瓦片随仓库分发）
archive/        备份 / 旧烘焙 / QA 产物（不打包）
```

完整的数据重建顺序、端口和几何约束见根目录 `AGENTS.md`；模块分层与依赖规则见 `docs/ARCHITECTURE.md`；从原型到当前版本的实现与修改过程见 `docs/IMPLEMENTATION.md`。

## 操作

| 按键 | 功能 |
| --- | --- |
| W / S | 油门 / 刹车、倒车 |
| A / D | 转向 |
| Space | 手刹 |
| C | 切换追尾 / 远景 / 引擎盖视角 |
| Esc | 打开地图优先的暂停菜单；地图中 Esc 返回菜单，再按 Esc 继续驾驶 |
| R | 回到出生点 |

首页提供统一的 **“交通规则”** 入口，面板内可切换简约 / 详细；暂停菜单内也可随时查看。

## 已实现

- **1:1 地理路网**：33,960 条道路（机动车 27,395、步行 6,565），总里程 13,107km；2,808 座桥、343 条隧道、567 段铁路，26,192 个路口；另有水域 5,272 片、绿地 1,374 片、建筑 6,006 栋（城区另有程序化补建）。路网覆盖端州区、鼎湖区、高要区、四会市（东至永安、沙浦，西至金利、白土）。
- **道路工程属性**：按 OSM `width / lanes / oneway / bridge / tunnel / layer` 生成车行道、人行道、天桥、隧道、桥梁、高架与高速；路面有路拱、车道线、停止线、斑马线、导流带和桥面伸缩缝。
- **地形与高程**：20m DEM 网格（3638×5197，int16）。2026-12 起端州/鼎湖/高要/四会窗口内为 FABDEM 地面 + SRTM 堤顶 + OSM 水面的融合高程，窗口外仍为 AWS Terrarium z13；道路沿线加密采样并抬升，远景地形下沉避免吞路；西江、绥江、星湖、九坑河水库水面按真实轮廓生成，水位由 `Geo.levelForArea()` 统一计算，桥高与桥墩共用同一水位。
- **车辆物理**：1,580kg 车身、轴距/轮距/重心、6 挡自动变速箱、发动机扭矩曲线、滚动阻力/空气阻力、Pacejka 简化侧偏、载荷转移、坡度重力、路面摩擦（沥青/人行道/水面/草地）、ABS 与手刹。
- **中国交通规则**：右侧通行、限速、单行道逆行、人行道占用、超速、碰撞；记分与罚款累计，HUD 实时显示。全图无信号灯，路口按“一慢二看三通过”和让右原则处理。
- **纯驾驶场景**：只有玩家一辆车，没有 AI 车流；性能预算全部留给路网、地形和车辆物理。
- **GTA6 风格界面**：黄昏城市主菜单、斜切 HUD、通缉星级、速度/挡位/RPM、迷你地图、大地图、规则页、暂停/设置页。
- **矢量地图**：暂停默认铺开完整端州/鼎湖地图，道路、水域、绿地、建筑、区界全部由 Canvas 矢量路径实时重绘；滚轮/按钮缩放、拖拽平移、双击放大，缩放不损失清晰度。支持深色 / 浅色两套制图配色，并可在设置中持久化。

## 数据统计

| 项目 | 数量 |
| --- | --- |
| 道路 | 33,960 条 / 13,107 km |
| 机动车道 | 27,395 条 |
| 步行道 | 6,565 条 |
| 桥梁 | 2,808 |
| 隧道 | 343 |
| 铁路 | 567 段 |
| 路口 | 26,192 |
| 水域 | 5,272 |
| 绿地 | 1,374 |
| 建筑 | 6,006 |

坐标原点：`lon 112.5 / lat 23.05`；`x=(lon-112.5)*111320*cos(23.05°)`，`z=-(lat-23.05)*110540`，单位米。

## 路网预烘焙（启动加速）

`RoadNetwork` 的 **token 化 / 重采样 / 纵断面 / 路口阶段** 在构建期完整算一次，产物是 `public/data/road-bake.json.gz`（当前约 82.3MB，gzip）。运行时 `RoadBakeStatic.ts` 直接解压加载 54k 条基础 token 的几何与高程、26k 个路口的进口/整板/专用道数据，不再现场跑这几段；只重建便宜的邻接表、路面网格和分块几何。

- 生成：`npm run bake:roads`（会临时启动 preview + 无头 Chrome，完整构建一次并导出，再重建带 bake 的 `dist`）。改了 `src/world/road/` 下的路网/纵断面/几何模块，或 `geom.ts / geo.ts / types.ts / math.ts` 后必须重跑。源码指纹覆盖 `RoadNetwork.ts / RoadJunctionCache.ts / roadGeometry.ts / roadSpec.ts / alignment.ts / bridgeSpec.ts / tunnel-specs.ts` 等。
- 版本：bake 内嵌协议版本 + `vite.config.ts` 自动计算的源码指纹；版本不匹配时自动回退到 IndexedDB 运行时缓存，再不行才现算。
- IndexedDB 只作为开发环境/没有 bake 文件时的 fallback；正式启动优先读静态 bake。
- 清除运行时缓存：DevTools → Application → IndexedDB → `realdrive.roadcache` 删除；或在页面控制台执行 `await __rd.world.roads.constructor.clearCache()`。
- 强制重建：`RoadNetwork.create(geo, { forceRebuild: true })`；也可以换掉默认存储后端，传入任意实现 `JunctionBakeStore`（`load / save / clear`）的 `store`。
- bake 只保存纯数据（完整 token、纵断面、环岛/隧道派生字段、路口进口、整板多边形、专用道），不保存 Three.js 几何/材质。
- **本仓库不包含 road-bake / props-bake / nature-bake 产物**（合计约 100MB，且随源码指纹失效）。`public/data/terrain/` 的 5m/1m 瓦片是例外，已随仓库分发（313 块 / 11.6 MiB），克隆后无需重烘地形。首次 clone 启动会回退到现算并写 IndexedDB（约 77s）；需要 20s 级冷启动，在本地执行 `npm run bake:roads` 与 `npm run bake:props`。

### Props / Nature 预烘焙

路网之外，启动时最贵的两类静态内容也已预计算：

- `public/data/props-bake.json.gz`（约 20MB）：路灯点位、17,137 段护栏折线（含标高与桥梁/路堤规格）。
- `public/data/nature-bake.json.gz`（约 0.16MB）：4,201 棵树的坐标/缩放/色相。

`Props` / `Nature` 优先读这两个文件，只重建 InstancedMesh 与护栏 ribbon，不再沿 54k token 逐点做 `roads.sample()` / `isOnOtherCarriageway()` / 建筑与水面过滤。文件版本不符时自动回退现算。

实测（同一台机器，冷启动 = 全新 Chrome profile、无 IndexedDB）：

| 阶段 | 预烘焙前 | 预烘焙后 |
| --- | --- | --- |
| 到首页 | 约 77s | **19.7–24.6s** |
| 路网 | 44.4s | 5.0–10.0s |
| Props | 17.9s | 2.7–3.0s |
| Nature | 8.1s | 0.25s |
| 地标 | 1.4s | 1.4s |

剩余大头是路网 bake 的 82.3MB fetch + 解压/解析（约 2–4s）、路面/整板建网格（约 1.6–2s）与地标 1.4s。

## 目录

```
src/
  main.ts              入口、加载、主循环、出生点
  core/                数学、输入、音频
  world/               地形、路网、建筑、自然、铁路、天空
  vehicle/             车辆模型、物理、相机
  sim/                 中国交通规则
  ui/                  首页/HUD/规则/大地图/小地图
public/data/           world.json、dem.bin、dem.json、terrain/、road-topology.json
tools/                 OSM / DEM 抓取与地图编译脚本
data/raw/              原始 Overpass / DEM 瓦片
```

重新生成数据：

```bash
npm run data:dem
npm run data:water   # 重新 normalize 之后必须补跑，否则西江/星湖等 relation 水系会丢
npm run data:map
```

`tools/` 里还有 `normalize-osm.mjs`、`compact-osm.mjs`、`fetch-dem.mjs`，以及分区抓取用的 `overpass-fetch.ps1`。完整顺序见 `AGENTS.md §0`。

## 已知限制

- 建筑为 OSM 轮廓 + 程序化体块/贴图，不是逐栋实景建模；桥梁、隧道按 OSM 属性与 DEM 关系生成，局部坡段仍可能有厘米级地形接缝。
- DEM 源数据为 z13 terrarium（该纬度约 18m），重采样到 20m 网格；街道级高差为插值结果，不能替代工程测量。
- 水域整体按「一片一个水位」处理，跨上下游十几公里的江段有几米误差，局部可能出现露滩或轻微淹岸。
- 场景只有玩家车，没有 AI 车流、行人、非机动车与公交线路；也没有信号灯，路口依靠让行规则与玩家观察通行。
- 光照/天空为艺术化调色（默认白天，另有黄昏/夜景），非物理大气散射。

## 数据来源

- 道路、建筑、水域、铁路、桥隧：© OpenStreetMap contributors，ODbL。
- 端州区/鼎湖区行政边界：阿里云 DataV 行政区划 GeoJSON，用于校正鼎湖完整范围。
- 地形：FABDEM V1-2 + AWS Terrarium（SRTM）+ 省水利厅堤顶标高，融合为 20m 网格；原始瓦片不入库。
- 仅用于学习与演示，请勿用于导航或工程决策。
