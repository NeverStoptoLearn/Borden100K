# Borden100K V2.3 验收

V2.2 基线为 `75e77282bebc6bfe4de9a5871bc35b455869a1e0`。联合运行与无处置基线通过 M1 `95ef7a1` 的任务页面提交。回放与比较实测使用 M3 `989d047` 及本验收提交。Chrome 使用 SwiftShader。API 与独立 Worker 使用同一隔离运行目录，水文环境为 Python 3.10.19、NumPy 2.2.6、SciPy 1.15.3，交通引擎为 SUMO 1.28.0。

## 新计算和科学来源

场景 `synthetic_multiterrain_100k` v1001，种子 `20261109`，执行级别 `maintenance_smoke`。清单 SHA256 为 `856e23d20385b9715b7d93ac34dd093592741962fa7e2cf321a4076039441899`。固定配置的参数版本包含该摘要前 12 字符。此冻结路径没有独立的 `selection_sha256`。

| 工况 | Run ID | 实际 Worker 阶段 | 参数版本末尾 |
| --- | --- | --- | --- |
| normal | `5388b8a9-b2bf-4f9b-b7b8-752ca508221b` | Traffic、Resources、Hydro 均 succeeded | `normal.856e23d20385` |
| no_pump | `61c057be-8011-4da9-a9eb-5ea813413f8d` | Hydro succeeded | `no_pump.856e23d20385` |

- 编排器 `API-002`，代码 SHA256 `3317e1e563b2c878efcea5d712a8af51d6b238908e7c38c2e7bf7503c79f29ff`。物理引擎 `borden3d_scipy_fv`，冻结内核 `6a1fcf8ddf67f61654b3c6dbe4b6c67258e6908b0d2d131a5f638ebfb0005275`，冻结配置 `5774c92376b878f3a88841f8a36c204bf63e6334154b699e1ba572f8acc0ff48`，Smoke 模型签名 `49841c8c1a7fbf66f4fe80e4380204d221d65206a8f3a5f5469b4d2e2d5a3191`。
- 治理 NPZ `16aae09255d28c35dbc08cf15eeddf63e55469b79332022a0b4d37b7e5bebc4b`，无处置 NPZ `729998a868c8fc0236e09839edecf83a792b45f0b3999822ab7f8f43f0229af1`。共同发布几何 `21556b6ed14160e206f3de69a19034b27701c07f751da6498c1c5f39ce0a0bba`。两套可视化清单分别为 `17035472ba6c9754273b6bc08bb54ae83c6e59d2c136c566f831988e1c4d526c` 与 `588b55967109f8a51a17ccc346e1307117c5d39a690ca324cde4862535b9c3d9`。
- SUMO 两条真实样本流摘要为 `cac1891714219add1676db66f9e1fd32edc0c970132df78facd94596c4b5f8db`、`39c5c87b8113941ced00ba5917eec4508ece4ddd864f0099775983d964db7678`。到达时间 1087/1134 s，启泵 1177/1224 s，停泵 4777/4824 s。
- 发布物理评价窗 0–21900 模型日。本比较从交通参考日 14600 开始，共同采样为 14600、18250、21900。独立 NumPy 解码逐单元核对两份 NPZ 的 612 个 ID、XYZ 和第 18250 日浓度。质量为无处置 149868.768576 kg、处置 149868.820051 kg，差值（无处置减处置）为 −0.051475 kg。250 mg/L 阈值下两侧均无超阈值单元。计划控制抽水量为 0.083333 m³。

## G01–G12

| 编号 | 状态 | 本轮证据 |
| --- | --- | --- |
| G01 | PASS | 原地图、局部水文、分屏、发行版 Twin3D、v8 动态和 V2.2 评价浏览器回归。 |
| G02 | PASS | 独立工作台，双场景能力和准入可浏览。 |
| G03 | BLOCKED | 已验证固定配置、场景/摘要不匹配与参考交通拒绝。发布场景缺少规划上下文，可编辑车辆、自定义任务和显式评价配置未完成真实 E2E。 |
| G04 | PASS | 固定发布版本及摘要后缀可验证，浏览器展示实际模型和评价窗。 |
| G05 | PASS | 真实 HTTP POST 创建新 Run。中断提交响应后，原 UUID 查回。同一键重放仍返回原 Run。 |
| G06 | PASS | 捕获真实阶段。隔离演练中无 Worker 时保持 queued，官方容量拒绝进入 failed，用户取消进入 cancelled，刷新和历史选择恢复原状态。 |
| G07 | PASS | 合成场景真实联合维护级 Smoke 成功。 |
| G08 | PASS | 状态、登记 SHA、实际 NPZ、模型和可视化身份核验。通过浏览器拦截模拟 404 和错误 NPZ，禁用相应入口。 |
| G09 | PASS | 新 Run 两台车辆的原始交通采样、局部显示、资源与泵控，以及真实 NPZ 的另一帧。 |
| G10 | PASS | 独立同条件基线、公共同步浓度和质量复算、可追溯导出。 |
| G11 | PASS | 新工作台导航往返保留已选运行，异常及历史测试独立，发行版与 v8 合同隔离。 |
| G12 | PASS | 冻结文件字节、场景和合同检查。真实运行产物追加至隔离目录。 |

G-R01 PASS。原研究项目源码有 `POST /api/v2/research-jobs`、状态及取消/恢复，方案、原生帧、产物接口也存在。运行中的研究服务实测 `research-profiles` 返回 200，`research-capabilities` 返回 404。G-R02–G-R04 BLOCKED。没有新研究 Run 的可信发布准入和已验证执行证明，工作台使用既有只读门户和固定归档。

## 已有合同回归

B01–B14、C01–C12、D01–D12、E01–E16、F01–F12 的浏览器与自动化套件通过。原地图范围/活动镜头、Hydro3D 两个帧与原 v8 分屏共五张截图的 SHA256 与旧验收一致。五次工程场景切换释放了五个 WebGL 上下文。V2.1 复验 17 个时刻、9 个原生科学帧。V2.2 复验 7 个科学时刻、方案切换和双格式导出。已有合同的定义见[V2.2 验收](twin3d-v2.2-validation.md)。

## 时间、占用与复验

| 项目 | 实测 |
| --- | ---: |
| 首次场景物化、预检与冻结 | 12.104 s |
| 提交 HTTP 往返 | 0.191 s |
| 联合运行排队 | 0.039 s |
| 交通 / 资源 / 水文阶段相邻状态事件间隔 | 3.143 / 0.607 / 1.591 s |
| 水文阶段完成到最终发布 | 0.262 s |
| 已完成运行的结果能力校验至入口可点击 | 0.805 s |
| 点击治理评价至首个评价帧可读 | 0.449 s |
| 1133 s 有车局部场景渲染 | 1 台车，64 个缓冲区，70 次绘制调用，记录帧 7.4 ms |
| 两个真实运行目录的文件长度合计 | 2,252,363 bytes |

阶段时间由 Worker 持久状态事件差计算，包含阶段间的编排时间。目录数字为文件长度总和。全盘项目容量和浏览器 JS 堆峰值为 NOT_RUN。

已运行 `npm run lint`、`npm run format:check` 对应命令，`vitest run`（177 项）、生产构建、`python -B tools/check_integrity.py`、`python -B -m unittest discover -s tests`（23 项）与 `node --test tools/workspace_portal.test.mjs tools/workspace_split.test.mjs`（4 项）。浏览器复验包含既有 `twin3d-research-v8.mjs`、`twin3d-v21-playback.mjs`、`twin3d-v22-evaluation.mjs` 和新增 `twin3d-v23-results.mjs`，另有地图、分屏、Hydro3D 与工程对象回归。新的浏览器复验脚本通过 `BORDEN_TASK_PORTAL`、`BORDEN_TASK_RUN`、`BORDEN_TASK_BASELINE`、`BORDEN_TASK_EVIDENCE` 指定已经计算的 Run 与证据目录。
