<div align="center">

# 几笔 DrawFew

**上传一张图，直接生成能上机的绣迹。**

尺寸、花框、颜色、针法风格都能调 · 针迹逐针可改 · 导出 8 种绣花机格式

[官网](https://drawfew.io0v0oi.com/) · [网页版](https://drawfew.io0v0oi.com/app/) · [使用手册](MANUAL.md) · [**English**](#en)

<img src="docs/readme/demo.gif" width="100%" alt="换一张图片，针迹实时重算的演示">

</div>

<a id="zh"></a>

## 三步出图

1. **上传图片** — 拖进照片、LOGO、插画、线稿都行，也能 `Ctrl` + `V` 直接粘贴，或打开 DST 文件继续改
2. **调尺寸和风格** — 填成品宽度（mm）、挑针法方案和面料，针数、换色、花框自动重算
3. **预览后导出** — 逐针看一遍，点右上角格式按钮，文件直接落到本地，拷进绣花机

<table>
<tr>
<td align="center"><img src="docs/readme/cat.jpg" width="270" alt="卡通猫转成绣迹，6 色"><br><sub>卡通猫 · 6 色</sub></td>
<td align="center"><img src="docs/readme/pumpkin.jpg" width="270" alt="南瓜转成绣迹，8 色"><br><sub>南瓜 · 8 色</sub></td>
<td align="center"><img src="docs/readme/nuts.jpg" width="270" alt="坚果转成绣迹，7 色"><br><sub>坚果 · 7 色</sub></td>
</tr>
</table>

## 能调什么

| 项目 | 可调内容 |
| --- | --- |
| **成品尺寸** | 直接填宽度（如 100 mm），自动换算针数与花框；超出单幅可自动分幅 |
| **针法风格** | 智能默认 / 卡通平涂 / 线条线稿 / 照片写实 / 渐变海报 / 徽章文字 / 贴布配色 |
| **颜色** | 线色上限、合并相同或相近色、渐变色阶数，颜色列表可逐行改色、排序、隐藏 |
| **面料** | 汗布、卫衣布、帆布、皮革、毛巾布，各自独立调密度，换面料不动颜色 |
| **针迹** | 播放/暂停/上一针/下一针、拖针位、删针、插剪线、按花框分幅 |
| **预览** | 仿真针迹（带织纹、暗影、高光）与平涂两种视图，可叠显示针点 |

## 支持格式

**PES · JEF · DST · DSB · PEC · EXP · VP3 · XXX**（共 8 种）

DST / DSB 只带针位和边界，不带尺寸元数据；PES / JEF 带花框信息。

## 下载与使用

- **Windows 便携版** — 在[官网下载区](https://drawfew.io0v0oi.com/#download)获取，解压即用，不写注册表，卸载直接删文件夹
- **网页版** — [打开即用](https://drawfew.io0v0oi.com/app/)，也能在手机浏览器里「添加到主屏幕」当 App

转换全部在**本机**完成，图片不会离开你的电脑，也不依赖网络。

> 小提示：画面越简洁（LOGO、图标、文字、扁平插画）绣出来越干净；细节多的照片会被合并成色块，建议先降色、去背景再导入。

## 从源码运行

```bash
npm install

npm run dev               # 浏览器里调试
npm run desktop:dev       # 桌面版调试（Vite + Electron）
npm run build             # 构建前端
npm run desktop:portable  # 打包 Windows 便携版到 release/
```

技术栈：React 19 · TypeScript · Vite · Electron · Capacitor

## 许可证

[MIT](LICENSE) © 布布城

---

<div align="center">

<a id="en"></a>

# DrawFew

**Upload an image, get a machine-ready embroidery file.**

Adjustable size, hoop, colors and stitch style · edit stitch by stitch · export to 8 machine formats

[Website](https://drawfew.io0v0oi.com/) · [Web app](https://drawfew.io0v0oi.com/app/) · [Manual](MANUAL.md) · [**中文**](#zh)

</div>

## Three steps

1. **Upload an image** — drag in a photo, logo, illustration or line art, paste with `Ctrl` + `V`, or open a DST file and keep editing
2. **Set size and style** — enter the finished width (mm), pick a stitch preset and a fabric; stitch count, color changes and hoop are recalculated for you
3. **Preview and export** — step through every stitch, hit a format button, and the file lands on your disk, ready for the machine

<table>
<tr>
<td align="center"><img src="docs/readme/cat.jpg" width="270" alt="Cartoon cat converted to embroidery, 6 colors"><br><sub>Cartoon cat · 6 colors</sub></td>
<td align="center"><img src="docs/readme/pumpkin.jpg" width="270" alt="Pumpkin converted to embroidery, 8 colors"><br><sub>Pumpkin · 8 colors</sub></td>
<td align="center"><img src="docs/readme/nuts.jpg" width="270" alt="Nuts converted to embroidery, 7 colors"><br><sub>Nuts · 7 colors</sub></td>
</tr>
</table>

## What you can adjust

| Setting | Options |
| --- | --- |
| **Finished size** | Enter the width (e.g. 100 mm); stitch count and hoop are derived automatically, and designs wider than one hoop are split |
| **Stitch style** | Smart default / Cartoon flat / Line art / Photo realistic / Gradient poster / Badge lettering / Appliqué palette |
| **Colors** | Thread limit, merge identical or similar colors, gradient steps; recolor, reorder or hide rows in the thread list |
| **Fabric** | Jersey, fleece, canvas, leather, terry — each adjusts density independently, so switching fabric never touches your colors |
| **Stitches** | Play / pause, step forward and back, drag stitches, delete, insert trims, split by hoop |
| **Preview** | Realistic thread view (weave, shadow, highlight) or flat view, with optional stitch points |

## Supported formats

**PES · JEF · DST · DSB · PEC · EXP · VP3 · XXX** (8 formats)

DST / DSB carry stitch positions and bounds only, without size metadata; PES / JEF include hoop information.

## Download

- **Windows portable** — grab it from the [download section](https://drawfew.io0v0oi.com/#download); unzip and run, nothing written to the registry, uninstall by deleting the folder
- **Web version** — [open it in a browser](https://drawfew.io0v0oi.com/app/), or add it to your phone's home screen

Everything runs **locally**: your images never leave your computer, and no connection is required.

> Tip: simpler artwork (logos, icons, lettering, flat illustrations) stitches cleanest. Detailed photos get merged into color blocks — reduce the color count and clean up the background before importing.

## Build from source

```bash
npm install

npm run dev               # browser dev server
npm run desktop:dev       # desktop dev (Vite + Electron)
npm run build             # build the frontend
npm run desktop:portable  # package the Windows portable build into release/
```

Stack: React 19 · TypeScript · Vite · Electron · Capacitor

## License

[MIT](LICENSE) © 布布城
