# MVT-3D

多視点カメラ 3D 人物追跡システム「MVT-3D」の紹介サイトです。公開ページ：https://easun4869.github.io/mvt3d/

---

## 维护说明

纯静态站点：没有构建步骤，改完文件 push 到 `main` 即自动发布（GitHub Pages，Deploy from branch `main` / `(root)`）。

```
index.html, tech.html          日语（默认语言，站点根目录）
en/index.html, en/tech.html    英语
zh/index.html, zh/tech.html    简体中文
404.html                       三种语言合一；用 /mvt3d/ 绝对路径（GitHub Pages 对任意层级的缺失地址都返回它）
assets/css/site.css            全站样式（颜色等设计变量在开头的 :root；各语言字体用 html:lang(en/zh) 覆盖）
assets/js/site.js              页头：导航放不下时收成「菜单」按钮；语言切换时保留当前 #章节
assets/js/replay.js            首屏 3D 回放查看器（three.js r160，已本地化在 assets/vendor/three/）；运行时文字按 <html lang> 取 STR 表
data/                          回放数据：replay.json（元数据）、replay.bin（逐帧骨骼/轨迹）、room.bin（房间点云）——三种语言共用
img/                           导出脚本生成的图，每张有 x.svg（日）/ x.en.svg / x.zh.svg；og.png 为分享图
```

### 多语言

- 三种语言是三套独立的静态 HTML，结构（元素、id、class）完全相同，只有文字不同。**改内容时三个版本都要改**；各章节 id 相同，语言切换会跳到同一章节。
- en/、zh/ 下的页面引用共享文件时用 `../assets/`、`../data/`、`../img/`，图用对应语言的 `.en.svg` / `.zh.svg`。
- 页头语言切换（`.lang-switch`）里当前语言的链接带 `aria-current="true"`；`<head>` 里的 `hreflang` alternate 链接三种语言相同。
- 手机端的表格堆叠、横向滑动提示等按章节 id 写在 site.css 末尾的 `@media (max-width: 760px)` 里，三种语言共用。

### 本地预览

```bash
cd ~/mvt3d-site && python3 -m http.server 8000
# 浏览器打开 http://localhost:8000/
```

直接双击 `index.html`（file://）时 3D 回放读不到数据，会显示静态替代图，这是正常的。

### 重新生成数据和图

`data/` 和 `img/` 里的 SVG（含 .en / .zh 版本）由 ROS 仓库里的 `src/my_python_pkg/tools/website/export_site_data.py` 生成（不需要 ROS/GPU）：

```bash
cd ~/ros2_ws && .venv/bin/python src/my_python_pkg/tools/website/export_site_data.py --out ~/mvt3d-site
```

可选参数：`--dump`（换一段骨骼 dump）、`--seconds`（回放长度）、`--start`（起始帧，默认自动挑人多且有人走动的一段）。

分享图 `img/og.png`：把 `tools/website/og_capture.html` 复制到站点根目录，本地起服务后用浏览器打开，截取 1200×630，然后删掉这个临时页面。

### 要改的占位内容

- 联系邮箱：`index.html` 里的 `contact@example.com`（搜索 `TODO`）
- 产品名 `MVT-3D` 是暂定名，改名时全局替换即可
- 如果仓库名不是 `mvt3d`，改 `index.html` / `tech.html` 中 `og:image` 的绝对地址

### 公开内容的约定

站点只放骨骼关节坐标、跟踪点、降采样点云和匿名相机编号（C1–C6）。不放任何相机画面、人脸、原始标定文件。
