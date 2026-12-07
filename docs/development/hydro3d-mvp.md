# 三维科学剖切工作台

从地图点击「三维科学剖切」，或访问 `/?view=hydro3d`。先按 [运行指南](../usage.md) 启动 API、Worker 和前端。选择场景、版本与成功运行后，工作台读取该次运行的原生浓度。

当前工作台提供四种显示预设、线性与对数色标及标准视角。[V1.0.1 操作和验收](hydro3d-v101.md)

## 操作

- 拖动旋转，滚轮缩放，右键拖动平移。
- 点击网格单元或按 `cell_id` 选择，查看原始 XYZ、模型日、浓度和关联井。合成场景的 `well-1` 与其绑定单元可双向选择。
- 上一帧、下一帧和帧列表使用原始 NPZ 的采样时刻。浓度使用 mg/L，同一运行的颜色范围固定。参考日前的采样标记为历史物理帧。
- 在控制栏设定等值面阈值、调整 Hydro Local Y 裁切位置或切换垂向 ×1/×4。裁切保留 Y ≤ 裁切值。井标记遵循相同规则。
- 点击「返回地图」回到任务创建界面。`run_id` 或 `fixture` 存在时，沿用原地图回放入口的判定。

## 场景和坐标

`synthetic_multiterrain_100k` 读取该次运行的合成井位快照。井位关联使用场景记录的单元 ID，并核对原始 Hydro Local 坐标。只渲染 `well-1`，其他井的关联信息仍可查询。`borden_reference_100k` 在工作台展示局部含水层和浓度。地面路网准入由原场景规则管理。

原始网格采用冻结配置的扇形水平边界、沿 X 分段定义的底面、单元中心掩码和逐列垂向厚度。外轮廓表达连续边界，计算单元保留完整有限体积，包括跨越连续边界的离散单元。连续等值面仅在八个角点均为有效样本的相邻单元中心块内部提取。阈值用于显示。

Hydro Local 以米计。Three.js 使用 Y-up，渲染坐标为 `(x−ox, (z−oz)×scale, oy−y)`。坐标放大和裁切只发生在渲染层。WGS84、UTM、Service Local 和地面 `hydro_placement` 均沿用场景独立定义。

## 来源验证

新版 Worker 在原有产物事务中注册 `visualization-manifest` 和 `visualization-geometry`，分别存放在运行目录的 `published/visualization/manifest.json` 和 `published/visualization/geometry.json`。两者通过既有 `GET /api/v1/runs/{run_id}/artifacts/{artifact_id}` 读取。NPZ 原始字节、原始计算阶段结果及 phase1-v1 合同保持独立。

[visualization-v1 schema](../../schemas/visualization-v1.schema.json) 定义场景、运行、模型签名、SHA256、浓度源和几何拓扑。页面校验冻结模型标识、来源绑定、三份产物摘要和网格身份。兼容的历史成功运行可在浏览器内只读派生几何。遇到身份或内容校验错误时，页面显示原因并停止渲染该运行。

工作台使用锁定的 Three.js 0.180.0，随现有前端依赖安装。开发参考 [digital-oil-field](https://github.com/MatinShahin/digital-oil-field) 与 [geo3d](https://github.com/AlexeyPechnikov/geo3d) 的对象选择和局部视图思路；Borden 的数据协议、网格及绘制实现独立。

## 浏览器回归

按 [运行指南](../usage.md) 启动隔离的 API、Worker 与 Vite，确认当前维护环境允许已登记场景的有界 smoke 运行。从 `phase1/frontend` 执行以下命令。测试在原地图为两个场景各提交一次 `no_pump`，读取真实运行、NPZ、几何和来源记录，并在 Playwright 输出目录保存截图及验证摘要。

```powershell
$env:BORDEN_HYDRO3D_E2E = '1'
$env:BORDEN_E2E_APP_ORIGIN = 'http://127.0.0.1:5173'
$env:BORDEN_SCIENCE_PYTHON = '<已配置的数值 Python 可执行文件>'
npm run test:browser
```

可选的 `BORDEN_E2E_API_ORIGIN` 用于指定独立的 API 地址，默认跟随前端地址。
