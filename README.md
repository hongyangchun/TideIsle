# TideIsle · 潮屿

> 基于 **Three.js + Web Audio API** 全程序化手搓的 3D 海岛互动沙盘体验 —— 零外部模型、零外部贴图、零音频素材，纯代码构筑一座会呼吸的潮汐之岛。

![TideIsle 黄昏海湾全景](docs/screenshots/cam1-bay-panorama.png)

## 功能亮点

- **程序化多地貌海岛与手工道具**：基于确定性 FBM 高度场与坡度混合着色生成金色沙滩、热带椰林高地、层理玄武岩悬崖与中央主峰；纯程序化构建弯干摇曳椰子树、热带灌木草丛、礁石群、带旋转体积光束的红白悬崖灯塔与守塔木屋、木质海湾栈桥与随浪轻晃的小木舟、动态着色器营火、盘旋扇翼海鸥群与夜间林间萤火虫。
- **自定义 GLSL 动态海洋**：采用径向加密网格与 4 层 Gerstner 波位移着色器，结合烘焙地形水深贴图实现浅海翡翠透明渐变、菲涅尔天空反射、太阳/月亮高光闪烁以及随浪脉动的有机岸边泡沫带，海面与沙滩自然衔接。
- **24 小时连续昼夜循环**：太阳与月亮沿天穹轨迹升落，天空穹顶着色器在黎明、清晨、白昼、黄昏、暮色与星空深夜之间无缝过渡，同步驱动方向光阴影（PCFSoft）、半球光、指数雾、海面配色及夜间灯塔光束、木屋窗光、栈桥灯笼、营火与萤火虫。
- **6 个电影感机位 + 自由观察**：内置 6 个构图鲜明的预设机位，支持平滑缓动飞镜与地形安全净空防穿模；同时支持鼠标拖拽环绕与滚轮缩放自由观察，一键即可平滑复位。
- **纯 Web Audio API 合成声景**：无需任何音频文件，实时合成多层滤波海浪涌动、拍岸白沫声、微风与随昼夜节奏变化的海鸥滑音啼叫（带左右声道漂移）；遵循浏览器自动播放策略，支持一键静音与音量调节。
- **克制电影感响应式 HUD**：磨砂玻璃悬浮控制栏，适配桌面端（`1440×900` / `1280×768`）与移动端（`390×844`），支持完整键盘快捷键与一键隐藏界面。

## 场景预览

### 昼夜光影变化

| 白昼 · Daytime (`11:30`) | 黄昏 · Golden Hour (`17:45`) | 深夜 · Starlit Night (`22:30`) |
| :---: | :---: | :---: |
| ![白昼全景](docs/screenshots/time-day.png) | ![黄昏全景](docs/screenshots/time-dusk.png) | ![深夜全景](docs/screenshots/time-night.png) |

### 6 个电影机位

| ① 海湾全景 | ② 椰林沙滩 | ③ 悬崖灯塔 |
| :---: | :---: | :---: |
| ![海湾全景](docs/screenshots/cam1-bay-panorama.png) | ![椰林沙滩](docs/screenshots/cam2-palm-beach.png) | ![悬崖灯塔](docs/screenshots/cam3-cliff-lighthouse.png) |

| ④ 栈桥掠浪 | ⑤ 山顶俯瞰 | ⑥ 星月营火 |
| :---: | :---: | :---: |
| ![栈桥掠浪](docs/screenshots/cam4-jetty-waves.png) | ![山顶俯瞰](docs/screenshots/cam5-summit-overlook.png) | ![星月营火](docs/screenshots/cam6-moonlit-camp.png) |

## 快速开始

环境要求：Node.js `>= 20`

```bash
npm install
npm run dev
```

打开终端提示的本地地址（默认 `http://localhost:5173`）即可体验。

### 常用命令

```bash
npm test          # 运行纯逻辑单元测试（Node 内置 node:test）
npm run build     # 构建静态生产产物至 dist/
npm run preview   # 本地预览生产构建产物
```

## 操作说明

### 6 个电影机位
| 按键 | 机位名称 | 视角看点 |
| :---: | :--- | :--- |
| `1` | 海湾全景 | 高空俯瞰海湾、木栈桥、渔舟、椰林、主峰与悬崖灯塔 |
| `2` | 椰林沙滩 | 漫步东侧金色白沙咀，穿过摇曳椰林望向海湾与栈桥 |
| `3` | 悬崖灯塔 | 仰望东岸礁岩岬角上的红白灯塔、守塔木屋与旋转光束 |
| `4` | 栈桥掠浪 | 贴近海面掠过随波起伏的小木舟、栈桥灯笼与沙滩营火 |
| `5` | 山顶俯瞰 | 立于中央主峰之巅俯瞰热带树冠、海湾与无垠海天一线 |
| `6` | 星月营火 | 沙滩营火、林间萤火虫、星空月色与扫海灯塔光束交织 |

### 快捷键与交互
- `1` – `6`：平滑切换 6 个电影机位
- `Space`：暂停 / 继续 24 小时昼夜自动流转
- `M`：开启 / 静音 Web Audio 海浪与海鸥音效
- `R`：重置当前机位至默认构图
- `H`：隐藏 / 显示控制界面（沉浸观景模式）
- 鼠标左键拖拽 / 滚轮缩放（触屏单指拖拽 / 双指缩放）：在当前机位基础上自由环绕观察

## 技术栈与目录结构

- **渲染与构建**：Three.js、自定义 GLSL Shaders、Vite、原生 ES Modules
- **音效合成**：Web Audio API（双层滤波粉红噪声 LFO 涌浪 + FM/包络海鸥啼叫）
- **测试与 CI**：Node.js 内置 `node:test` + GitHub Actions（Node 20 & 22）

```text
TideIsle/
├── index.html                  # 页面入口与无障碍 HUD 结构
├── vite.config.js              # Vite 静态构建配置
├── src/
│   ├── main.js                 # 渲染循环、光影同步与模块装配
│   ├── data/                   # 纯数据与纯逻辑模块（可独立单测）
│   │   ├── islandMath.js       # 确定性噪声、高度场、地貌分类与海浪函数
│   │   ├── dayNight.js         # 24 小时天体轨迹、时段与大气配色插值
│   │   ├── cameras.js          # 6 个电影机位定义、缓动与防穿模净空
│   │   └── audioParams.js      # 海浪/海鸥程序化音频调度与声学参数
│   ├── scene/                  # Three.js 程序化 3D 场景模块
│   │   ├── createTerrain.js    # 多地貌地形网格与程序化微纹理
│   │   ├── createOcean.js      # 自定义 GLSL Gerstner 波与岸边泡沫海面
│   │   ├── createSky.js        # 渐变天穹、闪烁星空与流动 3D 云层
│   │   ├── createProps.js      # 灯塔、木屋、栈桥、渔舟、营火、椰林、海鸥、萤火虫
│   │   └── createCameraRig.js  # 平滑飞镜控制器与 OrbitControls 融合
│   ├── audio/
│   │   └── soundEngine.js      # Web Audio API 实时合成引擎
│   ├── ui/
│   │   └── hud.js              # HUD 状态联动与快捷键绑定
│   └── styles/
│       └── main.css            # 磨砂玻璃电影感样式与响应式适配
├── test/                       # Node 内置单元测试套件
├── docs/screenshots/           # 实机验证截图
└── .github/workflows/ci.yml    # GitHub Actions 自动化测试与构建
```
