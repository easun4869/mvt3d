# MVT-3D

多視点カメラ 3D 人物追跡システム「MVT-3D」の紹介サイトです。公開ページ：https://easun4869.github.io/mvt3d/

---

## 维护说明

纯静态站点：没有构建步骤，改完文件 push 到 `main` 即自动发布（GitHub Pages，Deploy from branch `main` / `(root)`）。

```
index.html            产品页（日语）
tech.html             技术详细页
404.html
assets/css/site.css   全站样式（颜色等设计变量在开头的 :root）
assets/js/replay.js   首屏 3D 回放查看器（three.js r160，已本地化在 assets/vendor/three/）
data/                 回放数据：replay.json（元数据）、replay.bin（逐帧骨骼/轨迹）、room.bin（房间点云）
img/                  图：camera-layout / trajectories / gait-strip 由导出脚本生成；og.png 为分享图
```

### 本地预览

```bash
cd ~/mvt3d-site && python3 -m http.server 8000
# 浏览器打开 http://localhost:8000/
```

直接双击 `index.html`（file://）时 3D 回放读不到数据，会显示静态替代图，这是正常的。

### 重新生成数据和图

`data/` 和 `img/` 里的三张 SVG 由 ROS 仓库里的 `src/my_python_pkg/tools/website/export_site_data.py` 生成（不需要 ROS/GPU）：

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
