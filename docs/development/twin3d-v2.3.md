# Borden100K V2.3 任务工作台

从发行版前端打开 `/?view=task-center`。API、Worker、SUMO 和前端按[运行说明](../usage.md)启动。选场景与工况，读取并冻结任务配置，核对车辆、井位与评价窗，再提交。运行记录可以打开对应 Run 的区域地图、地下科学、综合三维及治理评价，也可下载校验过的原生 NPZ。回到工作台时保留当前草稿与监控状态。刷新工作台通过 `task_run` 恢复原 Run。

| 数据来源 | 运行 | 回放与评价 |
| --- | --- | --- |
| 合成 v1001 · phase1-v1 | `normal`、`closure`、`no_pump` 由目录授权。联合运行需要 SUMO 及独立 Worker。 | 交通和水文可以在同一运行时间轴回放。治理评价需要独立、同条件的无处置 Run。 |
| Borden 参考 v1001 · phase1-v1 | `no_pump` 可选。交通工况的目录阻塞为 `TARGET_ROAD_ACCEPTANCE_NOT_RUN`。 | 水文局部工作台。 |
| Borden v8 · research-v2 | 保持原研究服务入口。工作台的新研究提交为 BLOCKED。 | 已登记 v8 的地图、分屏、动态三维、48 小时比较与导出。 |

## 配置和提交

发行版 v1001 的两套场景发布固定的任务、车辆、正常/封路模板和物理评价窗。工作台通过 `/load` 物化不可变参数版本，核对参数版本的清单摘要后缀。配置单独的 `selection_sha256` 由具有 `dispatch-context-v1` 的场景发布。两套 v1001 的 `/planning` 返回 HTTP 404，因而可编辑分配、自定义任务及显式 `control` / `history_validation` 选择为 BLOCKED。若场景发布配置上下文，工作台使用原 `PlanningPanel`、`CreateTaskForm` 和后端 `/configurations`，并核对当前选择、真实窗口和摘要。

用户显式提交后，工作台绑定 `/health` 的编排器身份、参数版本、Run UUID 和幂等键。若响应中断，先读取原 UUID。仅在服务确认未找到原 UUID 时重发原请求和原键。状态流使用原有 WebSocket，HTTP 读取实际状态和阶段。只有显式取消会调用取消 API。容量拒绝在原诊断里保留 `STORAGE_CAPACITY_BLOCKED`，状态通过现有 `INVALID_INPUT` 枚举和原始诊断文本按 `phase1-v1` 发布。

当前有界执行级别为 `maintenance_smoke`，沿用 Worker 的 `BORDEN_RELEASE_MAINTENANCE_SMOKE=1`。正式执行仍受项目 200,000,000,000 字节容量准入约束。

## 回放和评价

动态 Twin3D 按交通原始采样定位车辆，按资源阶段显示卸载、安装、启停泵。到最新采样时间之后移除该车辆的当前位置。可视范围使用已发布的合成地表 `view_only` 映射。浓度始终读取请求时刻之前最近的原生 NPZ 帧，界面报告请求秒、接受秒、采样秒及差值。交通与处置窗默认供车辆和抽水启停观察，切换到参考日后的原生物理窗可查看后续水文帧。

发行版治理比较独立于 v8 归档适配器。两个成功 Run 必须共享场景、版本、种子、模型构建、物理配置、源/边界配置、网格与坐标、物理评价窗和参考日初始浓度。比较取公共原生帧。溶解质量按原始浓度、有限体积几何与冻结孔隙度计算。CSV 和 JSON 保留 Run 与 NPZ 来源及差分口径。发行版示例无治理成本数据。

## 研究服务能力

原工程有 profile 目录，以及研究任务创建、状态、取消、检查点恢复、归档视图、方案、原生帧与产物读取接口。现有运行服务实际返回 `/api/v2/research-profiles`，其 `/api/v2/research-capabilities` 为 HTTP 404。新研究 Run 的可信发布清单、Worker 证明、逐方案科学来源准入与发布验收尚未验证。现有门户只允许 GET/HEAD，固定归档的哈希和身份校验继续适用。

部署了研究门户时，可在启动发行版 Vite 前设置 `VITE_BORDEN_RESEARCH_PORTAL` 为该门户 origin，使工作台提供原 v8 归档入口。
