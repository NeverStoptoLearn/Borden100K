# Borden v8 研究版 Twin3D V2.0.3

本分支从 [PR #4](https://github.com/NeverStoptoLearn/Borden100K/pull/4) 通过检查的 `6cf4efc` 派生。PR #4 的分支和审查状态独立保留。

## 只读运行入口

使用现有 [本机门户](workspace-portal.md)，将 `--science` 指向包含本版本的前端和正式发行版 API，将 `--surface` 指向已有 v8 研究版服务。研究版独立页面为门户的 `/science/?view=twin3d&source=research-v8`。正式发行版综合页面沿用 `/?view=twin3d`。门户仅在回环地址提供读取与回放。

研究版入口绑定 `c692d944-e4fc-4e9d-a610-57875e23acfc / eval-0000`，场景为 `borden_reference_100k` v8。运行形状为 583 个原生时刻、612 个有效单元，NPZ SHA256 为 `706148825edf9b3e4aca48d8387ecab60e6254d5580d2be09703489d99f6f272`。

研究版适配器复用已有 `/api/v2/research-jobs/{run_id}` 的任务状态、`/view`、`/snapshot`、`/solutions/{evaluation_id}` 和浓度产物读取。方案的 `/frame` 提供已接受时刻、真实交通快照和对应原生样本。地面来源为 v8 的 `/api/v1/scene-catalog/borden_reference_100k/versions/8`。

## 数据能力

| 对象 | 状态 | 实际来源 |
| --- | --- | --- |
| 路网 | VERIFIED | v8 scene-catalog 的 3448 个有向 edge_id 与已登记的 UTM 坐标。原 SUMO XML、快照、场景清单的 SHA256 一致 |
| 地形高程、建筑、城市区域、河流、桥梁 | MISSING | v8 已发布 display 对应对象为空 |
| 资源基地、车辆 | VERIFIED | display 含 5 基地和 10 车辆。snapshot 资源和方案字段保留真实业务 ID |
| 候选与任务 | VERIFIED | 场景显示含 28 个候选标志，快照有 540 条候选接入记录。综合场景仅使用该 evaluation 的选定井和作业点 |
| 井、停靠点 | VERIFIED | 方案、快照 access、原生单元及实际时间线。选定井为 well-548，实际接入点单列 |
| 交通状态与轨迹 | VERIFIED | 已接受回放帧来自 actual_SUMO。690 s 有 1 个调度对象，1380 s 的回放记录中该车已释放 |
| 安装和抽水 | VERIFIED | 方案时间线记录到达 690 s、安装完成 892 s、启泵 1500 s、停泵 79800 s，流量 51.74264148800017 m³/day |
| 实际垂向高程配准 | MISSING | 源场景和归档均无地表高程关系 |

局部范围包含 537 个路面段、1 个工程井口和 1 个实际作业点。三角网格由既有道路模块生成，渲染合批后保留各段的原 `edge_id`、边界和拾取关系。局部范围内的发布资源基地数量为 0。需要浏览完整场景或运行交通回放时，可从工作台返回原 v8 地图与分屏。

## 映射和时间

快照与已发布场景的展示变换一致。UTM EPSG:32617，比例 1，旋转 0 rad，平移 `[586708.23, 4901846.658235294]` m。验证已发布井位的候选记录、选定方案井以及扇形边界。水平语义为 `view_only`。程序另外记录用于 Three.js 构图的地上显示高度，保留 Hydro Local 原始 Z。局部道路和目标对象使用明确的展示高程，场景没有绘制地形网格。

研究请求秒、服务接受秒、浓度采样秒分别显示。690 s 对应 600 s，1380 s 对应 1200 s。两次静态状态取同一方案的实际记录。正式发行版的原生帧与研究版时钟独立。车辆轨迹与抽水计划仍由既有回放服务提供，连续协同留给 V2.1。

参见 [科学与浏览器验收](twin3d-v2.0.3-validation.md)。
