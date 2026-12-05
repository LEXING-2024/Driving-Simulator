# 实现与修改全记录

> 本文记录 REAL DRIVE（肇庆端州 · 鼎湖 · 高要 · 四会 真实地图驾驶模拟器）从原型评估到当前版本的技术演进：每个阶段做了什么、为什么改、改完的实测结果，以及踩过的坑。
>
> 时间来自仓库内文件的修改时间与各文档标注的日期。本仓库此前未初始化 git，因此这不是提交历史。所有数字以 2026-12-03 的 `public/data/world.json`、`dem.json` 与 `src/` 实测为准。

## 最新变更（倒序）

- **2026-12-04**：鼎湖基围回归修复。12-03 的混合 DEM 只列了端州/高要 10 条堤，鼎湖沿江路/堤坝路直接吃 FABDEM，永安、广利堤顶被压低 2.1~2.6m。把 `12725/15482/12887`（沿江路）、`7734`（堤坝路）、`14024`（黄布沙堤围巷）补进 `LEVEES`，并把 SRTM 源改回 `archive/backups/dem-swap-20261203/dem-srtm-original.bin`（不能再读已被覆盖的 dem.bin），重建后依次重烘 roads（74.9MB）/ terrain（324 块）/ props。复测：永安堤顶 +2.4m、广利堤顶 +4.1m，`qa:map` P0 273 / P1 2266 / P2 4620。
- **2026-12-03**：四区融合 DEM 落盘（FABDEM + SRTM 堤顶 + OSM 水面）；`src/world/road/` 拆成 22 个文件；桥涵净高改为 `targetClear + climbCap`；README / AGENTS / ARCHITECTURE 定稿，仓库首次上传。
- **2026-12-02**：路口算法网格化（24.2s → 3.1s）；路网/道具/自然三类静态 bake 上线；地图单次全图重绘 118ms → 14–24ms。
- **2026-12-01**：车辆物理、车模、`car.html` 调试台、GTA6 风 UI 与大地图成形；《玩法与画质升级方案》完成。
- **2026-11-30**：OSM 分块抓取与 `world.json` / `dem.bin` 生成；纯 Three.js 代码库（去 React/R3F、去 cannon-es）起步。

---

## 1. 项目起点

目标是一张**能开车的肇庆**：以 OSM 道路中心线、宽度、桥隧、铁路，叠加 20m DEM 地形，在浏览器里还原端州、鼎湖、高要、四会四个区县的真实路网，并让车辆物理、交通规则、界面风格都向《GTA6》的写实城市靠拢。

它不是地图可视化，而是一个可驾驶的开放世界：33,960 条道路、13,107 km 里程、26,192 个路口、2,808 座桥、343 条隧道、567 段铁路，全部来自真实数据，没有一条是手工摆的。

---

## 2. 技术栈的收缩：从「全家桶」到单依赖

### 2.1 从 React 18 + React Three Fiber 到纯 Three.js

11-28 的《架构与画质方案》评估的是一个 **React 18 + R3F 8 + cannon-es + zustand + Capacitor** 的版本。那份文档的结论是「框架选型合理，不合理的是分层」，但也指出每帧逻辑不能进 React state、渲染与规则耦合。

11-30 起的当前代码库做了更彻底的取舍：**只保留 `three 0.169.0` 一个运行时依赖**（`package.json` 的 dependencies 只有它），没有 React、没有 R3F、没有状态库。

- 场景由 `World` 组合根直接创建对象，`main.ts` 只负责装配与主循环；
- 界面是原生 DOM + CSS（`index.html` + `src/style.css`），HUD 每 0.06s 批量写文本节点；
- 大地图/小地图是 Canvas 2D 矢量绘制，与 3D 渲染完全解耦。

收益是去掉 React 调度与 R3F 每帧 diff 的不确定性，帧预算全部留给路网与车辆；代价是所有 UI 状态要自己管，这部分由 `UI.ts` / `Settings` 承担。

### 2.2 从 cannon-es 到自研车辆模型

物理引擎被移除，`Vehicle.ts` 直接对四轮做采样与受力计算：

- 每帧 4 次 `roads.sample()`（FL / FR / RL / RR），各自带当前车身高度作 `yHint`；
- 俯仰/侧倾由四角高差反算，车轮另有 ±0.08 的悬挂补偿，车身姿态只动 `model.body`，车轮永远贴地；
- 轮胎侧向力用 `Fy = −Fmax · tanh(C·α / Fmax)`，不是硬 clamp；
- 转向是速度敏感的：`maxAngle = min(34°, atan(L·7.8 / max(9, u²)) × 1/(1 + max(0, u−6)·0.022))`，高速只有 1~2°，键盘按满也不会瞬间横摆。

单车、单玩家、确定性输入，这比引一个通用物理引擎更可控，也避免了 cannon-es 在 54k token 场景里的 broadphase 开销。

### 2.3 删除 AI 车流与信号灯

这是两次「减法」：

- `src/sim/Traffic.ts` 整体删除，场景里只有玩家一辆车；小地图不再画 AI 车圆点，`UI.attach()` 只接收 `vehicle` 和 `map`。
- 信号灯数据字段、`buildSignals()`、灯杆/灯头实例化、相位判定、闯红灯规则全部删除；`world.json` 里也没有 `signals` 字段。路口改为「一慢二看三通过」，规则层只保留超速、逆行、占人行道、碰撞。

`SignalController` 的 `CYCLE / NS_GREEN / EW_START` 等常量仍留在代码里，但已无人调用——这是历史残留，不要按它恢复红绿灯。

### 2.4 不做后处理

渲染器只有 `antialias + ACESFilmicToneMapping + PCFSoftShadowMap`，没有 `EffectComposer`、没有 Bloom / SSAO / FXAA pass。核显上任何全屏后处理至少 3–5ms，而 p95 已经在 25–30ms；后处理只在「未来 high 档」里讨论，不进当前管线。

---

## 3. 数据管线（离线）

### 3.1 OSM：抓取 → 归一化 → 补水系 → 编译

```
tools/fetch-osm.mjs（按 0.1° 网格分块抓 Overpass，带缓存/重试/多端点）
  → tools/merge-raw.mjs
  → tools/normalize-osm.mjs     只保留 way；relation 会被丢掉
  → tools/merge-water.mjs       把 natural=water / waterway=riverbank 的 relation 补回 layers.json
  → tools/compact-osm.mjs       删孤立 node
  → tools/build-map.mjs         → public/data/world.json
```

**顺序错了会静默丢数据**：`normalize-osm` 重跑一次就会覆盖 `layers.json`，西江、绥江、星湖、九坑河水库这些 `relation(natural=water)` 会整片消失，只剩小水塘（水域数会从 5,272 掉到 5,200 以下，最大单片从约 40km² 掉到几百 m²）。因此重建后必须补跑 `npm run data:water`。

`build-map.mjs` 负责：

- 投影：`x = (lon − 112.5) × 102432.6036875`，`z = −(lat − 23.05) × 110540`（北 = −z，**z 的负号不能丢**）；
- `RoadDef` 的 `w / l` 推导：有 OSM `width` 时按 `width / 车道宽` 反算车道数、保留实测宽度；没有时 `w = lanes × 车道宽 + 0.6`；
- 桥/隧的 `layer` 默认 +1 / −1，环岛分组 `r`；
- `stats` 汇总（道路数、里程、桥隧、水域、建筑、路口）。

### 3.2 DEM：从 Terrarium 到四区融合高程

`tools/fetch-dem.mjs` 最初把 AWS Terrarium z13 瓦片拼成项目网格：

- 范围 `west 112.18 / south 22.76 / east 112.89 / north 23.70`；
- 20m 网格，`3638 × 5197`，int16，`scale 0.1`，文件 `dem.bin` 36.1MB；
- 元信息写 `dem.json`（宽高、原点、`metersPerLon = 102432.6036875`）。

12-03 做了一次高程升级。原因是两套 DEM 的误差方向相反：SRTM 在城区把楼顶和树冠算进地面（整体偏高、堤顶被抹平），FABDEM 去过建筑但会把 6m 宽的堤压成缓坡（堤顶低 4~5m）。按比例混合只会「半层楼 + 半个堤」，所以**按地物分工**：

| 数据源 | 负责 | 不负责 |
| --- | --- | --- |
| FABDEM V1-2（TanDEM-X，ML 去建筑/树冠） | 全域地面基准 | 堤顶、水面高程 |
| 原 SRTM DEM | 只取堤顶一条一维沿线高程 | 二维梯度（城区是楼顶噪声） |
| OSM 水体多边形 | 水面位置与形状 | 水位数值 |
| 官方堤顶标高（水利厅批复 / 水文站） | 堤顶绝对高程 | 地形起伏 |

处理步骤：FABDEM 打底并修补负值空洞 → 沿 OSM 堤线每 8m 一站、法向 ±22m 取 SRTM 最大值 → 沿程低通 ±250m → 用官方锚点整体平移 → 按 20m 堤基台写入 → 面积 >5 万 m² 的 435 片水体取内部 p30/p50 较低者整片拉平 → int16 量化。

成品 `outputs/dem-hybrid/zhaoqing-siqu-20m.bin` 是 `3573 × 5098`（7282.6 km²）。游戏读取的是定值网格，所以 `tools/apply-dem-hybrid.mjs` 以原 SRTM 全图为底板，把融合窗口按偏移 `i=29, j=44` 逐格覆盖，窗口外保留原数据，避免边界空洞。

锚点校验（成品/官方）：江滨堤·桥位 15.40 / 15.44，联安堤·桥位 16.20 / 16.19，高要站·端州侧 15.20 / 15.24，高要站·高要侧 15.40 / 15.38，偏差均在 ±4cm。`dem.json` 的 `source` 已写成 `hybrid: FABDEM ground + SRTM levee crest + OSM water (4 districts), SRTM outside window`。

> 注意：`README.md` 与 `AGENTS.md` 里「AWS Terrarium z13」的描述是升级前的，`fetch-dem.mjs` 仍能重建旧版；当前 `public/data/dem.bin` 是融合后的版本。

### 3.3 运行时数据

```
roads 33,960   vehicleRoads 27,395   pathRoads 6,565   km 13,107
junctions 26,192   bridges 2,808   tunnels 343   rails 567
water 5,272   land 1,374   islands 41   buildings 6,006   districts 4
```

`world.json` 17.3MB，`dem.bin` 36.1MB，两者是运行时的基础资产；`data/raw/` 是可重新抓取的原始输入，不入库。

---

## 4. 世界构建

`World.build()` 的顺序是固定的，每一步之间 `await` 一帧避免主线程卡死：

```
Sky → Terrain → RoadNetwork.create(geo) → terrain.setRoads(roads)
    → roadStream(ChunkStream) → Buildings → buildingStream
    → Nature → Rail → Props → Landmarks
```

`World.update()` 的顺序同样固定：道路分块 → 建筑分块 → 地形 → 自然 → 道路 `uTime` → 道具 → 天空。

### 4.1 路网 token 化

`RoadNetwork` 构造时把 33,960 条 `RoadDef` 转成 `Tokens[]`，之后全项目只认 token：

- `p` 重采样到约 10m 点距，`elev` 与 `p` 等长，`d` 是累计里程；
- `laneW = w / max(1, l)`，`maxHalf = w / 2`，`bb` 是包围盒；
- 环岛 `ra`、掉头 `uturn`、隧道 `tunnelKind / portalA / portalB / coverTop / clearance`、桥 `b` 都是派生字段。

纵断面由 `alignment.ts` 拟合：先按 DEM 取地面高程，再做纵向平滑、坡度限制、桥隧抬升、路口拉平。桥的陆上净高在 12-03 改过一版：

```
targetClear = 5.0（motorway/trunk）/ 4.5（primary|secondary）/ 3.5（其余）
climbCap    = 0.85 × maxGrade × (d/2) × 1.2
minLand     = min(targetClear, max(0.9, climbCap))
```

只对**旱桥**生效；跨水桥仍用 0.25m 的陆上约束，把净高交给水面，否则跨河桥会被整体抬高一整层（端州四路实测 9→13m）。桥长不够时按限坡折减，剩余量写进 `BridgeFit.short`。现状 493km 桥梁：`fill` 中位 2.0m、p90 16.4m，>6m 的 394km，<3m 只剩 55km（其中 25km 是 40m 以下的涵洞级）。

### 4.2 路口与标线

路口是最难的一块，前后改了十几轮：

- `buildJunctionInfo()` 识别每个节点挂了几条腿（进口），`buildJunctionClusters()` 用 12m 网格把 OSM 拆开的邻近节点并成合成路口；
- `flattenJunctions()` 用 42m 网格把同层路口拉平，进口 9m 内 smoothstep 过渡；
- `cornerSolids()` 是**转角几何的唯一实现**：1/4 圆沥青 + 外侧 1.8m 人行道，铺沥青、画缘石弧、算斑马线避让边界三处共用；
- 斑马线的落点不靠常数，靠「测实体」：把路口核心凸包 + 转角沥青 + 转角人行道存成 `info.solids`，画之前拿整条带子逐点 `pointInPoly`，压到就整组外移 0.5m 重试；
- 车道线的收线范围用 `markReach = max(edge + bandLen + 1.4)`，必须盖过停止线，否则白条会被车道线划穿。

### 4.3 地形

近景网格 2800m（low 2400 / high 3200），步长 20m，对齐 DEM 节点，玩家移动 >160m 重建；远景是整图 384×432，用片元 `discard` 在近景矩形内挖洞。

近景建五件事，顺序不能反：取基础高程 −0.06 → `buildRoadTop()` 把真实路基压进 DEM 栅格（路基节点压到 `roadTop − 0.34`，相邻只挖不填，形成路堤/路堑）→ 环岛削平台 → 挖隧道洞口 → 写 1024² 隧道遮罩纹理。

另外 `Geo.carveRoads(tokens)` 在路网建好后把路面采样点所在 20m 格的 `gbox` 写成 `min(原值, t.elev − 0.05)`，只降不升。原因是 `buildGroundField()` 在 `Geo` 构造期只能读 DEM，与真实路面能差 0.145m，地标台基/建筑裙边会高出一圈细台阶。修完实测 `GAP` 从 +0.145m 变成 −0.076m。

### 4.4 水面：只有一份水位

`Geo.levelForArea(pts, holes)` 是唯一实现：多边形 bbox 内 3×3 ~ 8×8 栅格采样，只取内部且不在洞内的点，取 DEM 高度的 **30 分位 + 0.06m**；点太少退化为「首顶点 −0.1」。结果按 `pts` 引用缓存在 `WeakMap`。

四个消费方全部读它：`Nature.buildWater()` 的水面顶点、`RoadNetwork.buildBridgeProfile()` 的桥面净空、`Rail` 的跨水桥高、`Props` 的桥墩基底。历史教训是后三处曾各用「多边形首点高度」，与水面 mesh 差几米，导致跨江桥悬空、桥墩插不到水里。

### 4.5 建筑 / 自然 / 铁路 / 道具 / 地标

- **Buildings**：OSM 轮廓 + 程序化体块，底层 2.2–4.4m 商铺带，`infillCityCores()` 在 6 个城区锚点沿街补建（每锚点 cap 2400 栋），所以屏幕上的建筑数大于 OSM 的 6,006。
- **Nature**：水面 ShaderMaterial（正弦波法线 + Fresnel + 高光 + 雾），行道树 34m 间距、偏移 `w/2 + 4.2`，绿地按面积撒点，总数上限 4,200，2 个 InstancedMesh。
- **Rail**：独立类，道砟 7.4m、双轨 ±0.7175m，桥高 `waterLevel + 12`，隧道 `h − 6`，接触网杆 44m 一根。
- **Props**：路灯（primary/secondary 34m、tertiary 44m，杆高 9.2m）、护栏（桥 + motorway/trunk）、桥墩（58m/90m 一根）、桥台、隧道内衬/顶棚/门脸/灯带、环岛草岛与灌木。**没有信号灯、没有锥桶、没有行人。**
- **Landmarks**：崇禧塔、阅江楼、丽谯楼、披云楼、七星岩牌坊、鼎湖山牌坊、梅庵、包公祠、庆云寺、六祖寺、肇庆东站、文昌阁、宋城墙，合并成 1 个 BufferGeometry + 1 个材质（40,252 三角面 / 3 draw call）。坐标一律 WGS84，`LANDMARK_KEEPOUT` 让建筑在圈内跳过；宋城墙沿 6 条 OSM 中心线闭环偏移 7m，丽谯楼处留 18m 城门缺口。

---

## 5. 路面是 shader 画的

这是项目里最容易被改错的地方：路面几何只铺一条带，车道线、桥缝、车辙、湿滑全部由片元着色器画。

`addRibbon()` 每个采样点写 2 个顶点，7 个自定义属性各写 2 份：

| 属性 | 含义 |
| --- | --- |
| `aLanes` | 车道数（0 = 不画线） |
| `aOneWay` | 单行 |
| `aKind` | 0 机动车道 / 1 人行道 / 3 铁路道砟 / 4 步道按沥青 / 5 路肩 |
| `aBridge` | 桥（每 42m 一道伸缩缝） |
| `aWidth` | 总宽（决定线宽占 UV 比例） |
| `aLen` | 总长（路口前后 9m 收线） |
| `aMark` | 此处是否可画线（0 = 进口区） |

片元逻辑：`kind > 1.5` 走沥青 ×0.92（道砟/步道）；`kind > 0.5` 画人行道方砖；否则画机动车道——边缘白线在 `uv.x = 0.028 / 0.972`，双向中心双黄线 `±0.012`，车道线按 `1/laneHalf` 等分，虚线周期 9m，车辙按 `fract(uv.x × lanes)` 压暗，湿滑 `mix(1, 0.72, uWet)`。

**改车道线外观 = 改 shader；改车道数 = 改数据。** 两者不要混。新增顶点属性时，`addRibbon` 的双写循环和 `addPolygon` 的单写都要检查——曾经漏写一份，全图车道线与桥隧标记整体错位。

路肩（`aKind = 5`）是 12-03 补的渲染层：桥 0.4m、motorway/trunk 2.5m（`*_link` 1.5m）、primary/secondary 且 `w ≥ 9` 为 0.6m、隧道 0。它不进 `w`，但改宽度必须同步人行道偏移、垫层宽度、护栏偏移三处。

---

## 6. 车辆与相机

`Vehicle` 的硬参数：整备质量 1,580kg、轴距 2.78m、轮距 1.62m、重心高 0.52m、`Iz 2450`、前/后侧偏刚度 78,000 / 86,000、6 挡变速箱（3.62/2.08/1.42/1.02/0.8/0.65，主减速比 3.85）、侧向加速度上限 7.8 m/s²、车速上限 58 m/s（208.8 km/h）。

- 每帧四角采样，`yHint` 必须是当前车身高度，否则桥下辅路会被吸到桥面上；
- 碰撞用 3 个圆（中心 r=1.0、前/后 1.5m 处 r=0.75），撞上时 `u ×= 0.28`、`v ×= 0.5`；
- 湿滑由雨的开关驱动（`uWet 0.85`），`mu × 0.82`，手刹后轮 `× 0.55`；
- 自动换挡：升挡 rpm > 5950，降挡 < 1750（重踩 1150）。

`CarModel` 不是盒子拼的：车身是一整张连续曲面放样（`bodyProfile(z)` 给 U 形剖面，`bodySkin()` 沿 z 放样），肩部圆角 0.045–0.055；座舱是 12 点环放样，玻璃/漆面按环带划分；轮辋是「外圈唇 + 5 辐 + 轮毂 + 刹车盘」，辐条之间要露刹车盘。

规格化后有两套车身（`CarSpec`）：轿车 4.62×1.84×1.45，SUV 4.70×1.89×1.68，同平台（轴距/轮距不变，物理不用改）。SUV 另有车顶行李架、黑色轮眉/侧裙、镀铬格栅框、银色下护板。`?body=suv` 或底部按钮切换。

`car.html` + `src/car.ts` 是独立 Vite 入口的车辆调试台，不加载 `world.json`，2 秒内打开；右侧滑块调转向/滚动/侧倾/俯仰/升降/Ackermann，所有状态写进 URL，`.qa/car-*.cjs` 直接驱动 `window.__car` 做回归。

`CameraRig` 三种模式：chase（车后 6.2m、高 2.35m、FOV 56 + 速度补偿）、hood（车头 0.15m、高 1.18m、FOV 70 + 补偿）、cinematic（半径 11m 环绕、7 秒换角、FOV 46）。隧道内相机固定 `v.y + 3.0`，不能按地表抬（地表在洞顶之上）。

---

## 7. 规则、界面与地图

### 7.1 规则

实际生效 5 类：超速（`kmh > limit × 1.1 + 4` 持续 1.4s，超过 1.5 倍升级为严重）、逆行（单行 token + 航向差 >143° 持续 1.2s）、占人行道（所在 token 是 footway/pedestrian/path/steps/cycleway 且 >12km/h）、碰撞。`NO_YIELD` 定义了但从未触发，是死规则。

每次违章 `heat = min(5, heat + 0.7)`，每秒衰减 0.012，`wanted = min(5, round(heat))` 映射成 HUD 5 颗星。冷却时间戳必须写成 `if (!this.cooled(code, sec))`，因为 `cooled()` 调用即写入。

### 7.2 小地图与大地图

`MapRenderer`（`Minimap.ts`）是 Canvas 2D 矢量绘制，直接读 `Geo.world`，不经过 `RoadNetwork`——3D 的 shader 改动不会影响地图，反之亦然。

- 小地图 360×418（1:1.16），车心在 60% 高度；随车头旋转；
- 缩放 `miniK` 随车速从 0.6 平滑到 0.31 px/m，位移 >260m 复位；
- 指北针 `N` 由 `drawNorthMark()` 画在 canvas 上，沿内框做矩形轨道绕圈——**不能退回 HTML 绝对定位**，否则地图转、N 钉在屏幕上方；
- 大地图支持滚轮/按钮缩放、拖拽、双击放大，深色/浅色两套配色并持久化。

### 7.3 设置与时间

`Settings`：`quality low/medium/high`、`shadows`、`rain`、`time dusk/day/night`、`volume`、`steer`、`mapRotate`、`mapTheme`，默认 `medium / true / false / day / 55 / 1`。

`World.setTime(mode)` 一次联动 5 处：天空、道具、建筑夜景强度、路面材质（`uSun + uFogColor + uFogNear + uFogFar`）、水面材质（`uSun + uFog + uSky + uDeep + uSunColor`）。新增受时间影响的材质必须在这里挂上去。

---

## 8. 性能工程

### 8.1 三次预烘焙

启动最贵的三段静态内容被搬到构建期：

| 产物 | 体积 | 内容 |
| --- | --- | --- |
| `road-bake.json.gz` | 约 82MB | 54k 基础 token 的几何/高程、26k 路口的进口/整板/专用道 |
| `props-bake.json.gz` | 约 18–20MB | 路灯点位、17,137 段护栏折线 |
| `nature-bake.json.gz` | 约 0.16MB | 4,201 棵树的坐标/缩放/色相 |

冷启动（全新 Chrome profile、无 IndexedDB）实测：

| 阶段 | 预烘焙前 | 预烘焙后 |
| --- | --- | --- |
| 到首页 | 约 77s | **19.7–24.6s** |
| 路网 | 44.4s | 5.0–10.0s |
| Props | 17.9s | 2.7–3.0s |
| Nature | 8.1s | 0.25s |

缓存键必须用 `geo.stats.junctions`（源数据 26,192），不能用构造后追加了合成路口的 27,815；版本号是「协议版本 + `vite.config.ts` 对 16 个源文件算的 sha1 指纹」，改路网/几何/高程相关文件会自动失效。没有 bake 文件时回退 IndexedDB，再没有才完整计算。

### 8.2 路口算法网格化

原来 `buildJunctionClusters()` / `flattenJunctions()` / 邻路口计数都是全量两两比较：26,192 个路口约 3.4 亿~6.9 亿次 `hypot + heightAt`，冷启动路口阶段 24.2s。

改成 12m / 42m / 34m 网格后降到 **3.1s**（2026-12-02 实测）。这是硬约束：**禁止再写全量双层循环**。

### 8.3 地图重绘

全屏 1440×900 全图视图，单次重绘从 **118ms → 36ms → 14–24ms**，拖动 8–15ms/帧：

- 道路按层合并 path、一次 stroke（逐条 stroke 1.8 万次约 110ms → 2.5–6.5ms）；
- 地形 `drawRelief` 每像素 1 次 `heightAt` + 邻格法线，按缩放分级 step（全图 12 / 中距 7 / 近景 4，拖动 ×2）；
- 面要素屏幕 bbox <1.6px（水 2.4px）跳过；
- 道路空间索引 2km 网格 + `minK` LOD；
- 地图打开时停画 3D（`ui.bigMapOpen`），省 20–30ms/帧。

反例：把 5,272 片水面合并成一条 path 再 `fill()`，单次重绘 900ms+。**面要素不能合并，只有细描边的道路能合并。**

### 8.4 分块与实例化

`ChunkStream`：`size 1200 / load 2300 / keep 3000 / budget 7ms`；建筑同理 5ms。`disposeObject` **只 dispose geometry，不 dispose material**——材质全局共享，dispose 了整图会黑。

实例化：Nature 2 个、Rail 2 个、Props 3 个（路灯/隧道灯/环岛灌木）。`castShadow` 只有玩家车、桥墩、环岛灌木三类；阴影 2048²、正交 ±130m。

### 8.5 已知性能债

- 实测 `tris ≈ 3.1–3.2M`、`calls 128–189`，三角形超出 300k 红线约 7–10 倍。原因：2300m 分块半径内 3.4 万条道路 ribbon + 6,000 栋建筑 + 4,200 棵树同时在场。三条可行路径：缩 `loadRadius`、按距离给 `aLanes`/人行道减面、LOD 网格（未实现）。**不要靠削减 `world.json` 里的路来达标。**
- `CameraRig.update()` 每帧 `new Vector3()` ×3–4，`World.update()` ×1，`UI.update()` 每 0.06s 十几次 `getElementById`。
- 自动降级 `guards()` 很迟钝（约 4.5 分钟才可能触发），只降不升，且只关阴影。没有 GPU 探测，画质档只能手选。

---

## 9. 典型故障与修复

| 现象 | 根因 | 修法 |
| --- | --- | --- |
| 整城南北翻转 | `z` 写成正 | 恢复 `z = −(lat − 23.05) × 110540` |
| 每条路像半米高的水泥台 | 路面写 0.36、地形路基又压 0.12，实际高差 0.48m | `ROAD_LIFT 0.06 / UNDER_LIFT 0.01 / CURB_H 0.15`，五个消费方统一引用 |
| 跨江桥悬空、桥墩插不到水 | 水面/桥高/铁路/桥墩各算一套水位 | `Geo.levelForArea()` 唯一实现，四个消费方共用 |
| 车道线、桥隧标记整体错位 | `addRibbon` 每点 2 顶点，7 个属性只写 1 份 | `for k<2` 双写；`addOffsetStrip` 复用 |
| 江岸成片黑三角 | 远景用 4 个 `clippingPlanes` 围近景，three 的裁剪面是交集语义，把方块外全裁光 | 改为片元 `discard`（`uNearCutCenter/uNearCutHalf`），只改 uniform 不重建几何 |
| 小地图 N 不随车转 | `N` 是绝对定位的 HTML div | 画在 canvas 上，沿内框矩形轨道绕圈 |
| 斑马线像一排减速带 | 白条长边沿法向 `n`、沿车行方向排开 | 长边沿 `dir`、沿 `n` 排开；`cx/cz` 共用同一组偏移标量 |
| 一条路有对向车道却没斑马线 | 扫描只认同宽 token，双向分离的另一幅被过滤 | 允许并入一条平行邻幅（`par`），间隙 ≤4m、最多并一段 |
| 同一断面两条斑马线前后错开 5–8m | 两幅分属不同 junction，各自算 `edge` | 并查集对齐 pass，整组取同一 `max(edge)`，实测 451 对全部对齐 |
| 斑马线压进路口铺面/转角人行道 | 用统一 `radius` 估算，而真实边缘是各进口 `C + r` + 1.8m | `cornerSolids()` 单一实现 + `info.solids` 逐点 `pointInPoly` 外移 |
| 斑马线只画一小截、偏在一侧 | 扫描点固定前移 6m，短进口/斜交处越过本进口 | 扫描点改到 `o + dir × bandLen/2` |
| 改路口几何后斑马线又错 | 同一块转角几何在三个地方各写一遍 | 抽成 `cornerSolids()`，铺沥青/缘石/斑马线共用 |
| 点开地图很卡 | 暂停态每帧仍在画整个 3D 场景 | `ui.bigMapOpen` 时停画 3D |
| 全图重绘 900ms | 5,272 片水面合并成一条 path 一次 fill | 面要素逐片 fill + bbox 跳过 |
| 冷启动 77s | 每次现算 token/路口/道具/树 | 三类 bake + 源码指纹失效 |
| 路口阶段 24.2s | 26k 路口全量两两比较 | 12m/42m/34m 网格，3.1s |
| 换源码后旧缓存仍被读 | 手动版本号忘了 bump | `vite.config.ts` 对 16 个文件算 sha1 指纹 |
| 跨河桥被抬高一整层 | 陆上净高 5m 硬顶到跨水桥 | 只对旱桥启用 `targetClear + climbCap` |
| 地标台基比路面高出一圈 | `groundAt` 与真实路面差 0.145m | `Geo.carveRoads()` 沿路网只降不升 |

---

## 10. 模块化拆分（12-03）

拆分前 `RoadNetwork.ts` 是一个近万行的巨型类。12-03 按职责拆成 `src/world/road/` 下 22 个文件，`RoadNetwork.ts` 保留 6,224 行，只做门面与编排：

```
roadSpec / roadTypes        规格常量与内部类型
roadGeometry                纯几何：凸包、面积、线交、自交、重采样
roadSurface                 路面线段空间索引：sample / nearestCenter
roadJunctionIndex           路口空间索引：分块候选 / 近路口 / 收线 / 抬升
roadCorridors               同路名并行走廊高程均衡
roadNodeHeights             路口 OSM 节点并组与节点高程索引
roadJunctionFlatten         42m 同层路口拉平与进口过渡
roadPadGeometry             整板导向、鼻端补面、轮廓外扩
roadCornerGeometry          1/4 圆转角沥青/人行道、贝塞尔转角
roadMarkings                箭头、斑马线、停止线
roadRoundabout              环岛铺面与标线
roadChunkMesh               under/road/mark/island/slip/walk 六个 Mesh
roadQueries                 pickSpawn / districtAt
roadMaterial                路面共享 ShaderMaterial
RoadJunctionCache / RoadBakeStatic   缓存协议与构建期 bake
```

依赖方向只能向下：`road/` 不依赖 scene/infra/terrain；`World` 是唯一知道全部对象的组合根。当前剩余大方法是 `buildChunk()`、`buildJunctionInfo()`、`buildElevations()`、`fitTunnelRuns()`、`buildJunctionPlates()`；下一步优先拆 `buildChunk()` 的 ribbon 段和 `buildJunctionInfo()` 的进口检测段，但它们与缓存协议耦合，必须先补几何回归。

拆分同时把性能热路径改了：`roadSurface` 预计算 `dx/dz/inv2`、网格键用 `gx * 65536 + gz`、先平方距离早退；`roadJunctionIndex` 同样用数值键并按分块裁剪候选。

---

## 11. 时间线（倒序，最新在上）

| 日期 | 事件 |
| --- | --- |
| 2026-12-03 | README / AGENTS / ARCHITECTURE 定稿，仓库首次上传 |
| 2026-12-03 04:29–05:27 | 桥涵净高（`targetClear + climbCap`）、Props 隧道/护栏、`RoadNetwork` 收尾 |
| 2026-12-03 03:40–03:41 | 用新地形重跑 `bake:roads` / `bake:props` / `bake:nature` |
| 2026-12-03 03:37 | 四区融合 DEM 落盘（FABDEM + SRTM 堤顶 + OSM 水面），锚点偏差 ≤4cm |
| 2026-12-03 00:00–01:40 | `src/world/road/` 模块化拆分（22 个文件）；缓存协议与源码指纹 |
| 2026-12-02 | 路口算法网格化（24.2s → 3.1s）；静态场景 bake 上线；地图重绘优化 |
| 2026-12-01 ~ 12-02 | 车辆物理与车模、`car.html` 调试台、GTA6 风格 UI、小地图/大地图 |
| 2026-12-01 00:28 | 《玩法与画质升级方案》完成（五层玩法骨架 + 四条画质路径） |
| 2026-11-30 ~ 12-01 | `world.json`、`dem.bin` 生成；地形、路网、建筑、自然、铁路、道具成形 |
| 2026-11-30 17:43 起 | OSM 分块抓取开始；`core/math.ts`、`Audio.ts` 落地，当前纯 three 代码库起步 |
| 2026-11-28 | 《架构与画质方案》完成，评估 React 18 + R3F 8 + cannon-es 版本，提出仿真/渲染/UI 三层拆分 |

> 11-28 的方案文档与当前代码存在已知不一致（React/R3F、cannon-es、PerfGovernor、F3 面板、1024 阴影等），`AGENTS.md §12` 有完整对照表。**改代码前以代码与 `AGENTS.md` 为准，不要按老方案反推。**

---

## 12. 构建与复现

```bash
npm install
npm run dev        # http://127.0.0.1:5173/
npm run build      # tsc --noEmit && vite build
npm run preview
```

Windows 也可以双击 `启动游戏.bat`（端口 5173；已有 dev server 就直接开浏览器，不重复起）。

数据与烘焙：

```bash
npm run data:dem    # AWS Terrarium z13 → 20m int16 dem.bin/dem.json
npm run data:water  # normalize 之后必须补跑，否则 relation 水系丢失
npm run data:map    # → public/data/world.json
npm run bake:roads  # → road-bake.json.gz（约 82MB，改路网几何后必跑）
npm run bake:props  # → props-bake.json.gz / nature-bake.json.gz
```

`tools/` 下的无头脚本统一连 5173，并自动复用已在运行的 dev server（没有才自己起，用完关掉）；全项目只有一个 dev 端口。

**本仓库不包含 bake 文件**（见 §14）。首次 clone 后启动会走完整计算并写入 IndexedDB，耗时约 77s；要恢复到 20s 级冷启动，在本地跑一次 `npm run bake:roads && npm run bake:props` 即可。

---

## 13. 现状与未完成

- **性能**：三角形 3.1–3.2M 超红线约 7–10 倍，draw calls 128–189；需要 LOD 或减面，不是靠删数据。
- **交通参与者**：没有 AI 车流、行人、非机动车、公交；没有信号灯。
- **地标**：只有体块与匾额，雕花、斗拱、瓦垄、栏杆未做；宋城墙是沿街中心线偏移的近似，不是文保测绘。
- **玩法**：五层玩法骨架（地图不全知、合法性资源、城市节律、车辆性格、世界记忆）仍停留在方案，当前是纯驾驶沙盒。
- **画质**：没有后处理、没有天空 IBL、没有接触阴影/LOD；`high` 档只是更高的 pixelRatio / nearSize。
- **文档债**：README 的 DEM 来源、`架构与画质方案.md` 的多处实现状态已过时，见 `AGENTS.md §12`。

---

## 14. 仓库边界：哪些入库，哪些不入库

### 入库

| 内容 | 体积 | 说明 |
| --- | --- | --- |
| `src/` | 0.9MB / 55 文件 / 22,426 行 | 全部运行时代码 |
| `tools/` | 0.2MB / 33 个脚本 | OSM/DEM 抓取、地图编译、视域分析、烘焙导出 |
| `public/data/world.json` + `dem.json` + `dem.bin` | 约 54MB | 运行时基础资产，重新生成需要外网与原始抓取 |
| `index.html` / `car.html` / `gallery.html` / `src/style.css` | <100KB | 三个 Vite 入口 |
| `package.json` / `package-lock.json` / `tsconfig.json` / `vite.config.ts` | <100KB | 构建配置 |
| `README.md` / `AGENTS.md` / `docs/` / 两份方案 md | <200KB | 使用说明、工程约束、架构、本文 |
| `data/queries/` | 2.7KB / 9 文件 | Overpass 查询语句，用于复现抓取 |
| `启动游戏.bat` | <1KB | Windows 启动脚本 |

`world.json` 与 `dem.bin` 单文件均小于 GitHub 50MB 警告线，仓库总量约 55MB。

### 不入库

| 内容 | 体积 | 原因 |
| --- | --- | --- |
| `node_modules/` | 113.8MB | `npm install` 可重建 |
| `dist/`（符号链接） | 155MB | 构建产物 |
| `.qa/` | 2.0GB | 数百个本机诊断脚本 + 13 个 Chrome profile；不属于生产代码 |
| `.tmp/` | 1.1GB | 中间实验、FABDEM 原始 bin、截图 |
| `reference/` | 707.8MB | 19,002 张 z18 Bing/Esri 卫星瓦片，**第三方版权，不得再分发** |
| `archive/` | 225.5MB | 备份、旧烘焙、QA 产物 |
| `outputs/` | 202.6MB | 视域渲染、DEM 对比图等生成物 |
| `data/raw/` | 124.8MB | OSM 原始响应与 DEM 瓦片，可用 `tools/fetch-*.mjs` 重抓 |
| `public/data/*-bake.json.gz` | 约 100MB | 构建期派生数据，随源码指纹失效，本地 `npm run bake:*` 重建 |
| 根目录 `dem.bin` / `dem.json` / `*-bake.json.gz` | 约 137MB | 与 `public/data/` 同名的旧副本（其中 road/props bake 与 public 版本不同），运行时不读 |
| `AI_FirstAuthor_Pipeline_General.md` | 12KB | 通用方法论模板（7 个项目共用，配图不在本仓库），非本项目文档 |

### 合规与安全

- 道路、建筑、水域、铁路、桥隧：© OpenStreetMap contributors，ODbL；DEM 为 AWS Terrarium / FABDEM / SRTM 派生，仓库只保留量化后的 `dem.bin`。
- 未上传任何卫星影像原图、地图瓦片缓存、浏览器 profile。
- 已扫描 `.env`、私钥、`ghp_/gho_` token、`api_key` 等模式，仓库内无凭据；提交身份使用 GitHub noreply 邮箱。
