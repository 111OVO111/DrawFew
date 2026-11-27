# Wilcom 逆向笔记：哪些算法值得搬过来

对 D:\Software\wilcom\EmbroideryStudio_e4.2 做的静态侦察（PE 导出表 + 字符串），以及最后落到本项目的三项改造。写下来是因为「Wilcom 为什么好用」这件事本身有信息量：它的好用不在某个神秘公式，而在填充被拆成了好几层，每层都有独立参数。

## 1. 侦察方法与证据

只做静态分析，没有运行、没有调试附加。工具是自带的 python 3.11 + pefile + capstone：

- `tmp/wilcom/scan.py`：读 PE 头、节表、导出/导入，抓 ASCII 与 UTF-16 字符串，输出到 `tmp/wilcom/out/<dll>.strings.txt` 与 `pe-summary.json`。
- `tmp/wilcom/ui_strings.py`：按文件内偏移顺序打印字符串，围绕关键词带 ±18 条上下文——对话框的字段顺序常常能这样还原出来。

关键二进制：

| 文件 | 大小 | 角色 |
| --- | --- | --- |
| ES.EXE | 18.2 MB | 主程序（MFC + CEF 界面） |
| MOD1.DLL | 8.01 MB | 三千多个导出，各类 Fill / Underlay 的实现主体 |
| IMPORT.DLL | 9.79 MB | 各格式读入 |
| GEOMETRY.DLL | 4.73 MB | 几何、BitMatrix::Fill、中轴骨架 underlay |
| DESVIEW.DLL | 4.59 MB | TrueView 仿真渲染 |
| EZSTITCH.DLL | 4.51 MB | 自动分解与走线顺序 |
| DIALOG.DLL | 5.98 MB | FillTab / StitchesTab 属性页 |

## 2. Wilcom 的填充是怎么搭的

导出名把架构说得很清楚：**Fill 类 + 属性集 + Underlay 层**，三者分开。

```
TatamiFill(TatamiFillPropertySet)      // 面填充本体
TatamiUnderlay / DoubleTatamiUnderlay  // 打底
ZigZagUnderlay / EdgeRunUnderlay / CentreRunUnderlay / DoubleZigZagUnderlay
UnderlayLayer / UnderlayGenerator / AreaFillUnderlayGenerator
TatamiUnderlayGeneratorV
ComplexFillGroup(ComplexFillValues)    // 复合填充（角度线/分块）
TurningFillGroup(TurningFillValues)    // Turning Satin
ContourFill / RippleFill / ProgramSplitFill
```

几个有意思的点：

- `?SetType@TatamiFill@@QEAAXW4TatamiCeedType@@@Z` 的枚举叫 `TatamiCeedType`，几乎肯定是从 Seed（种子/起始相位）来的拼写。也就是说榻榻米的「起始针位」是一个显式类型参数，不只是 offset 数值。
- 每个 Fill 都有一份 `XxxFillPropertySet`，通过 `?CreateProps@XxxFill@@UEBA?AVPSharedFillPropertySet@@XZ` 造出来；对话框再用 `GetControlProps` / `GetPropsFromNonCommonControls` 把控件映射回属性集。属性集字段没有独立 setter 导出（多半内联），所以没能从导出表直接读出字段顺序——这也是后面没有继续挖偏移的原因：收益递减，而已知参数足够复现效果。
- GEOMETRY.DLL 有 `DMUnderlayGraph` / `DMSkeletonInterface`，这是**中轴线（medial axis）打底**：细长转弯处沿骨架走，不会在拐角堆针。这是本项目目前没有的一层。
- `ProgramSplitFill` 的 `?SetRowSpacingAndOffset@@QEAAXJJ@Z` 把「行距」和「行偏移」当成一对参数，说明分块填充里行相位是分块自洽的，不是整图一个相位。

ESRES.DLL 里的说明文案直接对上了填充类型表：

- `Centerline: Fill large areas with Tatami stitching, preserving any holes.`
- `Outline: Fill large areas with Tatami stitching, ignoring any holes.`
- `Double Tatami`、`Tatami Fill Object with Holes`
- `Create perspective and shading effects with stitch spacing varying between dense and open fill.`（透视/明暗靠**行距渐变**做出来）
- `Max stitch:` / `Min stitch:` —— 针长是区间约束，不是单一值

## 3. TrueView 仿真的输入

DESVIEW.DLL 的渲染入口：

```
?RenderStitchRanges@StitchRenderer@TrueViewRenderer@@QEAAX
    PEAVWinDib,                                  // 目标位图
    AEBV?$SimpleIndexedList@UStitch@TrueViewRenderer@@@@,  // 针迹列表
    AEBVIntegerRect@@,                           // 视口
    AEBVGraphicSpace@@,                          // 坐标变换
    AEBUThreadDescriptor@2@,                     // 线（颜色 + 光泽/粗细）
    AEBUSceneDescriptor@2@@                      // 场景（布料 + 光照）
```

配套还有 `SetShowFabric`、`SetShowProduct`、`DesignViewOptions`、`ThreeDSysFrameView`。

结构上就三件事：**线的描述 + 场景的描述 + 针迹列表**。渲染器不关心设计语义，只把针迹当有粗细的线段画在带纹理的布上，再叠光照。本项目照这个拆分实现即可，不需要 3D。

## 4. 图像导入：位图处理是独立的一层

不是"读进来就描"，而是先把位图做成一个中间结构（区域 + 边界曲线 + 代表色），再转成对象。证据是一整族符号：

**预处理（IMAGEPROCESSING.DLL，OpenCV 封装）**

```
?AutoAdjust@ImageProcessing            // 自动色阶
?GaussianBlur@ImageProcessing          // 去噪
?ApplyCannyEdge / ?ApplyLaplacianEdge  // 边缘（给描边用）
?ApplyKMeansColorReduction             // 颜色减到 K 个
?ApplySimplifyColorReduction           // 按色距合并相近色
?ClampSize(...Interpolation)           // 缩放（带插值模式）
?Transform(CVImage, AffineTransform)   // 仿射
g:\views\es4.2\opencv\modules\photo\src\fast_nlmeans_denoising_invoker.hpp
Autotrace call
```

路径里带着 `photo/src/fast_nlmeans_denoising`，说明它连非局部均值去噪都编进去了——这是给手机照片、JPEG 噪点准备的。

**减色与分区（IMAGE.DLL）**

```
ColorReductor::DoColorReductionToNumber / DoColorReductionAuto / DoColorReductionToChosenColors
ColorReductor::CalculateDefaultMinColorDistances(EColorSpace, ...)   // 默认色距按色彩空间算
DibController::CreateReducedColorsDibKMeans / ...MeanShift / ...Simplify
ThresholdingIntoBlackAndWhite / ...IntoBlackAndColor
MergerBitmapAreasToLargestNeighbor / ...ToNearestColorNeighbor / ...ThisToThat
AllAreasAllBoundaries(FringeParams) / NodeGridBoundaryList
```

`CalculateDefaultMinColorDistances` 很关键：**"多近算同一个颜色"不是固定阈值，而是按色彩空间推出来的**。`Merger...NearestColorNeighbor` 是面积合并规则：小块并进颜色最接近的邻居，而不是直接丢掉。

**矢量化（IMAGE.DLL + WILCOMCV.DLL）**

```
AllBoundaryGenerator::CartoonGenerateBoundaries / GenerateBoundaries
ImageVectorisationResult::NumberOfAreas / GetAllAreaBoundaries / GetAreaColorAndCurveListFromPoint
IMAGE.DLL: ?ExtractBoundaries@WCVToolkits   ?ConvertToPolygon / ConvertToPolygonArea
WILCOMCV.DLL: ?ExtractContour@MarchingSquares@WCV
WILCOMCV.DLL: ?SegmentByMeanShift / SegmentByMeanShift_ColorNum
```

边界用 Marching Squares 提（亚像素），不是沿像素格走——这就是它边缘看起来"顺"的原因。

**界面入口**

```
Auto Trace to &Vectors...        // 位图 → 矢量/对象
CartoonImageCleanupDialog        // 卡通图清理对话框（MOD1: ParamsCartoonProcessing）
PhotoPageDialog / ScanTwainDialog / ImageFileOpenDialogBase::UpdatePreview
Color PhotoStitch / Photo &Flash / Create whole embroidery designs from photographs.
```

**照片绣是另一条路（MOD1.DLL）**

```
PhotoStitchObject(PhotoValues, ModelImageObject, ColorAndPaletteIndexList)
PhotoFillSatin / PhotoFillDynamic / PhotoFillContour / PhotoFillPredefined
PhotoFillDynamic::EstimateStitchDensityGivenRes(StitchCriteria, GeoRect, LongPoint)
```

`EstimateStitchDensityGivenRes` 这个名字把原理说完了：**按图像在该点的信息估行距/密度**——亮的地方稀、暗的地方密，再加角度变化，就有了照片的灰阶。这不是"把图分成色块"，而是"把图当密度场"。

对本项目的差距（DrawFew 已有 k-means++ Lab、3×3 多数投票、连通域、追踪 + Chaikin、1–3× 超采样）：

| 阶段 | Wilcom | DrawFew 现在 | 差距 |
| --- | --- | --- | --- |
| 预处理 | 自动色阶 + 高斯/非局部均值去噪 | 无 | 偏暗照片、JPEG 噪点会直接变成碎色块 |
| 减色 | KMeans / **MeanShift（保边）** / Simplify + 自适应色距 | k-means++ Lab，固定阈值 | 量化前没有保边聚类，同色区域不易连片 |
| 小区域 | 并到最近颜色/最大邻居 | `minRegionRatio` 直接丢弃 | 丢掉的小块在成品上是缺口 |
| 矢量化 | Marching Squares（亚像素） | 像素格追踪，靠超采样缓解 | 加超采样 = 慢；换亚像素 = 又稳又快 |
| 背景 | 透明色 + α 遮罩 | 四角同色才认背景 | 带 alpha 的 PNG 会漏 |
| 照片 | PhotoFillDynamic（亮度→密度） | 无 | 整条"照片绣"能力缺失 |

## 5. 已经落地的功能

清单与状态见 [wilcom-roadmap.md](wilcom-roadmap.md)；这里只记「为什么这么做」和实现要点。

### 5.1 榻榻米针位交错（`stitchOffset`）与行距抖动（`rowJitter`）

`src/core/image/fill.ts` 里每行针位原来是 `ceil(len / stitchLength)` 均分，所有行从形状边缘起算，于是相邻行的针位**天然对齐**，绣出来是一道道竖棱（ribbing）。Wilcom 的 A/B/C（0、⅓、⅔ 针距）就是干这个的。

现在的实现对每行加相位：

```ts
const phase = (((params.stitchOffset ?? 0) * r) % 1) * pitch;
```

行首仍是形状锚点（保证贴边），行尾落在 `span.s1`，中间的针按相位落点。

`rowJitter`（0..0.5，默认 0.2）再叠一层确定性噪声，把行距从死板的等距变成轻微不规则，观感更像真实绣线：

```ts
function rowNoise(row: number): number {
  const x = Math.sin(row * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
```

用哈希而不是 `Math.random()`，是因为同一张图必须每次导出同样的针迹（可复现、可比对、可写测试）。

### 5.2 点填（一次点击选中整块）

原手动选区只有魔棒：按颜色相似度洪泛，遇到渐变、软阴影就断在半路，剩下半块要拿画笔补——正是用户抱怨的那点手工活。

`src/core/image/region.ts` 的 `growRegion()` 换了判据：一个像素被纳入要同时满足

1. 离**种子色**不超过 `tolerance * 2.2`（防止长到别的图形上去）；
2. 离**它生长来源的那个像素**不超过 `max(3, (100 - edge) * 0.9)`（所以渐变不是墙，而描边那种硬跳变是墙）。

4 连通，理由和魔棒一样：8 连通会从抗锯齿线稿的一像素斜缝漏出去。收尾三步：`ignoreHoles` 时用 `fillEnclosedHoles()` 把内部洞缝上、`rim` 像素的方形膨胀盖住抗锯齿缝、`dropSmallBlobs()` 清掉碎点。线程色取**选中区域的平均色**而不是种子点颜色——点到的往往正好是渐变的一头。

界面上它就是「点填」，排在手动画布的第一个工具。

### 5.3 真实感仿真（仿 TrueView 的三件套）

`src/ui/StitchView.tsx` 加了 `realistic` 分支，一个开关切换两种画法：

- **布**：`paintFabric()` 画深灰底 + 2.5dp 网格的经纬亮暗线 + 径向暗角。原来那圈「深色背景 + 网格」其实就是在模拟布纹，只是太糊。
- **线**：同色连续的针迹段合成一条 `Path2D`（按 run 批量，不是一针一描），一次 flush 画三层——偏移的暗色描边当阴影、实色本体、偏移的虚线段当高光。高光色是本色向白混 0.62。
- **第三层（光照）** 由暗角和阴影偏移共同暗示，没有真的光源。

![仿真实景](sim-realistic.png)

![平面预览](sim-flat.png)

差别不在颜色，在于每块填充有了起伏：榻榻米的行、包针的棱都能看出来。这也是 Wilcom 仿真看起来「像绣的」的原因——它画的不是路径，是**有宽度的线**。

![点填选中](smart-select.png)

### 5.4 打底升级：边缘走线 + 中心线（A3）

原打底只有「角度 +90°、行距×2.2、针距×1.35」的直线网：方正色块够用，细长条和弯钩就露馅——直线网在窄处几乎没东西，在拐角处又堆针。

现在 `generateUnderlay()` 分三层，顺序照 Wilcom 的 `EdgeRunUnderlay` → `CentreRunUnderlay` → 填充：

1. **边缘线**（`generateEdgeRun`）：轮廓按行距重采样，每点试两个法向 × {inset, inset/2} 四个候选位置，取落在块内的点；找不到就断线（不硬连，避免横穿空白）。作用是把边缘先钉住，主填充收缩时边界不塌。
2. **中心线**（`generateCentreRun`）：用 `regionAxis` 的主轴，沿轴每 0.9×针距取一条法线的**最宽跨段中点**连成线。只对细长形状有意义，所以先判 `majorExtent / minorExtent >= 1.8` 且 `majorExtent >= 2×针距`，否则直接返回空。
3. **稀疏垂直填充**：原来的直线网，但 `pullCompensation: 0`——打底不需要补偿，补偿是给面线的。

开关是「打底走线」，关掉就退回旧行为（只留第三层）。

![打底与补偿](quality-stitch.png)

### 5.5 收缩补偿（A2）

绣线有厚度，绣完比矢量路径宽一圈；不补偿的话相邻色块之间会鼓起来互相压住，浅色块上尤其明显（深色透出来一圈）。

`pullCompensation` 是「让针迹往外让多少」（px），两处生效：

- **平绣**：`inset` 先减补偿，但 `Math.max(0, ...)` 兜底——内缩量不够时不能变负，否则针跑出形状。
- **包针**：弦的两端各放宽，`from = max(bestStart + pull - compensation, -halfMinor)`、`to = min(bestEnd - pull + compensation, halfMinor)`，并夹在形状最小半径内。

UI 是一个 0–0.6 mm 的滑块，默认 0.15 mm。默认值偏保守：棉布 40wt 线大概就这个量级。

### 5.6 起收针锁定（A8）

线头不锁会散。`design.ts` 的 `pushLock()` 在每块**起针和收针**各发三针回针：`steps = [1, -1, 0.5]`，长度 0.6 mm，方向取首段/末段方向（收针反向）。起针锁完补一针 jump 回到起点，收针锁完 needle 停在最后一针上，下一块照常从既有位置继续。

块内路径太短（`stitched === 0` 或没有 `lastDir`）就跳过，避免在碎块上把针迹搅成一坨。

### 5.7 图像预处理（E1）与色阶门控

`src/core/image/preprocess.ts` 两步：

- **自动色阶**：亮度直方图两端各裁 0.4% 求 lo/hi，做 256 项查表拉伸。
- **保边平滑**：单遍双边滤波，色距权重查表（`Float32Array(3*255*255+1)`），空间权重 `exp(-(dx²+dy²)/(2σs²))`，默认 radius 1、跑 2 遍、range 26。alpha < 8 的像素跳过。

顺序上必须在**去背景之前**：反过来的话平滑会把背景色抹进设计边缘，量化的到第一圈就会选错。

色阶第一版是无条件拉伸，结果把样张的 10 个专色全改了（`#edc347` → `#e4b600`），按颜色找块的测试直接失败——**操作者选定的专色不该被自动拉伸改写**。现在的门控按 6bit 每通道颜色桶计数：

```ts
shades.add(((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2));
if (shades.size < 300) return null; // 插画几十个桶，照片几千个桶
```

样张实测 4bit 26 / 5bit 43 / 6bit 77 个桶 → 跳过；真实照片远高于 300 → 拉伸。代价是「低饱和但仍是照片」的图可能被误判成插画，这是已知限制。

### 5.8 相近色合并（E2）

Wilcom 有 `ColorReductor::CalculateDefaultMinColorDistances`——「多近算同色」是按色彩空间推出来的，不是拍脑袋的常数。这里对应 `quantize.ts` 的 `minColourDelta`：k-means 收敛后，把 Lab 距离小于阈值的两个中心按**样本数加权**合并成一个，反复直到没有可合并的。

好处是省换色：两个肉眼几乎分不出的色变成一个线色，少一次停车换线。手选 palette 时不合并——用户点名要的颜色不该被动。

### 5.9 小片并入邻色（E3）

原来小于 `minRegionRatio` 的碎块直接丢弃，成品上对应一个缺口，两侧色块在缺口处挨着，边界就毛。Wilcom 的做法是 `MergerBitmapAreasToNearestColorNeighbor`：并进颜色最近的邻居。

`region.ts` 的 `absorbSmallComponents()` 按这个思路：4 连通标号 → 面积小于阈值的块统计它接触到的颜色 → 选 `labDistance - min(2.5, weight*0.25)` 最小的那个改写（面积越大越倾向同色，避免小片被远处的近似色吸走）。默认跑 2 轮：第一轮并掉的块会影响第二轮。

透明索引 255 只参与标号、不被吸收——背景不该被染上颜色。

### 5.10 放射 / 螺旋 / 图案填充（A5、A7）

Wilcom 把这三样做成独立的填充对象（`Radial Fill`、`Spiral`、`Motif Fill` / `Cross Stitch`），共同点是**不用平行行**：大块单色区绣平行行会像灯芯绒，针迹方向一变就是一道接缝。

- `generateRadial()`：圆心取区域质心（`regionCentroid`），按 `rowSpacing` 一圈圈往外，每圈按 `stitchLength / 半径` 决定角步长（弧长恒定，所以外圈针距不会变稀）。遇到孔或出界就断开——不会横跨空白。
- `generateSpiral()`：一条阿基米德螺线 `r = spacing · θ / 2π`，转一圈正好推进一个行距。整块面积是一根线绣完，内部几乎不空走。
- `generateMotif()`：按角度旋转的网格，每格绣一个十字/菱形/网格单元；**整单元判定**——只要四个点有一个落在形外就整格不绣，边缘因此是干净的锯齿而不是被切一半的花。

三者都走同一条路径：`pipeline.ts` 的 `fillByStyle()` 在填充分支里按 `options.fillStyle` 选生成器，打底与轮廓不变。UI 在「针迹」组加了一排 `填充方式` 芯片。

实测（`tmp/preview-source.png`，100 mm 宽）：

| 填充方式 | 针数 | 空走 | 剪线 | 耗时 | 观感 |
| --- | --- | --- | --- | --- | --- |
| 榻榻米 | 4,113 | 500 mm | 4 | 146 ms | 基线，通用 |
| 放射 | 5,439 | 689 mm | 9 | 166 ms | 圆/眼睛/光晕最好看，矩形会变成横向弧带 |
| 螺旋 | 4,442 | 599 mm | 7 | 115 ms | 圆形几乎完美，矩形会碎成多段 |
| 图案 | 2,277 | 875 mm | 11 | 119 ms | 最省线、有纹理感，但会透出布 |

![放射填充](fill-radial.png)
![螺旋填充](fill-spiral.png)
![图案填充](fill-motif.png)

### 5.11 绗缝浮雕 Trapunto（B1）

`Trapunto on/off` 是 Wilcom 仿真里的一个观感开关：同一份针迹，打开后色块看起来是垫起来的。真做绗缝是工艺（绣轮廓、塞棉、再压线），仿真只需要骗过眼睛——**隆起感来自投影**，不是来自针迹本身。

`StitchView.tsx` 的 `trapunto` 分支把每条 run 的第一层从「硬偏移阴影」换成 `shadowBlur = 2.4 × 线宽`、`shadowOffset = (0.4, 1.1) × 线宽` 的柔和投影，同时把线本体加粗到 1.35 倍：影子铺得比线还宽，相邻行叠在一起，整块就变成一个鼓包的轮廓，而不是一排各自浮着的线。高光层保留，只是收窄到 0.34 倍——隆起的东西高光不该太碎。

开关只在`仿真`打开时出现（平面视图谈不上升起），两者共用一个 `lastLook` 槽位，切任一开关都会整屏重绘——否则会在旧画布上叠一层。

![浮雕](trapunto-on.png)

### 5.12 轮廓填充 Contour / Echo（A4）

`Contour` 不是「沿轮廓描一圈」的走线，而是一种填充：一圈圈往里的等距环。它适合环带、月牙、卷曲的形状——这些形状用平行行填，行会在边缘以很小的角度切开，留下一条条尖细的废料区。

关键点是不用「多边形内缩」来算环：内缩在凹形上会自交。这里用 `insideDistance()` 求整块的**精确欧氏距离变换**（Felzenszwalb–Huttenlocher：先列后行，各做一次一维抛物线下包络），距离 ≥ k×行距 的等值线就是第 k 圈——凹形、分叉、孔洞都自然处理。两个容易踩的坑都写在代码注释里：

1. 距离变换必须**在四边补一圈外部像素**再算。区域是按包围盒裁出来的，一个实心矩形内部根本没有「外部像素」，距离会一直是无穷大，环的数量失控（实测某色块算出 1,037 条路径、4,729 针）。补边后同图从 22,819 针降到 3,695 针。
2. 用 1/√2 的 chamfer 近似会把等值线拉成八角形，40 mm 的圆上就是八个明显的折角；换成精确 EDT 后环才是圆的。

环本身用 `traceMask` 取出、`simplifyClosed`(容差 ≈ 行距×0.45) + Chaikin 2 次平滑，再按**该环自己的直径**缩短针距（弦高 `L²/8R` 保持在 0.3 mm 内），否则小环会变成多边形。靠近中轴时等值线会退化成一条扁平带，描出来是来回画的涂鸦——所以在厚度不足 3 行时停手，剩下的核心用平绣行补齐（`generateFill`）。

实测（`tmp/preview-source.png`）：轮廓 5,070 针 / 空走 356 mm / 3 次剪线 / 142 ms，对比榻榻米 4,113 / 500 / 4 / 146 ms——空走反而少了三成，因为环是一圈圈绣的，跳线距离短。

![轮廓填充](fill-contour.png)

### 5.13 多角度填充（A6）

Wilcom 的 `Add Stitch Angles` 是在对象内部画角度线，把一块切成几块，每块各用各的角度。用途只有一个：弯的色块。一块弯月牙用一个角度填，靠近两端的行几乎与边缘平行——外侧针挤成一堆，内侧拉开成扇形缝。

`multiangle.ts` 把这件事自动化：沿主轴把区域切成若干片，每片用「窗口法」测自己的方向，再按这个方向排行。三个判断决定了它不添乱：

- **形状要够细长**。判据用 `主轴长度 ÷ 平均厚度`（`area / majorExtent`），小于 2.5 直接退回单角度。圆和方块切成片只会让每片的轴更随机，还会留下接缝——实测样图里圆和绿方块的比值在 1.3 和 2.1，都退回了。
- **方向要真的转**。切片角度极差小于 0.2 rad（约 11°）时也退回单角度，否则直条只是被切出几条接缝，针迹完全一样。
- **每片的方向不能靠自己量**。一片只有「一个行距宽 × 形状厚度」，长宽接近，自身协方差轴常常指向横穿形状的方向（第一版就是这样，直条被填成竖行）。改成以该片为中心、沿主轴各扩 1.4 个片宽的窗口来测方向：窗口跨几片、能跟着弯走，又有清楚的长边。

切片之间重叠**一整行**，因为两种角度在硬切线上相遇时各自都会躲开对方，留下楔形空隙。

实测（`tmp/crescent.png` 的月牙，480×360）：榻榻米 5,298 针 / 空走 531 mm，多角度 5,495 针 / 空走 475 mm——针多 4%、空走少 10%，但两端的行顺着月牙走了，边缘不再扇形拉稀。接缝仍然看得见（切线上那一条），这是角度切分的固有代价。

![月牙：单角度](crescent-tatami.png)

![月牙：多角度](crescent-multi.png)

### 5.14 之字边 Turning Satin（A1）

Wilcom 的 `Turning Satin Object` 是把一块「填充对象」标签成 `Turning Satin`：填充不再排行，而是沿形状外扩一圈圈**之字**（satin），外沿整齐、粗细跟着形状走。它的难点在字符串里写得很直白——`Even out stitch density along inside and outside edges`：弯的外侧弧长、内侧弧短，按固定法向步进会让内侧堆针、外侧拉稀。

`turning.ts` 的 `generateTurningSatin` 现在会**一圈圈往里铺**（填「之字边」）：

- 第 k 带的起点不是原轮廓，而是 `距离 == k × 带宽` 的等值线——band 2 就是 band 1 没盖住的那一圈的轮廓。带数由最深处决定：`bands = floor((peak - coreReserve) / width)`，`coreReserve ≈ 0.9 带宽`，也就是中间永远留一小块给平绣。
- 内轨不用几何内缩（凹角会翻折），而是用 `5.12` 里的**距离场梯度**：从每个轮廓点沿梯度方向（永远指向中轴）逐步内走，遇到 `距离 ≥ (k+1) × 带宽` 就落一针。rib 因此始终垂直于边缘，拐角处也不会交叉。
- 内外轨都按 `pullCompensation` 各向外/向内让一点，和 satin 的补偿一致。
- 比带宽还窄的地方找不到内点，整条 rib 跳过——不会把针扎到布外。窄于「一带 + 核心」的形状只出一带。
- 剩下的核心（`距离 ≥ 带数 × 带宽`）用 `generateFill` 补平绣。

一个必须记住的参数：**rib 的步进是行距，不是针距**。第一版用 `stitchLength`（4 mm）时，之字被拉成稀疏的人字纹，全图只有 2,712 针，看起来像「错误的填充」；改成 `max(1.2, rowSpacing)`（≈0.4 mm）后才成为真正的 satin。

实测（`tmp/preview-source.png`，带宽 = 包针最大宽度 2.2 mm）：单带时代 7,445 针 / 空走 365 mm / 4 次剪线；多带铺满后 **9,029 针 / 空走 489 mm / 4 次剪线 / 177 ms**，对比榻榻米 4,113 / 500 / 4 / 146 ms——针数翻倍（satin 本身密），空走仍略短，边缘一圈是包边而不是被切断的行。

![之字边填充](fill-turning.png)

![之字边放大：多带 + 核心平绣](turning-zoom.png)

**还没做**：分叉/自交形状的拓扑处理、内外弧按 1/r 校正针距（弯得厉害时内侧仍会偏密）。

### 5.15 骨架打底（A3）

Wilcom 的中轴骨架在导出表里叫 `DMSkeletonInterface`，用途只有一个：给细长、会拐弯的形状打底。之前这些块用的是「中心线」——沿主轴画一条过质心的直线。对直条没问题，对弯的色块（月牙、字母弧、飘带）这条直线会横穿形状，从一侧穿到另一侧，既不在布料的受力处，还会在成品上留下一道直的光带。

`src/core/image/skeleton.ts` 用细化（Zhang–Suen）求真正的中轴：

- 细化保持拓扑：分叉还是分叉，环还是环，所以 L 形、T 形、月牙都能得到贴合形状的骨架线，而不是一条捷径。
- **必须在补了一圈的栅格上做细化**。区域是按包围盒裁的，直接在原地细化，最外圈像素永远删不掉，骨架会跟边框焊在一起，走出来是一条绕边的乱线（实测中心线变成 y 4..36 的抖动路径）。
- 骨架是一像素宽的图，按节点度数走成折线：先从端点（度数 1）出发，再处理剩下的分叉与闭环——这样分叉会被拆成几条线，而不是一条在交叉点上拐弯的线。
- 走成折线后用 `simplifyOpen(0.75)` 去阶梯，再按 `针距 × 0.9` 重采样；短于 `针距 × 1.2` 的碎片丢掉（细化会在末端留小尾巴）。

什么时候用它有门控：判据是「主轴长度 ÷ 平均厚度（面积 ÷ 主轴长）≥ 2.5」。圆、方块这类没有长轴的形状，骨架是中间一个十字，补强不了任何东西，这时仍走原来的中心线（`generateCentreRun`）。

实测（`tmp/crescent.png` 月牙，同参数）：中心线 5,298 针 / 空走 531 mm / 9 次剪线；骨架 5,364 针 / 空走 448 mm / 11 次剪线——**空走少 16%**，因为打底线跟着弧走、跳线更短；代价是骨架会分成几段，剪线多两次。

![骨架打底](skeleton-underlay.png)

![原中心线](centre-run.png)

### 5.16 亚像素边界（E4，原型未接入）

Wilcom 的 `WCV::MarchingSquares::ExtractContour` 是在整幅量化图上取覆盖率等值线，所以它的边界点落在半像素以下，圆不会被画成 45° 台阶——也就不需要靠放大图片去补精度。

`src/core/image/marching.ts` 按同样的思路实现了 `traceSubPixel`：3×3 覆盖率场 + 16 种角配置 + 鞍点用格心值消歧 + 端点按「最接近直线」续接。单独测都通过：方块一条闭合环、顶点落在格线上（4..35 而不是贴 5/6）、两个分离方块得两条环、环带得内外两条环、圆盘平均半径误差 <0.75px。

但它**没有接进主线**，原因是一个结构性差异：DrawFew 的区域是**按各自包围盒裁好的**，形状必然贴着裁边。补一圈空格后再 marching，裁边像素的覆盖率只有 4/9 ≈ 0.44（3×3 里只有四个邻居在形内），低于 0.5，于是等值线在裁边处塌陷——实测一个 240×240 的实心方块只描出半圈（484 点、面积 29,514，应为 960 点、57,600）。把 `smoothContours` 切过去之后，`manual.test.ts` 的两条和 `pipeline.test.ts` 的一条立刻炸（`blockFromMask` 返回 null、贴框底座的 placement 环穿过中间镂空）。

结论：要么改成「全图一次 marching、再按区域裁」，要么在裁剪时保留一圈上下文——都属于重构，不是加个开关能解决的。当前保留 `traceMask`（像素角 + Chaikin），边缘精度仍用 `precision` 超采样换。`marching.ts` 连同 5 条测试留在仓库里，作为下次接线的起点。



### 5.17 面料密度预设（D4）

Wilcom 的密度设置里带一份面料清单，同一张图换个面料就是另一套行距/补偿/打底。DrawFew 原来只有全局的一个行距，「针法方案」那排预设又把密度和画风绑在一起（卡通平涂顺手把行距设成 0.4），于是「这张图很好，但客户要用卫衣布」没法表达。

拆成两条轴：

- **针法方案**（`presets.ts`）回答图是什么：色数、渐变、包针阈值、走线判据；
- **面料**（`fabrics.ts`）回答绣在什么布上：行距、针距、打底（含骨架）、收缩补偿、最短针、包针最大宽度。

`fabrics.ts` 里是五套：汗布（0.4 mm 行距、0.2 补偿）、卫衣布（0.45 / 0.2）、帆布（0.5 / 0.1）、皮革（0.55、**关打底**、最短针 0.8 mm）、毛巾布（0.35 / 0.3）。皮革关打底不是偷懒：皮革的针孔不会自己合上，打底等于多扎一遍孔。

一个必须处理的细节：两轴共享 `rowSpacingMm`、`stitchLengthMm` 这些字段，切面料会把「针法方案」的匹配打破，界面上就会冒出「自定义」——图没变却说自己手调过，很误导。所以 `matchPreset` 现在**忽略 `DENSITY_KEYS` 里的字段**，只比画风参数；面料那一排单独用 `matchFabric` 比密度。实测截图里两排能同时亮（「智能默认」+「皮革」）。

实测（`tmp/preview-source.png`，100 mm）：默认 4,113 针 / 空走 500 mm / 4 次剪线；皮革 1,872 针 / 327 mm / 4 次剪线——针数掉一半是行距和针距一起放宽、并且关掉打底的结果，符合皮革少扎针的意图。

![面料：默认](fabric-default.png)

![面料：皮革](fabric-leather.png)



按性价比排（完整清单见 [wilcom-roadmap.md](wilcom-roadmap.md)）：

1. **行距渐变**（"spacing varying between dense and open"）：同一块里行距从密到疏，做透视/明暗。当前行距全局一致。
2. **Program Split Fill**：把一块按分块各自的行距/相位填，用于超宽区域避免一条长针迹走到底。`SetRowSpacingAndOffset` 就是它的参数入口。
3. **Min/Max stitch 区间**：现在只拆长针（`stitchLength * 1.4`），没有「太短的针合并」。
4. **TrueView 的 ThreadDescriptor**：真实绣线有光泽各向异性（顺光看亮、逆光看暗），比现在的固定高光更像丝线。要做就得给每根线一个方向，不是纯 2D 描边能表达的。
5. **照片绣（PhotoFillDynamic）**：亮度 → 密度场，保留灰阶而不是先减色。
6. **Marching squares 亚像素边界**（`WCV::MarchingSquares::ExtractContour`）：现在靠 1–3× 超采样换边缘质量，改成等值线更稳也更快——原型已写但受裁剪限制，见 5.16。

### 5.18 复制 / 阵列 / 镜像（C3）

Wilcom 的对象可以 `Duplicate with Offset`、`Flip selection horizontally`、`Reflect`，再把一组对象按矩形排放——做对称图案（左右两只翅膀、四角花纹）最快的路。DrawFew 原来只能整张图重来。

实现全在块级：`design.ts` 新增 `blockBounds(block)`（从 contour / paths 量出包围盒）与 `cloneBlock(block, {id, dx, dy, mirrorX, mirrorY})`。三个细节：

- **镜像是绕块自己的包围盒中心翻的**，不是绕画布中心：操作者选中的是这一块，它应该在原地翻。翻完包围盒不变，所以 `left`/`top` 只受平移影响。
- **翻完要把点序反过来**（`points.reverse()`）：satin 的倾斜方向取决于路径方向，只翻坐标会让左右两块的光泽走向相反。
- **复制品单独存放**（App 的 `clones` 状态，进撤销快照），缝在原有色块之后——针先走完原图，再开始重复某一块。

界面上是色块列表上方新的一排「复制」：`+1`（右侧 3 mm）、`2×2`（右、下、右下）、`⇋镜像`（左右镜像后贴右侧）、`⇅镜像`（上下镜像后贴下方）。

实测（`tmp/preview-source.png`，复制蓝梯形）：原图 4,113 针 / 99.5 × 76 mm；2×2 之后 6,836 针 / 123.8 × 89.6 mm / 空走 779 mm；再镜像一块 7,744 针 / 154.7 × 89.6 mm。复制品会把成品尺寸撑大——这是设计意图；不想撑大就先撤销或把成品宽度调小。

![复制：2×2 阵列](clone-array.png)

![复制：镜像拼接](clone-mirror.png)

### 5.19 工艺单（C5）

车间要的不是 .PES，是一张能钉在机器旁边的纸：多大、多少针、哪几个线、哪里停机、大概绣多久。Wilcom 的 `Stitch List` / `Send to Stitch Manager` 就是这个角色。DrawFew 现在顶栏有个「工艺单」按钮，导出一页 A4 PNG（1240 × 1754，150 dpi 直接打印）：

- **预览**：按实际针迹和线色画，不是缩略图里那种色块；
- **规格**：成品尺寸、针数、颜色数、换色、剪线、停机、空走（含跳针次数）、预计车缝；
- **线序表**：按机器车缝顺序，色卡块 + 色号 + 针数 + 这个线色用了几次（几次换线）；
- **缝前确认**：布纹、底线、装线数量、有几处剪线/停机，数据都是从当前设计算出来的。

两个坑：

1. **空走不能自己算**。第一版把每一针的位移都累加了，出来 14,711 mm，而界面写 500 mm——因为空走是跳针距离，不是针距。现在 `SheetInfo` 接受 `travelMm`/`trims`/`stops`，由 App 把统计栏的数字传进来，保证同一张设计在界面和单子上永远一致。
2. **预览框和线序表会撞**。第一版表头画在预览框里面，看起来像预览溢出了框；把框高收到 470、表格下移并给预览加 `clip()` 才对。

预计车缝时间按 850 针/分钟估：换色/剪线各记 15 秒、停机 30 秒。图里这张 4,113 针、10 色、4 处剪线，估出来 8 分钟。

![工艺单](sheet.png)

> 2026-11-27 更新：顶栏「工艺单」按钮已撤下（实际使用中它只是把统计栏和线序表抄到一张图上）。生成器与测试仍在 `src/ui/sheet.ts` 与 `sheet.test.ts`，需要时可由脚本调用；预计车缝时间改为直接显示在统计栏。

### 5.20 更多格式：EXP / VP3 / XXX（D3）

Wilcom 能把同一个设计写成几十种格式（`IMPORT.DLL` 里每种机器一套读写器）。DrawFew 原来只有 5 种，这次补了三种最常被问到的：

| 格式 | 结构 | 关键坑 |
| --- | --- | --- |
| EXP（Melco/Bernina） | 无头部，每条记录 2 字节（dx, -dy） | 单条最多 ±127 EU，长移动必须拆；命令是 `80 01` 换色 / `80 04` 跳针 / `80 80` 剪线 |
| XXX（Singer） | 固定 0x100 头部，色表在文件尾 | 头部必须在 0xFC 处留 4 字节指针，针迹流从 0x100 开始；跳针用 `7F 01`，宽移动必须拆成 ≤124 EU |
| VP3（Husqvarna） | 大端、嵌套块（02 文件 / 03 设计 / 05 色块 / 01 针迹） | 每块开头 `00 id 00` 后跟 4 字节「块尾偏移」，要回填；**没有跳针记录**，只能写剪线再移动 |

三个实际的坑：

1. **XXX 头部少写/多写字节，整条流就错位**。第一版照 `header_a` 的样子多写了一个 `XXX` 标记和一段 padding，头部变成 322 字节，读取器却从 0x100 开始读，于是把头部当针迹解析，坐标全乱。现在严格照 `header_b`：0x17 零 + 针数 + 0x0C 零 + 线数 + 帽位 + 0x42 零 + 4 + 0x73 零 + 2 + 8，正好 252 字节，第 253–256 字节是指针，针迹流落 0x100。
2. **VP3 的块起点是相对设计中心的**。读取器先把 `start_position / 100 + centre` 当绝对位置，然后累积针迹增量；如果起点正好落在中心线上（某一轴为 0），读取器会**跳过**这次移动，整个色块就偏掉。现在给这种情形加 0.01 mm 的微移，回读误差只有 0.01 mm。
3. **VP3 没有跳针**。格式里只有 `80 01`（长针）、`80 02`（终止）、`80 03`（剪线）三种命令，所以空走只能写成「剪线 + 长针记录」。回读时针位完全正确，但剪线数会比源图案多——这是格式限制，导出时已在按钮说明里标注。

校验方式：`npm run verify` 会把 8 种格式各写一份（`scripts/make-samples.ts`），再用 pyembroidery 读回来比对针数、换色数、线色数、包围盒、末针位置。当前 8/8 全绿（VP3 除 0.01 mm 舍入外完全一致）。

![格式按钮](formats-bar.png)

### 5.21 按类型选（C2）

Wilcom 有 `Select by Stitch Type...`：一次选中所有包针、所有小碎针，然后批量改色或删除。DrawFew 的「色块」组里现在有一排 **按类型选**：全部 / 填充 / 包针 / 走线 / 贴布 / 小碎块。

选中的就是普通的多选状态，所以后面能接的动作都能用：批量改色、批量隐藏（新增「隐藏选中 N 块」）、或者合并成一块。

两个判断标准值得说明：

- **贴布**不是一种针法，而是「这块布会盖在上面」，所以它按 `block.patch` 判定，不按 `kind`——贴布块的真实针法是 fill。
- **小碎块**在界面上优先用真实针数判定（≤ 150 针，约两秒车缝，比一次换色还不值）。只有在拿不到针数时才退回「面积小于中位数的 50%」。一开始只用面积比，样图上 11 个色块大小接近，一个都选不中——针数才是操作者心里的那个尺度。

![按类型选](select-by-type.png)

### 5.22 花框分幅（D1）

设计比花框大就得换框重绣，Wilcom 的 `Auto Hoop` 替人算这件事。DrawFew 现在把这件事做完整了：针迹组里选花框（100×100 / 130×180 / 160×260 / 200×200），统计栏直接写「需 2 × 2 幅（100 × 100 mm，重叠 10 mm）」，预览里用橙色虚线画出接缝，顶栏「分幅导出」再按幅拆针迹、每幅写一个 PES。

排布规则有三条：

1. **幅数**由 `ceil((尺寸 − 重叠) / (花框 − 重叠))` 决定，重叠默认 10 mm——接缝要留出重新绷布的余量，太小会露缝。
2. **最后一幅贴边**：各幅按 `(尺寸 − 花框) / (幅数 − 1)` 等步进，所以第一幅贴左/下、最后一幅贴右/上，缝都落在设计内部，不会出现「最后一条边没有重叠」。
3. **重叠上限**是花框的 40%。有人填 500 mm 重叠时如果不夹住，步进会变负、幅数变成 1，最后得到一堆重叠在一起的面板——夹住之后是「更多幅、每幅照旧 100 mm」。

拆幅（`src/core/image/split.ts`）有三个细节值得写下来：

- **首针改成跳针**。面板的第一针是「针从框外移进来」的移动，不是刺绣针；写成 STITCH 会在布上多扎一针实心点。
- **每幅只带自己用到的线色**。减少换色、也让线序表干净；源图案的色号顺序按原表保留，只是把没用到的剪掉。
- **对齐十字画在面板中心**（两笔十字 + 剪线 + 跳针），挪框时用绣花机的定位针沿十字对位。三毫米大小足够，太大反而占了绣区。

`npm run verify` 里加了分幅回读：pyembroidery 读出两个面板，检查每幅针迹都落在自己窗口内（留 5 mm 余量给十字）、至少有一次剪线、线色数不超过源图案。

还没做的：帽框那种非矩形可用区域（帽子、袖口要扣掉夹框占掉的部分）。

![花框分幅](hoop-plan.png)

![分幅导出](hoop-export.png)

### 5.23 照片绣：密度场（E6）

Wilcom 里照片走的是另一条路：`PhotoFillDynamic::EstimateStitchDensityGivenRes(StitchCriteria, GeomRect, LongPoint)`——名字已经把原理说完了，**给定分辨率去估计针密**，也就是把图当亮度场、用针距表达明暗，而不是切成色块再填。这是 roadmap 里最大的一项，也是最值钱的一项：它让一张照片不必先减色。

DrawFew 的实现（`src/core/image/photo.ts`）：

1. **亮度场**：Rec.709 luma（`0.2126R + 0.7152G + 0.0722B`），缩到 0..1；`sampleLuma` 双线性取样，越界按 1（白）。
2. **行距随亮度**：暗处 `0.75 × 行距`（比普通填充还密），亮处 `1 + 3.2 ×` 行距；暗行按 `0.4..1.0` 的行内步距走，亮行放宽到 1.4 倍。灰阶来自「布透出来多少」。
3. **只对行内**判断亮度会失效：0.4 mm 行距下沿行步距本来就是几毫米，明暗看不出来。第一版就是这么写的，出来一张均匀的网。

三个刻意的例外（都写在 `pipeline.ts` 的 photo 分支里，有注释）：

- 自动保留 **5 个灰阶**、关渐变：纯密度在 1 线程下像铁丝网，明暗大头还是线色。
- **关打底**：每块打底的边缘线在稀疏的密度行下会露出来，形成一圈「花瓣状」轮廓。
- 亮度 **≥ 0.9 的像素不绣**：照片总有个白底，绣出来是一层网格。这跟「自动去背景」不是一回事——后者按四角颜色洪泛，会把球体的高光也当成背景吃掉（第一版就得到一个月牙）。按亮度裁则只去掉纸白。

实测灰阶球体（`tmp/photo-source.png` 480×360）：照片模式 `4,296 针 / 5 色 / 空走 620 mm / 9 次剪线`，同一张图榻榻米 `8,039 针 / 10 色 / 空走 2,518 mm`。

![照片绣](photo-fill.png)

![榻榻米对照](photo-tatami.png)

### 5.24 手工改针（C4）

自动生成的针迹总有几针不顺眼：某个尖角多扎了一下、某个色块的起针落在不该落的地方、贴布前想手动加一次剪线。Wilcom 把这套动作拆成 `Insert Trim` / `Insert Stop` / `Manual Stitch` / `Apply Stitch Filter`，DrawFew 现在做了其中最小可用的一组：

- 打开「改针」，在针迹预览里点一针（2 mm 内取最近的一针，针孔间距太密，像素级命中没法用）；
- 可以 **拖到别处**（按住青色圈拖动，单次最多 6 mm，防止手一滑把针甩到绷子另一头）、**删掉这针**、**插一针**（插到与下一针的中点，保持行距均匀）、**插剪线**、**插停机**、按 0.5 mm **四向微移**、**清碎针**（丢掉短于 1 mm 的针）、**丢弃改动**；
- 针迹预览用青色十字圈标出选中的那一针，面板写「第 1988 针 · -22.9, 15.2 mm（可拖动）」；
- 每次改动都进撤销栈：一次拖动只在按下时记一步（否则鼠标每动一下就是一步，栈立刻被垃圾填满），`Ctrl+Z` 能把拖动和插针都退回去；
- 改完之后导出、工艺单、分幅导出用的都是改过的针迹——这一层是夹在 `composePattern` 和所有消费者之间的，不是只改预览。

两个必须遵守的约束：

1. **剪线和停机不带位移**。它们记录「针就在这里停下」，坐标要取前一针；写成目标针的坐标会让机器先移过去再剪。
2. **不许删掉 END**。文件里没有结束针所有格式都写不出来，所以删除 END 的请求直接被拒（面板会提示「这一步改不动」）。

还有一个诚实的限制：任何参数一改就重新绣，索引全部失效，所以改针结果会被丢掉——真正的数字绣花软件也是这个行为（重算即失效）。统计栏会多一行「手工改针：4,114 针（换参数会丢弃）」，免得界面显示 4,113 而实际导出 4,114。

实测：点第 1988 针（`-22.9, 15.2 mm`）拖到 `-19, 18.1 mm`，插一针后统计行变「手工改针：4,114 针」，撤销一次回到 4,113 且重做可用。

![手工改针](hand-drag.png)

### 5.25 节点编辑（C1）

Wilcom 的对象可以用 `Nodes` 抓手改形状。DrawFew 现在也能：选中一块 → 「轮廓」排点「节点编辑」，色块轮廓上出现黄色方块，拖动方块，松手就按新轮廓把**这一块**重新算针（其余块不动）。改坏了点「恢复轮廓」退回自动识别的版本。

三个实现细节：

- **手柄要抽稀**。描出来的轮廓有几百个点，一个点一个方块会把形状埋掉、鼠标根本抓不住想抓的那个。`handlePoints(contour, 28)` 等距抽样到 28 个再画。
- **拖动要回投影**。轮廓在机器坐标（0.1 mm）里，重绣要先变回像素掩码：`toPixels` 是 pipeline 里 `toMachine` 的逆运算，`maskFromPolygon` 用奇偶扫描线把多边形栅格化，然后走同一条 `blockFromMask`（分类 + 打底 + 填充），这样手拖的块和自动识别的块在针法上完全一致。
- **松手那一刻要立刻提交**。`pointerup` 和最后一次 `pointermove` 落在同一轮事件里，React 的 `setState` 还没生效，所以拖拽点存在 ref 里、提交读 ref；另外拖完的那一下 `click` 不能再去 select 色块（`grabbedAt` 时间戳挡掉 400 ms 内的选中），否则一拖完轮廓就丢了。

实测：把红圆左侧一个手柄向左下拖 10 px，整块重绣成 4,092 针（原 4,113），提示「已按新轮廓重绣这一块（56 条路径）」。

![节点编辑](node-edit.png)

### 5.26 自动提升分辨率（本仓库自加，不在 Wilcom 清单里）

起因是一张 240 px 的图标放到 100 mm 上，「具」这类字的横笔糊成斜纹。算一下就清楚：240 px ÷ 100 mm = **2.4 px/mm**，而一行填充是 0.4 mm——整行只占 1 个像素，字的一笔也只有 3 px 高，减色和平滑之后剩 2 px，排不下两行。

做法是在预处理之前按密度决定放大倍数：

- `pxPerMm = 裁切后的像素宽 ÷ 成品宽度`（裁切之后算，因为抠完背景会裁边）；
- 目标 6 px/mm；**低于 3 px/mm（目标的一半）才放大 2×**，低于 1.5 px/mm 放大 3×；
- 为什么按「一半」而不是「够不够」：仅仅稍低于目标的图，放大没有可见收益，却会让同一张图的针数莫名变一点（`pipeline.test.ts` 里四条用例就是被这种无意义放大的插值边缘搞挂的）；
- 平涂插画用**最近邻**放大，照片用**双线性**：最近邻不会插值出新颜色，量化后不会把一块红拆成红/浅红两块；照片反过来，需要平滑。
- 像素预算 6 M：3× 放大一张 1000² 的照片是 9 M 像素的白工，超过就降一档。

面板里「图形精度」下拉和这个开关是两半：自动那半按 px/mm 定倍数，手动那半保底；关掉自动后就只用下拉的 1×/2×/3×。

实测低分辨率样张（240 px、成品 100 mm、2.0 px/mm）：自动 2× 后 4,081 针 / 9 色，关掉是 3,309 针 / 8 色——多出来的针与那一档色是更细的边界，而不是噪声。

![自动提升分辨率](auto-resolution.png)

![关掉自动放大：2.0 px/mm 的笔画只能糊着绣](auto-resolution-off.png)

### 5.27 目标密度可调 + 针点显示（本仓库自加）

两处改动都是被同一句话逼出来的：「wilcom 的针迹针距都显示出来了，都不像我们长长直直的一条线」。

**目标密度**从写死 6 px/mm 变成滑杆（3–12，默认 6）。放大规则本身没变（低于目标一半才放大，见 5.26），差别在于现在能自己定「多细算够」：字小就把目标调到 8–9，一行 0.4 mm 能分到 3 px 以上，笔画才排得下两行；只是慢一点、针多一点。

**针点**是画在每一针落针处的针孔（`StitchView` 的 `showPoints`，默认开）。一条 0.45 mm 宽、4 mm 长的针迹画出来就是斜纹里的一条长线，根本看不出是几针；点了针孔之后：

![针点：行距与针距一眼能数](stitch-points-zoom.png)

顺带修了字为什么常常不走包针：包针要求色块「够直」（长边 / 外接框 ≥ 0.72），汉字里的撇、钩、口字拐角是弯的，所以整块被判成填充。现在给了**短块豁免**——外接长边 ≤ 8 mm 的短弯块把阈值降到 0.45，因为弦短、内侧扇形缺口只有零点几毫米。这个改动不影响默认样张（仍 4,113 针），只影响小字这类短弯块。

![预览整体](stitch-points-on.png)

### 5.28 导入 DST 看绣迹（本仓库自加）

起因是客户手里只有一个 Wilcom 导出的 `.DST`，想确认里面到底绣了什么。DST 是最简单也最通用的格式，正好适合先做读入：

- 头 512 字节是 `LA:/ST:/CO:/+X:` 这样的文本行，直接就能读出名字、针数、换色数；
- 之后每 3 字节一条记录，把 dx / dy 各拆成 1+3+9+27+81 五档的正负位；`b2 & 0xF3 == 0xF3` 是结束，`b2 & 0xC3 == 0xC3` 是换色，`b2 & 0x80` 是跳针；
- **Y 轴不要取反**：一开始按「Tajima 的 Y 在磁盘上是反的」的老说法把读入的 y 取了反，结果蝴蝶结跑到下面、整幅是倒的（写的时候又取反一次，所以「导进来再导出去」字节完全一样，反而藏住了这个 bug）。拿 Wilcom 导出的 `Design2.DST` 对了一遍：头里 `+Y: 907 / -Y: 33`、`AY:+24`，正着读出来才跟原图一致。现在读写两边都不取反；pyembroidery 的 DST 读入恰好是反的（它读 PES/JEF 又不反），所以 `scripts/verify_formats.py` 对 dst 单独把 Y 范围取反再比；
- DST 没有线色、没有线表、也没有剪线记录（剪线是几针来回的小跳针），所以读进来给一套中性配色、剪线数为 0。

实测读 Wilcom 导出的 `Design2.DST`：20,656 针、10 次换色、包围盒 `(-457, -908, 450, 33)`，与 pyembroidery 读出来的完全一致（它多算 15 条收尾记录）。再把这份设计用我们自己的 writer 存成 7 种格式，全部被 pyembroidery 回读通过、包围盒一字不差：

| 格式 | 回读针数 | 换色 |
| --- | --- | --- |
| PES | 20,885 | 10 |
| DST | 20,780 | 10 |
| JEF | 20,779 | 10 |
| DSB | 20,764 | 0（DSB 只有停机指令） |
| EXP | 20,764 | 10 |
| VP3 | 20,765 | 10 |
| XXX | 20,764 | 10 |

读进来之后能做的不只是看：改针（拖/删/插）、分幅导出、换任意格式重存。

![导入 DST 看针迹](import-dst.png)

### 5.29 连续走线：按“带”连链 + 绕孔（本仓库自加）

客户拿同一张西瓜的 Wilcom 导出和我们的导出对比：Wilcom `5,837` 针 / **6** 跳针，我们 `7,736` 针 / **895** 跳针——「东画西画」的观感就是跳针数来的。

查下来是三层原因，逐层修：

1. **贴边的换行被当成跨孔**：切断判据原来是「采样点落在色块外」，而榻榻米换行的折返本来就贴着轮廓走。改成「落点周围 5×5 内都没有织物」才算跨孔；打底的边缘走线不再参与切断（它本来就要贴边）。西瓜跳针 `895 → 304`，空走 `1,207 → 745 mm`。
2. **按行而不是按带连**：环形/月牙每个横切行分成左右两段，原先是「第 1 行左、第 1 行右、第 2 行左……」，每换段就是一次跳针。现在 `generateFill` 维护若干条「开放链」，用「与上一行段是否在 s 上重叠」判断这一行属于哪条带，左右各连成一条长路径；`mergeChains` 再把中间没有别的颜色、且连线全程落在自己色块上的链走过去接上。西瓜跳针 `304 → 65`，空走 `745 → 416 mm`。
3. **真被围住的孔**（高光、镂空）：`route.ts` 的 `bridgeAroundHole` 沿孔边走到对面接上，不再跳——Wilcom 的 complex fill 就是这个做法，App 里对应「绕孔走线」开关。

判定「能不能走过去」用的是 `onFabric()`：采样点必须都在自己的 mask 内。跨到邻色的地方一律不许连（否则会把线绣到别人身上），这也是我们和 Wilcom 还差 `65 - 6` 的主要原因：那张图我们有 7 个色、Wilcom 只有 3 个，连通区域本身就多。

![按带连续走线（西瓜）](watermelon-routing.png)

### 5.30 垫绣填孔：把“被盖住的孔”当可填区域（本仓库自加）

5.29 把西瓜从 `895` 跳降到 `65` 之后，剩下的跳针几乎全来自一个结构：浅红主体的 `paths` 有 18 条。藤泽追踪把每一颗白籽都当成一个孔，`generateFill` 的榻榻米行碰到孔就断成左右两段，`mergeChains` 又只能沿自己的 mask 走、没法跨过孔，于是每颗籽贡献两三次跳针。

Wilcom 那份只有 4 段连续走线，说明它把“被后绣色块盖住的孔”当作底下可以填的区域——先垫绣，后绣的白籽再盖上去，成品看不到垫的线。

实现：`src/core/image/mask.ts` 的 `fillCoveredHoles(region, indices, imageWidth)`。

1. 从色块包围盒的四条边向内 flood，能走到的都是“外部”。
2. flood 之后仍未到达的封闭区就是孔。
3. 只有孔内每个像素的量化索引都不是 `TRANSPARENT`（即确实被别的色块占着）时，才把这个孔并进本块的 mask；孔里只要有一个透明像素（真正的镂空）就原样返回，线绝不横穿空白。
4. 没有孔时返回**同一个对象**，调用方可以靠 `!==` 判断有没有改动。

`pipeline.ts` 里两处配合缺一不可：

- 填充用 `fillRegion`（填过孔的 mask）；
- 底线的边缘走线/轮廓也要用填过孔的 `fillContours` 重新 `smoothContours`，否则底线的边缘环仍会绕着每一颗籽走一圈，每圈一次跳针。第一次只填 mask 时路径 18→14、跳 63→61，就是漏了这一处；补上后浅红块 18→4 条路径。

另外 `fill.ts` 的 `mergeChains` 改为“候选按距离排序、逐个试到第一个 `onFabric` 通过”，不再只看全局最近链就放弃。

结果（同一张西瓜）：

| 指标 | 5.29 之后 | 5.30 之后（6 色） | 界面默认（7 色） |
| --- | --- | --- | --- |
| 针数 | 6,703 | 6,623 | 6,644 |
| 跳针 | 65 | **51** | **57** |
| 空走 | 371.5 mm | 262.3 mm | **272 mm** |
| 剪线 | 6 | 1 | **1** |

`src/core/image/mask.test.ts` 4 项：被其他线色盖住的孔被填、透明孔不动、通到包围盒的开放湾不动、无孔时返回同一对象。

和 Wilcom 的 `6` 跳仍有距离，但要看清两件事：对方是 3 色、4 段、`5,827` 针，且没有白籽这种“被盖住的小孔”；我们的空走总长 `272 mm` 其实已经低于对方的 `488.7 mm`，差的是跳针**次数**（很多很短的小跳），不是总移动距离。剩下能压的只有把相邻色块也合并绣（会改变配色层级）或允许长距离连针（会在背景上留线），两者都是产品取舍，不是纯算法问题。

### 5.31 拖动排序与线色单选（本仓库自加）

需求来自实际使用：色块多的时候用 ↑↓ 一行一行挪太慢；点一下线色就想看到这一色所有的块。

**拖动排序**（`src/ui/App.tsx`）：

- 拖的是行首那个序号 `<span className="order-num" draggable>`，不是整行——整行可拖会把取色/改色的点击变成拖拽。
- 行上 `onDragOver`（必须 `preventDefault` 才允许 drop）、`onDrop`、`onDragLeave` 记 `dragBase`/`dropBase` 两个 state，目标行加 `.is-drop-target` 高亮。
- `reorderBlock(fromId, toId)` 把 base id 从 `order` 里 splice 出来再插到目标位置；`order` 是 base id 的列表，所以贴布的三行仍然一起走。
- **关键 bug**：列表原来直接按 `editedBlocks` 渲染，`order` 只影响合成，不影响 `blockRows`。于是拖完/按完 ↑↓，弹窗说「移到第 4 位」，但行序、行号、块名全都没变——看起来像没生效。修法是 `blockRows` 在 `order !== null` 时按 base id 的 rank 稳定排序：`rank.get(baseId(block.id)) ?? MAX_SAFE_INTEGER`。排序后 `orderIndex` 跟着变，默认块名「色块 N」也自然重编号。
- 验证脚本 `tmp/probe-drag.cjs`：拖第 1 块到第 4 行后，行内针数序列从 `810, 3496, 77, 82` 变成 `3496, 77, 82, 810`（块名会重编号，所以不能只看名字）。

**线色单选**：`threads li` 加 `onClick`（输入框/按钮上的点击跳过，避免改色时误选），调用已有的 `selectColourFamily`；`multi` 里含该色时行加 `.is-active`，选中列表与针迹预览一起高亮。原来的双击仍然保留。

![点线色选中 5 块](colour-select.png)

### 5.32 孔留到最后绣：island 排在容器之后

用户的判断是对的：籽、高光、瞳孔这种“被围住的块”应该最后绣。理由有三条：

1. 5.30 的垫绣已经把孔下的区域填平，母块的榻榻米会从孔下面穿过去。如果 island 先绣，母块的垫绣会压在它上面，籽就被埋掉了；最后绣则天然在上面。
2. 边界的最后一针决定了视觉轮廓。母块先绣、island 后绣时，island 的包边/填充边缘压在母块的线上面，边界干净；反过来母块的线会盖住 island 的半边，边缘发毛。
3. 与补偿/收缩配合：母块在孔下垫绣时不需要为 island 的收缩让位，island 自己最后按补偿值放大，缝完正好贴住。

实现：`src/core/image/design.ts` 的 `orderIslandsLast(blocks)`，在 `composePattern` 自动排完（`optimiseSequence`）之后跑一遍；`manualOrder` 时不介入，手工顺序永远是用户说了算。

- `contourBounds()` 取每块外轮廓的包围盒。
- `isDetailOn(outer, inner)`（原 `isIslandInside`）：inner 面积 < outer 的 35%，inner 包围盒中心 `pointInPolygon` 在 outer 外轮廓里，且包围盒重叠面积 ≥ inner 自身的 60%。这样既收“完全被围住的籽”，也收“压在脸边缘的眼睛高光、小碎块”；只擦到边的邻居不算。
- 找**最内层**的容器（面积最小的那个），把 detail 移到它后面。多轮直到稳定，处理嵌套（外层 → 中层 → 内层）。
- 已经排在容器后面的 detail 不动，所以西瓜这张图顺序不变（白籽本来就在红瓤后面），不会为了新规则白改一次针路。

开关：「细节留到最后绣」（针迹组，默认开）。`islands.test.ts` 5 项：island 被移到容器后、已在其后不动、只搭边的邻居不动、半压边的小细节会移、嵌套时依次排成 外→中→内。

### 5.33 选中区域斜纹反色 + 贴布包边最后走（本仓库自加）

用户在绿猫样张上反馈两点：选中线色后“看不出哪块被选中”；小色块和包边应该后缝。

**选中高亮**：原来只给当前单块画橙色虚线轮廓，压在榻榻米上几乎看不见。`src/ui/StitchView.tsx` 新增 `rings` 参数：把选中块（单块或多选/线色整组）的闭合环合成一条 `evenodd` 路径 `clip()`，先铺 18% 橙色底，再画 9 px 间距的斜线，最后仍描虚线边。App 用 `selectionRings` memo 从 `multi`/`selected` 取块，避免每帧新建数组导致重绘。截图 `docs/select-hatch.png`（蓝色 2 块被选中）。

**贴布顺序**：从 定位线 → 包边 → 填充 改成 **定位线 → 填充 → 包边**（`src/core/image/pipeline.ts` 的 patch `parts` 与 `src/core/image/design.ts` 的 `~p0/~p1/~p2`）。填充按半个包边宽内缩，包边最后跨在轮廓上，正好盖住填充边缘和 raw edge；停机移到填充之前（操作员铺完布再填）。

**细节后绣**：5.32 的判定从“完全围住”放宽为“小且大部分重叠”，于是压在母块边上的眼睛高光、小碎块也会排到母块之后。`pipeline.test.ts` 增加断言 `fill` 在 `tack` 之前。

验证：tsc 干净、vitest 28 文件 242 项、smoke 默认样张 4,308 针 / 265 mm / 58 跳 / 6 剪线。

### 5.34 界面收敛：删掉自选色卡与智能调整针法（本仓库自加）

用户反馈三件事：自选颜色缩到 4 张色卡看不出变化；大块转包针后点「智能调整针法」出现乱线；线色希望能在右侧直接删。处理如下。

**自选色卡整个删掉**：`customPalette` 这条路径只在面板打开时生效，而面板默认是关的——把 10 张色卡缩到 4 张，缩的是关着的那套配置，自然不会重算。与其留一个“改了没反应”的开关，不如把颜色控制收敛到右侧线色行：点行选中整色、点十六进制/色块改色、「取」吸管、「删」删除整色。左侧只剩「保留颜色数」这一个颜色入口，改完 220 ms 防抖后立即重跑（实测 10 色 4,308 针 → 4 色 4,197 针，10 色→4 色）。

**智能调整针法删掉**：它会覆盖所有色块（包括操作员手设的包针），而后台把大块/带孔块转包针时走的是 `zigzag(contour[0])`——单环之字形在实心块上会横跨整块，看起来就是乱线。现在 `convertBlock` 与 UI 两侧都先过 `canSewSatin(block)`：只有一个外环、平均宽度 ≤3.4 mm 且长度 ≥2.5 倍宽度才允许；不满足就拒绝并提示，不再画乱线。`src/core/image/satin.test.ts` 4 项覆盖窄条、实心方块、带孔环与回退填充。

**右侧线色可删**：每行新增「删」，把这一色所有色块按 `baseId` 加进 `hidden`（贴布三件套一起走），统计和导出立即按删除后的结果算；色块本身还在，色块列表点「显示」或 `Ctrl+Z` 可恢复。列宽也调了：`thread-name` 改为 `flex:1`，两个按钮收成单字「取 / 删」。

**快捷键**：`Ctrl+Z` / `Ctrl+Shift+Z`（或 `Ctrl+Y`）本来就有；这次补上选中后 `Delete`/`Backspace` 删除选中块，输入框/下拉框内不拦截。截图 `docs/colour-panel.png`。

验证：tsc 干净、vitest 29 文件 246 项、build、smoke 默认样张 4,308 针 / 265 mm / 58 跳 / 6 剪线无回归。

### 5.35 拖拽手柄与内置帮助（本仓库自加）

用户反馈两点：色块列表里“拖拽调整”看不出哪里能拖；功能多了之后需要一份入口清晰的使用指引。

**拖拽手柄**：原来只有行号可拖，数字看起来像普通序号。现在行号与色卡之间加了一个 `<span className="drag-grip">`，用 `radial-gradient` 画成 2×3 的圆点（不依赖字体里有没有盲文字形），`cursor: grab`，拖拽逻辑与行号共用同一套 `dragBase`/`dropBase`。实测拖第 1 行到第 4 行，针数序列 `170,947,1258,139` → `947,1258,139,170`，提示「「色块 1」移到第 4 位（原来第 1 位）」。

**内置帮助**：顶栏加「帮助」按钮，打开 `help-overlay`（`position: fixed` + 半透明遮罩 + 一张圆角卡片），八个小节按操作顺序排：导入、工作模式、方案与面料、图像处理、改色块（含拖拽/多选/右键）、改线色（选整色/取/删）、看效果（仿真/跳针/播放）、导出（8 格式/工艺单/分幅），底部列 `Ctrl+Z`、`Ctrl+Shift+Z`、`Delete`、`Esc`。点遮罩或 `Esc` 关闭，`role="dialog"` + `aria-modal`。卡片底色踩过一次坑：写成了不存在的 `var(--panel)`（实际变量叫 `--bg-raised`），没有回退值时背景透明、文字与背后的针迹叠在一起；换回 `--bg-raised` 才不透明。

截图 `docs/help-overlay.png`、`docs/drag-grip.png`。

### 5.36 预计工时进统计栏、撤掉工艺单按钮、换线/剪线节点跳转（本仓库自加）

用户反馈三点：预计车缝时间应该直接显示在右上角；顶栏「工艺单」按钮用不上，可以取消；换线和剪线希望能直接停到对应帧，并分别有一个查看节点的方式。

**预计工时**：`src/ui/sheet.ts` 抽出 `sewingMinutes(stitches, changes, trims, stops, spm = 850)`，`sheetStats` 改为调用它，App 的统计栏直接插一行「预计车缝 N 分钟」——两处不会再各算一套。口径仍是 850 针/分，换色与剪线各 15 秒、停机 30 秒。默认样张 `4,308 针 / 9 次换色 / 6 次剪线` 算出 9 分钟。`sheet.test.ts` 增加一条公式测试：`sewingMinutes(850, 2, 1, 1) = 2.25`。

**撤掉工艺单按钮**：顶栏按钮与 `exportSheet` 回调删除，`sheetPng` 不再被 App 引用；生成器和测试保留在 `src/ui/sheet.ts`（脚本仍可调用），README 里的「工艺单」小节改成「预计车缝时间」并说明按钮已撤下，帮助面板第 8 节也删掉了这一项。

**换线/剪线节点跳转**：`stitchPattern` 上分别扫出 `CMD.COLOR_CHANGE` 与 `CMD.TRIM` 的针索引（`changeNodes` / `trimNodes` 两个 memo），进度条下方加一排「跳到节点 换线 ‹ › 3/9 剪线 ‹ › 2/6」。`jumpToNode(nodes, ±1)` 把当前 `progress × 总针数` 换成针号，找严格大于/小于它的下一个节点，直接 `setProgress(target / total)` 并把播放停掉；到头后**回绕**（最后一个的“下一个”回到第一个），否则停在末针时点“下一个”会原地不动。计数 `3/9` 表示“已经过几个节点”，与滑块位置一致。

布局踩坑：这一排一开始塞进 `.stage-tools`（`flex-wrap: nowrap`），被挤成右上角一条竖排文字（“换”“线”上下叠）。改为 `.stage-tools` 允许换行、`.node-row` 用 `flex-basis: 100%` 独占一行并右对齐；实测节点行落在滑块下方整行。

实测（`tmp/probe-nodes.cjs`）：初始 `9/9`、`6/6`、`58/58`；点换线下一个 → `scrub 34`、`1/9`；再点 → `66`、`2/9`；点上一个 → 回到 `34`、`1/9`；点剪线下一个 → `60`、`1/6`；点跳针下一个 → `61`、`10/58`。

**追加（同日反馈）**：①统计栏「空走 …」那一行改成可点按钮（`.stat-jumps`）：点一下 `setShowJumps(true)` 并把进度拉到 100%，再点隐藏；行尾小圆点 `◉/◎` 表示当前状态。②节点行增加第三组「跳针」，扫 `CMD.JUMP`，可直接停到每条空走线的起点。③车速做成可调滑杆（`spm`，400–1200，默认 850，只影响估算），统计栏写成「预计车缝 9 分钟（850 针/分）」；README 增加参考速度表（常规单头 700–1000、厚料 400–600、多头高速 1000–1200）。④分幅导出在“单幅可绣”时不再禁用：点一下会明确提示「当前花框单幅就能绣，不需要分幅」，避免看起来像个灰掉的死按钮。

验证：tsc 干净、vitest 29 文件 247 项、build、smoke 默认样张 4,308 针 / 265 mm / 58 跳 / 6 剪线无回归。截图 `docs/node-jump.png`（右下统计栏可点的空走行、节点行、整幅空走线）。

### 5.37 显示跳针在仿真视图里不生效、渐变两端色（本仓库自加）

用户反馈：「显示跳针」开关看起来完全没用；并问渐变伪色阶还在不在、能不能只对指定的两种颜色做渐变。

**跳针开关**：两个原因叠在一起。①`src/ui/StitchView.tsx` 的 `restart` 只看 `pattern/resized/highlight/rings/showPoints/look`，**没有 `showJumps`**——开关变化不触发重绘；②JUMP 虚线只写在**工程图分支**（`else`），默认的仿真分支里 `CMD.JUMP` 只 flush 并移动针位，根本不画。所以仿真模式下勾不勾都一样。修法：加 `lastJumps` ref 并纳入 `restart`，同时在仿真分支的 `CMD.JUMP` 里补画同样的虚线（先 `flush()` 再画，避免被后续路径覆盖）。验证用画布 `toDataURL()` 的哈希：关 `d3d5ae2b0139`、开 `63eab9fef696`，两者不同。

**渐变两端色**：算法还在。`gradient.ts` 的 `splitRegionByGradient` 按区域自己的 Lab 主色轴切带，所以只能“按图里原本的色向”，不能指定颜色。新增 `splitRegionBetweenColours(region, rgba, width, {bands, from, to, tolerance=12, coverage=0.6, minSpread, minArea})`：把每个像素投影到 Lab 里 `from→to` 的线段，垂直距离超过 `tolerance` 的像素不算（防止把别的色相也吃进来），落在线上的像素少于区域 60% 就判定“不是这条色带”，返回 null；band 颜色不再取源像素均值，而是 `mixLab(from, to, (band+0.5)/bands)`。

接线：`PipelineOptions` 增 `gradientFrom/gradientTo: RGB | null`（默认 null），`pipeline.ts` 在 `bandPlan` 命中时若两端都设了就调 `splitRegionBetweenColours`，否则走原来的 `splitRegionByGradient`。UI 在「渐变色阶数」下加「限定两端色」复选框与两个颜色块（`pair-row`），提示写明“只影响本身就落在这条色带上的渐变区域；纯平色的色块不会凭空变成渐变”。

测试：新增 `src/core/image/gradient.test.ts` 4 项——匹配色带切成 4 条且首带更近起点、末带更近终点、各带互不重叠并覆盖整区；绿色区域配红蓝两端返回 null；纯平色返回 null；混入四分之一绿色时只覆盖靠近色带的 3/4。截图 `docs/gradient-pair.png`。

验证：tsc 干净、vitest 30 文件 251 项、build、smoke 默认样张无回归。

### 5.38 两色渐变：选两块相邻色块重绣渐变色带（本仓库自加）

用户要求把渐变从“全图自动拆带”改成“手选两块相邻区域，只在它们之间生成渐变”，并希望能调渐变风格和插针；同时要求逆向 Wilcom 的渐变算法。

**做成了什么**：多选恰好两块时，色块面板出现「两色渐变」+ 段数（2–8）+ 排线（扇形/平行）。点下去不是给原针迹换色，而是用两块的外轮廓重画一个区域，按两块颜色的连线切成 2–8 条竖带，每带用 `mixLab` 的中间色**重新生成榻榻米针迹**。结果放进 `gradientOverrides`（记录“删哪两块、加哪些块”），所以一次撤销就回到原来的两块。

**三个实际踩到的坑**：

1. **Shift 多选丢第一块**。色块行的 Shift 分支原来只把当前块塞进 `multi`，第一次普通点击选中的块不在 `multi` 里，于是永远只有 1 块。补上 `prev.length === 0 && selected` 时用 `selected` 作种子。
2. **带掩码用“带索引”扩张**，写成 `abs(owner-band) > rowSpacing*5`，4 带时阈值等于 20，每条带都覆盖整个并集，四条填充叠成花瓣。改成只在像素距离上扩张 `grow = max(1, round(rowSpacing*5))`。
3. **按轮廓切带切出透镜形**。预览轮廓经过 `smoothContours`（`traceMask → simplifyClosed → chaikin(2)`）平滑，矩形会被圆成近椭圆，拿它切带每条都是花瓣。改为按**针迹路径**栅格化（`fillPaths ?? paths`，每段用 `stampRadius = max(1.5, rowSpacing*10/2)` 的圆盘盖住），没有路径才退回轮廓扫描线。修正后带边界是直的，测试断言每带 x 落在自己的四分之一区间。

实测（400×200、红蓝两块）：4 段、红→紫→蓝、2,843 针 / 4 色 / 空走 118 mm / 8 跳 / 0 剪线。截图 `two-tone.png`。

**交界锯齿**：用户反馈“相邻两色有明显分界线”，要“嵌入插针、大细密的 Z 形线”。做法是把带的归属边界沿 y 加三角波偏移，边界在 ±`toothPx`（约 1 mm，周期 2×）内来回摆动，相邻两带在交界处交错咬合；视觉上是一条 Z 形缝而不是直线。`TwoToneOptions.edge: 'straight' | 'zigzag'`，UI 第三个下拉框「交界锯齿 / 交界直边」。测试断言锯齿与直边的 paths 不同、每段仍有针迹。

**排线方向（按 Wilcom 样张修正）**：首版直接沿用全图的 `angleDeg` 并在扇形模式下逐带旋转，用户拿 Wilcom 的渐变样张指出“所有针迹应该一个方向，不能跟着色带转”。改成：`TwoToneOptions.angleDeg` 变可选，不给时自动取 `atan2(dy,dx)`（沿渐变轴：红→蓝是左右渐变，针迹就左右走；每带是从左到右的一列 W 形针迹，颜色在带边界处切换）；`parallel` 所有带共用这一角度，`fan` 只是可选的 ±12° 轻微偏转。测试断言水平渐变时总 `|dx| > 4|dy|`。教训：色带方向是**缝线方向**的基准，针迹应顺着渐变方向走，而不是横切。

**参数改动进撤销栈**：`EditSnapshot` 增加 `options: PipelineOptions`，`restore` 整体 `setOptions(snap.options)`；`usePreset`/`useFabric` 先 `pushUndo()`；`patch` 对滑杆做 0.7 秒合并（`optionUndoAt` ref），避免拖一次滑杆塞几十步。实测：套用「线条线稿」4,308→4,106 针，`Ctrl+Z` 回到 4,308 针与「智能默认」。

**Wilcom 渐变证据补充**：`MOD1.DLL` 导出 `GradientSpacingEffect`（构造/析构）与 `InputALevel2::OverlapGradient` / `InputCLevel2::OverlapGradient` / `SetOverlapGradient`。这解释了两点：Wilcom 的渐变是**间距/重叠**沿对象变化（密度渐变），颜色分带只是其中一种表现；它的“分界线”不明显，是因为针距本身在过渡区改变，而不是靠锯齿边界。当前实现用颜色带 + 锯齿近似；下一步可在每带内把 `rowSpacing` 从一块的行距插值到另一块的行距，做真正的密度渐变。

**Wilcom 的渐变是什么**：在 `D:\Software\wilcom\EmbroideryStudio_e4.2\BIN\MOD1.DLL` 的 ASCII 串里能找到 `GradientSpacingEffect` 的构造/析构，以及 `InputALevel2::OverlapGradient`、`InputCLevel2::OverlapGradient`、`SetOverlapGradient`。这说明它的“渐变”核心不是把颜色切成几条，而是一个**间距/重叠渐变效果**：沿对象轴连续改变行距（因而明暗、密度连续变化），颜色渐变只是叠加在上面的属性。我们目前是等密度色带近似，带与带之间仍有硬边；要更接近，需要把每带的 `rowSpacing` 沿轴插值（甚至在一个对象内部逐行改变行距），这是下一步。

### 5.39 渐变提花：过渡区混色、弹窗与界面收拢（本仓库自加）

需求原话是“渐变提花”，核心不是插值色，而是**两种原始纱线在过渡区交替排列**：相邻两色中间 1/2 内按配比交替，过渡区外各保持纯色，方向顺着渐变轴，交界用锯齿咬合。

`src/core/image/twoTone.ts` 的 `mode: 'ramp' | 'mix'`：

- `mix`：`z0=(1-transition)/2`、`z1=1-z0`，两侧各留一条纯色带；过渡区切 `inside = max(4, min(16, bandCount*2))` 条窄带，按 `sequence = [A,B] / [A,B,B] / [A,B,B,B]` 取**原始两色**，不做 Lab 插值。这样线色数仍是 2，靠针数占比产生视觉混合。
- `ramp`：原来的等分带 + `mixLab` 插值。
- 交界锯齿的偏移乘 `damp = min(1, min(norm,1-norm)*6)`，只在内部接缝波动；最外轮廓不受影响，块仍是直角。
- **圆角来源**：渐变图四个角发圆不是针迹数据，而是 `smoothContours` 对贴边轮廓也做了 Chaikin——贴边的那两条边其实是画布裁切出来的直边，被平滑后成了圆角。修法：`simplified` 的点只要落在距边 1 px 内就跳过 Chaikin，内部形状照旧平滑。新增 `src/core/image/applique.test.ts` 两项验证“贴边保角、内部仍圆”。
- 方向仍是 `atan2(dy,dx)` 沿渐变轴（左右渐变→左右走线），`fan` 只做可选 ±12° 偏转。

UI 收拢：

- 选中两块相邻色块后只出现一个「渐变提花…」按钮，打开 `.gradient-card` 弹窗：模式、过渡区宽度 20–100%、混色配比、混色条数、排线方向、交界，以及生成/取消。参数不再常驻左侧，左侧因此短了一截。
- 左侧每个 `h2` 可点：事件委托给父 `.group` 加 `is-collapsed`，CSS 隐藏 `:not(h2)` 子元素，`h2::after` 的 `⌄` 旋转表示状态。class 只加在 DOM 上，React 的静态 `className` 不会在重渲染时抹掉它。
- 「面料」整组 UI 撤下（`fabrics.ts` 与测试保留，未接界面）。原因很直接：没有实机数据，推荐出来的密度只是猜的，留着会误导。
- 旧的全局「渐变伪色阶 / 渐变色阶数 / 限定两端色」三个控件也撤了：自动拆色带跟新的对象级渐变提花是两套思路，同时摆着只会让人不知道该动哪个；引擎和测试保留，预设（照片写实、渐变海报）仍按需启用。
- 「合并相同线色」改为固定开启（不再给开关）：同一线色的块连续绣、少换线是默认就该做的事，关掉只会让线序更碎。

实测（`tmp/probe-jacquard.cjs`，400×200 红蓝两块，配比 1:2、过渡 65%）：生成 10 段，`100.9 × 49.9 mm / 4,845 针 / 2 色 / 1 次换色 / 空走 206 mm / 20 跳 / 0 剪线`，弹窗字段与 toast 都正常，四角已是直角。截图 `jacquard-modal.png`、`jacquard-result.png`。

尚未做：径向渐变的曲率偏离（圆弧收得太紧时让路径稍微离理论线）、S 型配比（现在是恒定 1:1/1:2/1:3），以及真正的密度渐变（见 5.38 的 `GradientSpacingEffect` 证据）。

### 5.40 撤掉花框/改针、导入 DST 缩放与稠密预览（本仓库自加）

用户导入一份 Wilcom 导出的 97 万针 DST 后反馈：预览发黑、名字乱码、903.7 mm 比预期大；并明确说改针和花框这两个功能用不上。

**功能撤下**：左侧「花框」整组、顶栏「分幅导出」、针迹组「改针」以及全部微移/插针按钮都删了。`hoop.ts`、`split.ts`、`stitchedit.ts` 及测试留在仓库里（模块本身没问题），只是不再接界面——真实的单头/小作坊流程里，分幅和逐针微调都发生在 Wilcom 或机器面板上，放在这里只会让面板变长、撤销栈变复杂。

**导入缩放**：导入的 DST 不能重新分割，但可以整体缩放。`src/core/format/import.ts` 新增 `scalePattern(pattern, factor)`：只把每针坐标乘比例并取整，命令、线色、针数都不动；`App.tsx` 的 `importScale` 只在有 imported 时出现（10–100%），`stitchPattern` 和 `importedStats` 都走缩放后的 `importedPattern`。实测 903.7 × 508.3 mm、973,780 针的设计缩到 25% 后是 225.9 × 127.1 mm，针数仍是 973,780——**缩放不会让它变快**，只是导出尺寸和预览尺寸变小。

**发黑的两个原因**：

1. `StitchView` 的针孔层每一针画一个 `rgba(10,12,18,0.55)` 圆点，97 万个点叠起来把整幅盖成黑块。现在针数 >15 万时跳过针孔层。
2. 仿真分支的阴影、高光、布纹在密针数下整体压暗。`look` 改为 `realistic && stitches <= 150_000 ? ... : 'flat'`，超过阈值直接走平涂分支（导出仍是完整针迹）。
统计栏同时加一行「针数过多：预览已自动简化（关针孔/仿真），导出仍是完整针数」，避免被当成降针。

**名字乱码**：DST 头 512 字节里的 `LA:` 是单字节文本，Wilcom 写的是 GBK；原来用 `String.fromCharCode` 逐字节拼，中文全变 `½¥±ä`。改成 `new TextDecoder('gbk').decode(...)` 后正常显示为「渐变wilc」——后面的字没了是 DST 的 `LA:` 字段只有 16 字节，属于格式截断，不是解码问题。

**大图会崩吗**：不会。97 万针在 Node 里生成 + 编码 DST 是一次线性扫描，慢的是预览路径；现在的降级只在绘制层。真要导出，先缩到 25–50% 更现实。

验证：`tsc` 干净、`import.test.ts` 8 项（含 `scalePattern` 只缩坐标不缩针数）、`vitest` 全量、build、smoke 均通过；截图 `dst-import-scale.png`。

### 5.41 渐变提花参考条、只渐变交界与导入 DST 的边界（本仓库自加）

用户看完提花参数后提了三点：想要一张“AB 色 + 混合效果”的参考图；只想要交界线渐变；导入的 97 万针 DST 里没有任何色块、点线色只得到“没有色块在用”。

**参考条**：`App.tsx` 的提花弹窗顶部加一块 `<canvas width=480 height=120>`，用 `toneColours`（当前选中的两块的真实颜色，没有选中时用红/蓝示例）按 `toneMode / toneTransition / toneRatio / toneBands / toneEdge` 实时绘制：左右纯色区、过渡区条带（mix 交替原始两色，ramp 用 `createLinearGradient` 插值）、细横线表示针迹沿轴走、交界处画锯齿接缝。参数一改立刻重画，不用先生成再撤销。弹窗下方注明 A/B 的十六进制值。

**只渐变交界**：`twoTone.ts` 的 `transition` 下限从 0.1 放到 **0.02**，UI 滑杆改为 2–100%。过渡区极窄时不能仍切 16 条——每条会比一行针距还细、根本绣不出来；当 `transition < 0.15` 时按 `stripPx = max(18, rowSpacingMm*60)` 把条数压到 `max(2, round(transition*轴长/stripPx))`，保证每条大约 2 mm。这样 2–5% 就是“两根线只在交界处交替、两侧纯色”，测试断言首末块仍分别是 A/B 纯色。

**导入 DST 的边界**：导入文件只有 `Pattern`（针迹+线程），没有 `DesignBlock`，所以 `blockRows` 为空。`selectColourFamily` 在 `imported && editedBlocks.length === 0` 时改为提示“导入的 DST 只有针迹，没有色块层：可以缩放和重新导出，但不能改色块或做渐变提花”；色块面板同时显示一行同样的说明。这不是 bug，是数据模型不同；要做“导入后也能渐变”，得先把针迹按色段反推成块（等于重新数字化），当前没做。

**适用范围**：帮助面板新增第 9 节，README 开头新增「适用范围」：能做图片→绣花、8 格式导出、DST 缩放；不能做导入 DST 的色块编辑/提花、字母自动数字化、亮片/绗缝、自动分幅。这比只在 README 技术细节里写“已知限制”更容易被用户先看到。

截图 `gradient-modal.png`（参考条是红色 A → 蓝色 B，中间 1:1 交替 + 锯齿交界）。

### 5.42 交界跟随曲面、左原图/右示意（本仓库自加）

用户拿一张黄色蛋形图试提花：亮面和暗面之间本来是一条弯的过渡，生成后却变成直线；并建议示例图左边放原图、右边放生成效果。

**为什么会被拉直**：旧实现把所有像素投影到两块质心的连线上得到 `t`，等 `t` 的线必然是一族**互相平行的直线**。两块的颜色分界在图片上其实是一条曲线，用直线族去切，曲面交界就被抹平了。

**改成等距线**：`twoTone.ts` 新增 `distanceField(mask, width, height)`，用 8 邻域 BFS 求每个像素到 A、到 B 的步数 `distA/distB`；`mode === 'mix'` 时 `t = 0.5 + (distA - distB) / axisLen`。`t` 相同的点就是“离共享缝一样远”的点，条带自然与弯曲交界平行。这里除以的是 `axisLen`（两端质心距），不是过渡区宽度——过渡区宽度由后面的 `z0/z1` 控制；若在 `t` 里再乘一次 `transition`，2% 的“只渐变交界”会被压成亚像素，测试里表现为只剩两条纯色端带。

**色阶模式不换语义**：`ramp` 仍用质心投影、等分带、`mixLab` 插值。色阶要的是沿整条轴均匀铺色，等距线会让色带按局部宽度压扁；只有提花混色的“窄条交替”需要贴着缝走。

**新增测试**「follows a curved seam instead of straightening it」：A/B 的公共边是 `50 + 18·sin(y/18)`，两块各给一组水平针迹行，生成后取中间条带，断言它的 x 跨度 > 6（投影法会是常数）。原「straight bands」测试继续保证 ramp 仍是直带。

**对照图**：弹窗原来的单条参考 canvas 改成两栏——左边 `loaded.previewUrl` 原图，右边按当前参数画的示意（mix 的条带边界也画成正弦弯，避免“示意是直的、生成是弯的”造成误解），下方标 A/B 色号；`transition` 到 2–5% 时能直接看出只有交界一条窄带在混色。

截图 `gradient-modal.png` 更新为左原图、右弯条带示意。

### 5.43 提花命名与换图清缓存（本仓库自加）

用户指出两点：色块列表里提花生成的块仍标成「渐变」；在一张图上改过颜色后，导入下一张图会沿用上次的颜色。

**命名**：提花块在数据里仍复用 `kind: 'gradient'`（重组、排序、改针法都按这个 key 走），只把 UI 的 `KIND_LABEL.gradient` 从「渐变」改成「提花」。这样列表标签、右键菜单、批量改针法的提示统一叫提花，底层不必迁移。色阶渐变仍通过 `mode: 'ramp'` 表达，两者共用同一个 kind 是刻意的：它们都表示“从两块相邻色块重绣出来的过渡块”。

**换图清缓存**：`handleImage` 原来只清了 `names` 和 `customPalette`，泄漏的证据是：上一张图把线程改成绿色，下一张图的第一条线程仍是绿色。原因是所有编辑都以**色块 id** 为 key（`colourEdits/hidden/kinds/order/spots/mergedBlocks/clones/gradientOverrides/reshaped`），而色块 id 是位置编号（`block-0`…），两张图之间必然重号，旧编辑就命中了新图的同号块。现在换图时统一清空这些映射、选中/多选、提花弹窗，并把 `undoRef/redoRef` 清掉——旧图的撤销记录同样会复活旧颜色。`tmp/probe-cache.cjs` 验证：图 A 把首线改成 `#00ff00`，图 B 的第一条线是它自己的 `#e14339`，隐藏数 0。

**教训**：以位置 id 为 key 的编辑状态，生命周期必须绑定到“当前 artwork”，而不是整个 App；只清一部分字段就会出现“颜色回来了、但名字没回来”这种半截缓存。



### 5.44 多选键位、块级参数与包边宽度上限（本仓库自加）

用户一次提了七件事：包边大得离谱、Shift/Ctrl 语义反了、点一个黄块却选中多个、右侧转换排和右键重复、复制只支持单块、节点编辑掉手柄、成品宽度位置。

**包边宽度上限**：原来的包边宽取 `block.widthEu`（2×面积/周长），设计上的本意是“窄条用宽度”，但大色块的 `widthEu` 能到十几毫米，包边直接糊满整块。`ConvertPitch` 增加 `tackWidthEu`，`convertBlock` 改成 `Math.min(60, Math.max(6, pitch?.tackWidthEu ?? TACK_WIDTH))` —— 包边永远是 0.6–6 mm 的边框，不再是块宽。玉米图最大块 `widthEu 144`，修后 tack 只比轮廓外扩约 8 eu。

**键位**：画布 additive 从 `event.shiftKey` 改成 `event.ctrlKey || event.metaKey`；列表里 Ctrl 切换单块，**Shift 做区间选择**（先普通点一块设锚点，再 Shift 点另一块，按显示顺序选中间整段；头尾即全选）。行点击不再直接 `setSelected`，以免锚点被冲掉。

**复制**：`cloneSelected` 改为支持整组——取 `multi` 的联合包围盒，每块各 `cloneBlock`，一次放到整组右侧/下方。实测 4 块选中复制，列表 11→15 行。

**块级参数**：`BlockSettings{tackWidthMm,rowSpacingMm,stitchLengthMm,placementSpacingMm}` 以块 id 为 key 存进 App，`pitchFor(id)` 把覆盖值换成 `ConvertPitch` 传给 `convertBlock`；`placementSpacingEu` 控制定位虚线的疏密。UI 只对改过针法的块生效，纯填充块的密度仍归全局行距——已经绣好的针迹不会因为“只改一块”而重排。

**节点编辑**：拖动中的斜纹反色会在被编辑的块上叠一层，看起来像整块变深；`selectionRings` 在 `nodeEdit` 时返回空。提交后保留同一组手柄（原来会重新按新轮廓采样，手柄跳动或消失）。真正的 Bezier 钢笔还没做：当前节点是折线顶点，移动后整块按新多边形重绣。

**重复线色**：`composePattern` 只在“当前线色变化”时新建线程，同一颜色不相邻时会留下两条同 hex 的线程，点其中一条会把所有该色块都选进来——这是机器重穿同色的真实线序，不是选择 bug；要合并就用「合并这 N 块」或调换顺序让同色相邻。

### 5.45 线色隐藏/多选合并、色块删除与节点增删（本仓库自加）

用户这一轮提了六件事，核心是把“线色”和“色块”的语义分开，并把节点编辑变成可用的轮廓工具。

**线色 ≠ 色块**：线色的「删」改成「隐」——只是这个线色不画，块还在（点「显示」或 `Ctrl+Z` 恢复）；色块列表才是真删除，新增 `deleted: string[]`，删除后块从列表消失、统计/导出立即不含它，`Ctrl+Z` 能撤销。之前把“删除线色”实现成隐藏、又没有色块删除，语义正好反了。

**线色多选与合并**：`threadSel` + `threadAnchor` 让线色行也支持 `Ctrl` 切换与 `Shift` 区间。选两条以上时，行下方出现「合并为同一线色」：除第一条外，所选线程上的块全部改到第一条的颜色（`colourEdits`），一次 `pushUndo()`。同 hex 的“重穿同色”因此可以真正并成一条线。行右键在已多选时也直接合并。

**导入 DST 清空旧色块**：`accept` 的导入分支原来只 `setImported`，上一张图分割出来的 `result` 仍留着，于是右侧色块列表显示的是旧图的块。现在导入时 `setResult(null)` 并清空 `colourEdits/hidden/deleted/kinds/order/mergedBlocks/clones/gradientOverrides/reshaped/selected/multi`。DST 本身没有块层，清空后色块面板会提示“导入的 DST 只有针迹”。

**节点**：拖动的残影与“拖一个、别的跳位”来自重绘条件：`StitchView` 的 `restart` 只比较 `nodes` 的引用，拖动中新建数组会让引用一直变，但提交后又重新采样了手柄。现在 `nodes !== lastNodes` 触发整张重绘，提交后保留同一组 `nodePoints`。新增轮廓线双击插入节点（`onNodeDoubleClick` 找最近线段，`onNodeAdd`）与鼠标悬停节点 `Delete` 删除（至少 3 点）。PS 钢笔的“平滑/直线”切换与贝塞尔控制柄尚未做，当前仍是折线顶点。

**复制组暂隐**：`+1 / 2×2 / 镜像` 多按会叠加复制品，而且复制出来的块没有“组”的概念、不能整组移动/删除。先用 `false &&` 从界面隐藏，等做出类似 PPT 的组合再放出来。

**跳针的解释**（用户问 `跳针是啥.dst`）：该文件 4,177 条记录，STITCH 4,030 / JUMP 123 / TRIM 13 / COLOR_CHANGE 10 / STOP 1；连续 JUMP 合并后是 98 段空走。第 2 段（索引 6）只有 0.28 mm，是同一线迹内重新落针的微调，不会剪线；第 3 段（索引 101）紧跟在一次 `COLOR_CHANGE` 后面、长 1.63 mm，是新线色的起点定位，也不剪线，但它决定新色的第一针落在哪里。真正会触发剪线的是跨空白的大跳（如索引 1107 前有 `TRIM`、长 17.27 mm；索引 2242 的 33.31 mm），因为不剪会留一根横跨布面的浮线。跳到节点时看“前面是 STITCH 还是 TRIM/COLOR_CHANGE”就能判断这一段是在换色、换区，还是纯粹的空走。

### 5.46 花样包的方向规律与两个新预设（本仓库自加）

用户给了 `E:\花样`（65 个分类、6,146 个 DST）让“学习针法”。抽了 `文字`、`蝴蝶`、`蜜蜂` 三组：按色段拆开、PCA 求主轴、统计中位针长，再逐针渲染（`docs/stitch-direction-study.md`、`stitch-butterfly.png`、`stitch-text.png`）。

**三条结论**：

1. 方向是对象级的。同一只翅膀/同一个字母内部针迹平行，相邻色带只偏 5–15°；翅膀整体从翅根向翅尖放射，是一把扇形，不是每块各自随机。
2. 渐变靠窄色带。10–16 条 2–10 mm 的色带，一条带一种线一个方向，带间硬边界，没有混色；带内是 4–6 mm 长针跨短边。
3. 文字是单线描边。细笔画沿中心线往返两趟（1.1–2.4 mm 针长），笔画宽到放不下一趟线才转包针；小字不打底，转角插短针。

**改动**：新增 `presets.ts` 的 `text`（文字描边：4 色、降噪 0、包针 2.2 mm、笔画优先走线）与 `wing`（翅膀渐变：12 色、8 层、行距 0.3 mm、统一 0°）；`lineart` 收紧包针 2.4→2.0 mm、行距 0.35→0.3 mm。

**没做**：按区域 PCA 自动取角（现在是全局角度 + `multiangle`/`turning` 特例）。样本证明“每块按自身主轴取角”才最接近 Wilcom；要改在 `pipeline.ts` 的 `sewRegion` 里覆盖 `fillParams.angle`，同时要注意同一对象的相邻块角度要取接近值，不能各算各的。

### 5.47 按色块自动排线方向（本仓库自加）

5.46 的结论是“方向是对象级的”：细长色带按自己的长轴走，相邻带只差几度，方块/圆块没有可信方向。这一节把它落到引擎里。

**做法**（`src/core/image/direction.ts`）：

- `regionDirection(region)` 对掩码做协方差，取较大特征值的特征向量作主轴；`sqrt(λ1/λ2) < 1.35` 视为圆形/方形，返回 `null`，继续用全局 `angleDeg`。面积小于 60 px 也忽略，避免像素噪声定方向。
- `planRegionDirections(regions, fallback, 15)` 按面积从大到小遍历：与已有簇的角度差 ≤7.5° 就并进去（双角平均，179° 与 1° 等价），否则新建簇。这样相邻色带共用一条排线，翅膀扇形的不同扇区仍各自成簇；固定 15° 网格会把跨在格线上的两条带拆开，所以用“就近合并”而不是“量化到格子”。
- `pipeline.ts` 在切区域之后、缝之前算一次整图的方向表；`sewRegion` 增加可选 `angleOverride`，只复制 `fillParams` 的 `angle`，其余参数不动。渐变拆出的色带沿用母区域的角度。
- 选项 `autoAngle`（默认关）；`PipelineOptions`/UI 增加「自动排线方向」开关；`wing` 预设默认打开。手工块（`buildBlockFromRegion`）也按单块主轴取角。
- 测试 `direction.test.ts` 4 项：旋转 30° 长条的主轴误差 <2°、正方形返回 null、相差 5° 的两块同簇、相差 31° 的不同簇、方块回退全局角。

**限制**：只看形状主轴，没有看色带之间的相邻关系（不建邻接图），所以同一片翅膀若每个扇区只转 6°，会连成一个方向——样本里扇区一般转 10–20°，暂时够用。真正的做法是“主轴 + 邻接约束 + 最大组内跨度”，留待以后。

![自动排线方向后的翅膀](stitch-butterfly.png)

### 5.48 节点平滑/尖角与贝塞尔采样（本仓库自加）

5.45 的节点编辑仍是一串折线顶点：拖一个点，两边变成硬折角；用户要求“像 PS 钢笔那样，点能切换平滑/直线”。

**表示**：`reshape.ts` 的 `HandleNode extends Pt { smooth?: boolean }`。节点本身仍是一个坐标，`smooth` 只是标记“这里的切线要不要连续”，不存两侧控制柄——控制柄由邻居自动算：

- 切线 `t = (next - prev) / 6`（Catmull-Rom 的常用近似）；
- 每段两端只要有一端是 `smooth`，就用三次贝塞尔：`c1 = a + t(a)`、`c2 = b - t(b)`；两端都是尖角则只输出端点，形状与原折线完全一致；
- 角点到平滑点的那一段，靠角点一侧的控制点取 1/3、2/3 直线点，避免曲线在角点处冲出去。

`sampleNodePath(nodes, perSegment = 10)` 输出密集多边形，`commitNodes` 再 `toPixels` / `maskFromPolygon` 重绣——重绣链路和折线完全一样，所以针法、打底、补偿都不变。

**交互**（`StitchView` + `App`）：

- 手柄按类型画：`smooth` 圆点、尖角方块；
- 双击手柄切换 `smooth` 并立即重绣；双击轮廓线本身仍是插入新节点；
- 黄色虚线画出采样后的曲线，拖动时整张重绘（`nodes !== lastNodes`），残影与错位就没了；
- 悬停手柄 `Delete` 删除（至少 3 点）。

**取舍**：没有做“左右控制柄分别拖”。那需要把节点扩成 `{in, out}` 两个控制点、并处理互锁/断开，属于真正的钢笔工具；当前自动切线已经能调出光滑曲线，先不引入这套状态。测试 `reshape.test.ts` 12 项覆盖全尖角原样、单点平滑影响相邻两段、全平滑闭合、采样计数。

验证：`tsc` 干净、`vitest` 33 文件 275 项、build、smoke 均通过；截图 `node-edit.png`（曲线与圆/方手柄）。

## 7. 复现

```powershell
# 抓所有 DLL 的导出和字符串（需要 pip install pefile capstone）
python tmp/wilcom/scan.py

# 看某个 DLL 里关键词附近的字符串上下文
python tmp/wilcom/ui_strings.py MOD1.DLL Tatami 18
```

截图与验证脚本留在 `tmp/shot-sim.cjs`（仿真开/关）、`tmp/shot-smart.cjs`（点填）、`tmp/shot-quality.cjs`（打底/补偿/锁定），用 `npx electron` 跑。
