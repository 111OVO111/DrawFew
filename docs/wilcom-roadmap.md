# 还能从 Wilcom 搬什么：候选清单

按「对成品的可见收益 ÷ 实现成本」排。每条都标了 Wilcom 中的依据（导出名或 UI 字符串原文），方便回去核；实现成本是相对本仓库现有代码量的估计。

「#」列带 ✅ 的是已经落地并带测试的条目（2026-11-27：A1–A8 / B1 / C1–C5 / D1–D4 / E1–E3 / E5 / E6 全部 ✅；只剩 B2 为部分落地 ◐（有高光但布料不可选）、E4 为原型未接入 ◐，B3 3D Warp 不建议搬）。

## A. 针迹质量：绣出来好不好看

| # | 功能 | Wilcom 依据 | DrawFew 现状 | 做法 | 成本 |
| --- | --- | --- | --- | --- | --- |
| A1 ✅ | **Turning Satin**（沿轮廓外扩的之字形） | `Turning Satin Object`、`Complex Turning`、`Tag Fill as Turning Satin`、`Even out stitch density along inside and outside edges` | 多带铺满：第 k 带起点是 `dist == k*width` 的等值线，逐带往下包，最深留一小块核心补平绣；窄于带宽处自动不包。未做：分叉/自交形状、内外弧 1/r 密度校正 | `turning.ts`（`generateTurningSatin`，含 `bands` 循环），UI「填充方式」选 之字边 | 大 |
| A2 ✅ | **收缩补偿 / 收针** | `Pull Compensation on/off`、`Stitch Shortening on/off` | 已做：包针两端各放宽、平绣内缩量减去补偿值（不转负），打底不补偿 | `fill.ts` 的 `pullCompensation`，UI 滑块 0–0.6 mm，默认 0.15 | 小 |
| A3 ✅ | **打底升级：Edge run + Skeleton underlay** | `EdgeRunUnderlay`、`CentreRunUnderlay`、`Auto Underlay`、`DMSkeletonInterface` | 已做：轮廓内侧一圈边缘线 + 细长形状沿**中轴骨架**（Zhang–Suen 细化）的打底线 + 稀疏垂直填充；无长轴的形状自动退回一条中心线 | `fill.ts` 的 `generateEdgeRun` / `generateCentreRun` / `skeleton.ts` 的 `generateSkeletonUnderlay`，UI 开关「打底走线」「骨架打底」 | 中 |
| A4 ✅ | **轮廓（Contour/Echo）填充** | `Contour`、`Outlines & Offsets`、`Simple Offsets` | 已做：`fillStyle: 'contour'`，用精确欧氏距离变换取等深线做向内一圈圈的环，环间距 = 行距；环够不到的核心用平绣补 | `contour.ts`（`insideDistance` + `generateContourFill`），UI「填充方式」选 轮廓 | 中 |
| A5 ✅ | **放射 / 螺旋填充** | `Radial Fill`、`Spiral` | 已做：`fillStyle: 'radial' \| 'spiral'`，同心环（极坐标采样、遇孔断开）与阿基米德单线螺旋；圆心取区域质心 | `fill.ts` 的 `generateRadial` / `generateSpiral` / `regionCentroid`，UI「填充方式」选 放射/螺旋 | 小 |
| A6 ✅ | **多角度填充** | `Add Stitch Angles`、`Complex Fill`、`Show Stitch Angles` | 已做：沿主轴切片，每片按自己的窗口方向排行，弯的色块不再边缘堆针；太方的形状、转角不足 11° 的自动退回单角度（否则只剩接缝） | `multiangle.ts`（`generateMultiAngle` + `localAngle`），UI「填充方式」选 多角度 | 中 |
| A7 ✅ | **图案填充（Motif / Cross / Grid）** | `Motif Fill`、`Motif Run`、`Motif Column`、`Cross Stitch`、`Use to create grid fills`、`offset fill stitching` | 已做：`fillStyle: 'motif'`，旋转网格 + cross/diamond/grid 单元，整单元判定（不全在形内就不绣），默认十字、间距 8 行 | `fill.ts` 的 `generateMotif`，UI「填充方式」选 图案 | 中 |
| A8 ✅ | **小项打包** | `Max stitch:` / `Min stitch:`、`Remove Small Stitches...`、`Preserve long stitches`、`Fill Holes`、`Capped corners`、`Keep/Omit last stitch` | 已做：最长针按 1.4×针距拆分 + 每块起收各三针锁定（`lockStitch`）；最短针合并、去碎针、角落封口仍未做 | `design.ts` 的 `pushLock`、pipeline 的 `maxStitchEu` | 小 |

## B. 仿真：看起来像不像绣的

| # | 功能 | Wilcom 依据 | DrawFew 现状 | 做法 | 成本 |
| --- | --- | --- | --- | --- | --- |
| B1 ✅ | **Trapunto（绗缝浮雕）** | `Trapunto on/off` | 已做：仿真里的「浮雕」开关，每条针迹下方换成大范围柔和投影、线本体加粗 1.35 倍，整块读起来是垫起来的 | `StitchView.tsx` 的 `trapunto` 分支与 App 的「浮雕」开关（开仿真才出现） | 小 |
| B2 ◐ | **各向异性光泽 + 布料** | `ThreadDescriptor`、`SceneDescriptor`、`SetShowFabric`、`DesignViewOptions` | 已有：同色段当一根线，三层描边（暗影/本体/高光）+ 织纹布面（`StitchView` 的 realistic/浮雕）；高光方向固定左上，不随线的走向变化 | 高光方向随线走向变化、布料可选（棉/毡/牛仔） | 小 |
| B3 | **3D Warp** | `3D Warp`、`ThreeDSysFrameView` | 无 | 把线迹贴到曲面（衣服、帽子）上做透视变换 | 大 |

## C. 对象化编辑：能不能改

| # | 功能 | Wilcom 依据 | DrawFew 现状 | 做法 | 成本 |
| --- | --- | --- | --- | --- | --- |
| C1 ✅ | **节点编辑** | `Reshape & Stitch Angles`、`Nodes` | 已做：选块 → 「节点编辑」→ 拖黄色方块改轮廓，松手按新轮廓重绣这一块（可「恢复轮廓」退回自动版）；轮廓点抽稀到 28 个才给手柄 | `reshape.ts`（`toPixels` / `maskFromPolygon` / `handlePoints`）、`StitchView.tsx` 的手柄与拖拽、`App.tsx` 的 `commitNodes` | 大 |
| C2 ✅ | **多选筛选** | `Select by Stitch Type...`、`Deselect All`、`Duplicate with Offset` | 「色块」组里一排「按类型选」：全部 / 填充 / 包针 / 走线 / 贴布 / 小碎块，选中后可直接批量改色、隐藏或合并（`selectBlocks` 优先用真实针数判定小碎块，阈值 150 针） | `src/core/image/select.ts`（`selectBlocks` / `medianArea` / `SELECT_CRITERIA`），App 的 `.pick-row` 与「隐藏选中 N 块」 | 中 |
| C3 ✅ | **镜像 / 阵列** | `Flip selection horizontally`、`Reflect` | 无 | 块级 复制 / 2×2 阵列 / 左右镜像 / 上下镜像，路径坐标翻转并把点序反过来（satin 倾斜方向保持一致） | `design.ts` 的 `blockBounds` + `cloneBlock`，App 色块列表上方的「复制」一排 | 小 |
| C4 ✅ | **手工改针** | `Insert Trim`、`Insert Tie-off`、`Insert Stop`、`Manual Stitch`、`Apply Stitch Filter` | 无 | 在预览里点一针（2 mm 内取最近）→ 可拖到别处、删掉、插一针、插剪线/停机、0.5 mm 微移、清碎针、丢弃改动；每次改动进撤销栈（一次拖动只记一步）。改针结果直接进导出/工艺单/分幅导出 | `stitchedit.ts`（`deleteStitch` / `insertCommand` / `insertStitchAfter` / `moveStitch` / `placeStitch` / `dropTinyStitches` / `nearestStitch`）+ `StitchView` 的 `mark`/`onStitch`/`onStitchDrag` + App「改针」面板 | 中 |
| C5 ✅ | **工艺单** | `Send to Stitch Manager`、`Stitch List` | 无 | 一页 A4 PNG：预览 + 规格（尺寸/针数/换色/剪线/停机/空走/预计车缝）+ 线序表（色号、针数、用了几次）+ 缝前确认清单；空走与剪线直接取统计栏的数，保证界面和单子不打架 | `src/ui/sheet.ts`（`sheetStats` / `drawSheet` / `sheetPng`），顶栏「工艺单」按钮 | 小 |

## D. 生产化

| # | 功能 | Wilcom 依据 | DrawFew 现状 | 做法 | 成本 |
| --- | --- | --- | --- | --- | --- |
| D1 ✅ | **Auto Hoop（自动分框）** | `Auto Hoop`、`&Hoop` | 无（超出花框只能自己缩小设计） | 花框选择（100×100 / 130×180 / 160×260 / 200×200）+ 按成品尺寸算分幅（重叠 10 mm，最后一幅贴边）+ 统计栏一句话结论 + 预览橙色接缝虚线；顶栏「分幅导出」按幅拆针迹、每幅一个 PES（面板中心 3 mm 对齐十字、只带本幅用到的线色）。未做：帽位/夹框的非矩形可用区域 | `hoop.ts`（`planHoops` / `describeHoop` / `HOOPS`）、`split.ts`（`splitByPanels` / `slicePanel` / `registrationCross`），App 的「花框」一排与「分幅导出」 | 中 |
| D2 ✅ | **空走优化** | `Travel by Object/Color/Trim`、`Automatically sequence and group like embroidery objects` | 已做：`design.ts` 的 `optimiseSequence`（按色分簇后每轮挑最近的一簇）+ `sewNearest` 簇内最近邻 + `minStitchEu` 去碎针；`fill.ts` 的按“带”连链 + `mergeChains`（候选按距离逐个试）+ 裸布判据；`mask.ts` 的 `fillCoveredHoles` 垫绣填孔（被后绣色块盖住的孔并入填充区与底线轮廓）；`route.ts` 的 `bridgeAroundHole` 绕孔走线；默认样图空走 608 → 500 → 265 mm，西瓜 6 色跳针 895 → 51、空走 1,207 → 262 mm（Wilcom 3 色/5,827 针/6 跳/488.7 mm） | 跨簇 2-opt（当前是贪心最近簇，不是最优解） | 小 |
| D3 ✅ | **更多格式 + 预览** | `Send to Stitch Manager` | PES / JEF / DST / DSB / PEC | 加了 EXP / VP3 / XXX 三种写出器（`exp.ts` / `vp3.ts` / `xxx.ts`），全部经 pyembroidery 回读校验（`npm run verify` 覆盖八种格式）；缩略图预览仍由顶栏格式按钮 + 针迹预览承担 | `src/core/format/*.ts`，`scripts/make-samples.ts` + `scripts/verify_formats.py` | 小 |
| D4 ✅ | **面料密度预设** | `Row Spacing`、`Auto Underlay` | 行距是全局一个值 | 按面料（汗布/卫衣/帆布/皮革/毛巾）给行距、针距、打底、补偿的组合预设，和「针法方案」分成两条独立的轴 | `fabrics.ts` + `App.tsx` 的「面料」一排 | 小 |

## E. 图像导入（位图侧）

| # | 功能 | Wilcom 依据 | DrawFew 现状 | 做法 | 成本 |
| --- | --- | --- | --- | --- | --- |
| E1 ✅ | **保边平滑 / 自动色阶** | `AutoAdjust`、`GaussianBlur`、`fast_nlmeans_denoising`、`SegmentByMeanShift` | 已做：量化前两遍双边滤波 + 自动色阶；色阶只对照片生效（6bit 色桶 ≥300 才拉），插画跳过 | `preprocess.ts`，UI 开关「图像预处理」 | 小 |
| E2 ✅ | **自适应最小色距** | `CalculateDefaultMinColorDistances`、`ColorReductionRule` | 已做：调色板里 ΔE 小于阈值的两色合并成一个线色 | `quantize.ts` 的 `mergeCloseCenters`，UI 滑块「合并相近色」 | 小 |
| E3 ✅ | **小区域并入邻色** | `MergerBitmapAreasToNearestColorNeighbor`、`MergerBitmapAreasToLargestNeighbor` | 已做：小于面积阈值的碎块并进 Lab 最近的邻块，不再直接丢弃 | `region.ts` 的 `absorbSmallComponents` | 小 |
| E4 ◐ | **亚像素边界** | `?ExtractContour@MarchingSquares@WCV` | 像素格追踪 + 1–3× 超采样 | 原型已写（`marching.ts` 的 `traceSubPixel`，单独测量时圆盘误差 <1.25px、方块顶点落在格线上），但**没有接入**：DrawFew 的区域是按各自包围盒裁的，形状必然贴裁边，补边后的覆盖率场在裁边处掉到 0.44（<0.5），环会在那儿断开——`smoothContours` 已回退到 `traceMask`。Wilcom 是对整幅图取等值线，不受此限；要接的话得改成「全图一次 marching，再按区域裁」，属于重构 | `marching.ts`（未接线） | 中 |
| E5 ✅ | **α 通道当背景** | `?CreateTransparencyMask@Dib`、`GetTransparencyColor` | 已做：`quantize` 的 `alphaThreshold`（默认 128，alpha 低于它的像素不进调色板也不成区域）+ 照片模式把 `luma >= 0.9` 的白底也置透明 | 只支持「阈值判透明」，没有按 alpha 做半透明羽化 | 小 |
| E6 ✅ | **照片绣（密度场）** | `PhotoFillDynamic::EstimateStitchDensityGivenRes`、`PhotoStitchObject`、`Color Photo&Stitch` | 无；照片只能先减色再填充 | 亮度→密度场：行距随局部亮度变化（暗处 0.75×行距、亮处 1 + 3.2× 行距），沿行步距也按亮度伸缩；照片模式自动 5 个灰阶、关渐变/打底、把 ≥0.9 亮度当无针区裁掉 | `photo.ts`（`luminanceField` / `sampleLuma` / `generatePhotoFill`），UI「填充方式」选 照片 | 中-大 |

## 不建议搬

- **字母 / Monogram / Bling / Sequin / Chenille / Coil**：各自是一整套专用对象与模具库，收益集中在商业印花，与「图片转刺绣」的主线无关。
- **完整 digitizing 工作流**（手工描稿、节点建模、成形工具）：那是另一款软件，搬进来会重写整个 UI 模型。
- **3D Warp**：需要网格变形与光照模型，投入产出比最差；真要做也应该放到导出之后做。

## 建议的落地顺序

1. **先做小项打包**（A8 剩余部分 + D2 空走优化）：改动小、每张图都受益。— 已落地，空走 −18%、剪线 −43%
2. **再做 Turning Satin**（A1）：宽弯色块的观感提升最大，但要先有 A6 的角度线基础。
3. **然后放射 + 图案填充 + Trapunto**（A5 / A7 / B1）：三种「换一种填充语言」的选项。— 已全部落地
4. **最后节点编辑 / 手工改针 / Auto Hoop**（C1 / C4 / D1）：这一层是把工具变成工作台，工程量大。

## 验收方式

每条落地都按同一套走：

1. `npx tsc --noEmit`、`npx vitest run` 全绿，新逻辑要有针对性的测试（不测「跑通」，测边界）。
2. `npm run build` + `npx electron scripts/electron-smoke.cjs`，确认导出仍然对得上 pyembroidery 回读。
3. 用 `tmp/preview-source.png` 与真实照片各截图一次，对比针数、空走、剪线、耗时四个数字，并肉眼看边缘与密度。
4. README 的参数表、原理段、限制段同步更新；本文件与 `wilcom-notes.md` 标上状态。
