# 数据目录约定

本目录区分「运行时资产」「OSM 原始输入」「历史快照」和「查询快照」，避免构建产物、备份和中间文件混在一起。

## 运行时资产（会进入构建）

```
public/data/
  world.json              OSM 归一化后的真实路网/建筑/水系/行政区
  dem.json + dem.bin      DEM 元信息与 int16 高程
  terrain/                离线地形瓦片（manifest + 5m/1m，313 块，已入库）
  road-topology.json      v2 路网拓扑（节点/腿/环岛/跨层边）
  road2-gallery.json      路口画廊选点
  road-bake.json.gz       构建期预烘焙：token、纵断面、路口、整板
  props-bake.json.gz      路灯/护栏/桥墩等静态点位
  nature-bake.json.gz     树木点位
```

这些文件由 `npm run data:*` / `npm run bake:*` 生成，`vite build` 会原样复制到 `dist/data`。`*-bake.json.gz` 不入库（本地生成）；`terrain/` 是可直接分发的成品，随仓库提交。**不要手工放备份文件到这里**，否则会被打进构建产物。

## 原始输入（不进入运行时）

```
data/raw/
  layers.json             OSM 图层归一化结果（way + relation）
  roads.json              道路 way
  buildings.json          建筑 way
  islands-nature.json     岛屿/自然地块
  infra.json              基础设施补充
  districts-zhaoqing.json 肇庆行政区边界（WGS84/CGCS2000；鼎湖区 2026-12-05 由自然资源厅 1:7.5万 鼎湖区图重采）
  osm/                    Overpass 原始响应
  dem/                    DEM 瓦片源
  history/                旧版图层/信号灯等历史快照，仅供回溯
```

重建顺序见根目录 `AGENTS.md` 的 `0. 命令与端口`。`normalize-osm` 只保留 way，重建后必须跑 `data:water` 把 `natural=water` / `waterway=riverbank` 的 relation 补回 `layers.json`。

## 查询快照

`data/queries/` 保存 Overpass 查询语句（`.ql` / `q_*.txt`），用于复现原始抓取，不参与构建。

## 重复文件

完全相同的 `roads-new.json` / `buildings-new.json` 已移到 `archive/raw-duplicates/2026-12-03/`，当前只保留 canonical 的 `roads.json` / `buildings.json`。
