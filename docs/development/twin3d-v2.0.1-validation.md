# Twin3D V2.0.1 验收

基线为 `b465472b06bd7394b5674de7fd0631e980dcd531`。Windows Chromium 使用 SwiftShader，视窗 1440×900。基线和回归分别读取已存在的正式发行版 API 和 Borden v8 归档。所有场景取自已有成功运行。

## 验收记录

| 验收 | 状态 | 浏览器或接口证据 |
| --- | --- | --- |
| B01 原地图 | PASS | 合成封路 Run `204fe06d` 在 450 s 核对全域和活动区镜头、路网与既有交通任务记录。真实 Run 和 fixture 的入口优先级通过 |
| B02 Hydro3D | PASS | 同一 Run 保持五种显示预设。定量 XZ 位于 Y = 480.9617647058824 m，原始单元浓度一致 |
| B03 v8 分屏 | PASS | 3448 条道路、真实 SUMO、归档原生时间联动。690 s 对应 600 s，1380 s 对应 1200 s。基线与回归的分屏截图 SHA256 一致 |
| B04 独立入口 | PASS | 直接打开 `/?view=twin3d` 并加载已验证的三维画布 |
| B05 数据身份 | PASS | Run、场景清单、模型签名、原生 NPZ 与发布几何核对，跨场景来源摘要被拒绝 |
| B06 局部地表 | PASS | 从合成场景 21×21、5000 m 原始高程网格裁出地表，保留局部路径的 edge_id |
| B07 地下几何 | PASS | 等值面统计与同一 Run 的 Hydro3D 一致。612 个单元的 ID、XYZ 和数值对照原始 NPZ |
| B08 空间映射 | PASS | 水平旋转和平移来自同一场景 display，局部原点、显示高程与连线由显示适配器建立 |
| B09 双向选择 | PASS | 浏览器鼠标点击 well-1 选中 cell 100。清除选择后，从地下关联单元重新选中同一井位 |
| B10 五种观察模式 | PASS | 地上、综合、地下、X-Ray、分层共用同一画布，切换期间源 NPZ 请求计数为 1 |
| B11 原生时间帧 | PASS | 帧选择控件按原生采样切换。模型日 3650 和 14600 的浓度与 NPZ 相同 |
| B12 科学完整性 | PASS | ×4 放大与 220 m 显示间距后的单元 ID、原始 XYZ、原生帧和浓度一致 |
| B13 场景隔离 | PASS | Borden v1001 仅显示原生地下模型，四个地表相关模式均禁用 |
| B14 导航隔离 | PASS | 地图和 Hydro3D 各自往返 Twin3D，核对相机、图层、选择、Run 及时间。返回时释放 Twin3D 的 WebGL 上下文 |

科学核对使用合成 v1001 Run `ba92e1f3-daee-4cc4-93e7-1f1a059ec37b`。原生浓度 NPZ 的 SHA256 为 `729998a868c8fc0236e09839edecf83a792b45f0b3999822ab7f8f43f0229af1`。模型签名为 `49841c8c1a7fbf66f4fe80e4380204d221d65206a8f3a5f5469b4d2e2d5a3191`。

| Run 内对象 | 原始 Hydro Local XYZ (m) | Model day | 原始浓度 (mg/L) |
| --- | --- | ---: | ---: |
| well-1 / cell 100 | 527.5323529411764, 480.9617647058824, 219.42510784313725 | 3650 | 13.13443067112588 |
| well-1 / cell 100 | 527.5323529411764, 480.9617647058824, 219.42510784313725 | 14600 | 51.1451183624687 |

## 测试

- 前端 ESLint、Prettier、Vite 构建与 Vitest 通过。139 项前端测试包括 4 项局部空间的新测试。
- `python -B tools/check_integrity.py` 检查科学模型字节、冻结合同和两个场景资产，通过。
- `python -B -m unittest discover -s tests -p test_visualization_publication.py -v` 的 4 项发布校验通过。
- `node --test tools/workspace_portal.test.mjs tools/workspace_split.test.mjs` 的 4 项原门户测试通过。
- 浏览器验收通过已有 Run 完成，无页面异常和 API 写入。新增数值求解和联合运行的状态为 NOT_RUN。

## 截图和运行记录

交付的 `baseline/evidence.json`、`regression/evidence.json`、`twin/evidence.json` 记录截图 SHA256、来源和采样结果。基线与回归各包含全域图、活动区图、综合污染场、定量 XZ 剖面和 Borden v8 分屏。Twin3D 截图包含五种观察模式、井位和关联单元选择、两帧原生浓度、参考场景及返回后的地图。

像素对照记录为 `regression/pixel-comparison.json`。原地图和 Hydro3D 的差异均位于新增入口文字所在的工具栏，Borden v8 分屏的 1,296,000 个像素全部一致。井位投影标签在 1440×900、1040×900 和 780×900 下均通过真实鼠标点选。

### 实测耗时

| 项目 | 浏览器观测 |
| --- | ---: |
| 直接打开 Twin3D 到画布就绪 | 1083 ms |
| 地图 → Twin3D / Hydro3D → Twin3D | 879 / 350 ms |
| 三维场景构建 | 22.1 ms |
| 首次绘制的 CPU 提交 | 57.8 ms |
| 综合视图首帧 | 19 个几何缓冲、22 次绘制 |
| 原生帧更新到界面可读 | 41.1 ms |
| 合成场景切换至 Borden 参考场景 | 147.4 ms |
| 参考场景绘制 | 7 个几何缓冲、8 次绘制 |

耗时来自同一台 Windows 主机的少量实测。CPU 提交计时采用 `renderer.render` 周边的墙钟读数。切换、返回和释放记录来自独立的浏览器探针。

在有现成 API 和浏览器的环境中，可分别运行验收附件 `capture-existing.cjs` 和 `verify-twin.cjs`。Twin3D 的实际入口由 `BORDEN_TWIN_ORIGIN` 指定，旧工作台对照入口由 `BORDEN_EXISTING_ORIGIN` 和 `BORDEN_EXISTING_PORTAL` 指定。用 `BORDEN_CAPTURE=regression` 记录回归。

## 开发提交

- `f5e6925` 独立入口和导航。
- `7ba70a2` 已发布地表、空间变换与统一渲染。
- `976535e` 五种观察模式、交互与原生科学帧。
