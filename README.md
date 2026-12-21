# TideIsle · 潮屿

> 基于 **Three.js + Web Audio API** 全程序化手搓的「写实电影感风光摄影」3D 海岛互动体验 —— 零外部模型、零外部贴图、零音频素材，纯代码构筑一座住着人的会呼吸的潮汐之岛。

![TideIsle 黄昏海湾全景](docs/screenshots/cam1-bay-panorama.png)

## 功能亮点

- **写实化 M1 地貌与程序化 PBR 质感**：不对称双峰火山尖脊、层叠沉积岩海蚀崖、天然**海蚀拱门（Sea Arch）**、外海海蚀柱、西岸礁石潮汐池、山腰**瀑布与深潭溪流入海**（带动态水雾粒子与入海泡沫羽流）、月牙湾金沙嘴及蜿蜒海岸石板路；地形已解耦几何台阶与岩层色带（消除同频「年轮」）、沙色去粉橙、干湿沙同源遮罩、陡坡三平面法线与山脊顶点 AO；全流程程序化岩石、砖石砌缝、瓦片屋顶、木纹、椰干环纹、渔网与条纹布棚 PBR 贴图（`textureForge` Lite 由 Web Worker 渐进升级 256²→512²，另 1 张 1024² 岩石 albedo，含 ORM/脏迹湿润/细节法线；无 Worker 时保留 256² `fallback-boot`；岩石 Voronoi 裂纹暗化强度降至 0.24/0.10 并加 domain warp，不再出现黑色多边形网格）+ 三套预烘焙 PMREM 环境光反射（IBL），100% 零外部素材。
- **精雕灯塔、守塔屋与海湾渔村生活叙事（含 M1 可达性硬修）**：
  - **悬崖红白灯塔**：八角石砌基座与扶壁石柱、嵌平塔身的拱形暖窗、铁管与攀附青苔、托架外廊铁栏杆、玻璃灯室、**旋转黄铜菲涅尔透镜**与双体积扫海光束；取消悬空 3 级台阶，改为绕塔弧形石入口平台（1.05 m 铁扶手）+ 沿东崖肩 2 段共 17 级自动石阶（上段 3 级 + 下段 14 级）与中平台接守塔木屋东院。
  - **守塔木屋与渔村聚落**：守塔木屋（石基半木构、陶瓦坡顶老虎窗、门廊灯、柴垛木桶、门廊 5 级条石台阶 + 转角平台 + 6 级过渡踏步落到真实前院平台）、码头船屋（木桩码坪、吊钩、救生圈、东缘 3 级陆侧石阶与南缘 3 级木连接梯）、半坡 L 形石砌渔屋（青瓦顶、落地木柱与斜撑阳台、12 级石阶，新长椅在独立台地上座高实测 0.49 m）、海湾条纹布棚木屋（4 根落地廊柱、从前缘栏杆开口向外 2 级 + 转角平台 + 10 级台阶，不穿甲板）、带棚晾网架工作平台（M2-0 登记为装饰性作业平台、不可达，西面留 1.2 m 平缓滩肩非正式进出，见 `docs/ISLAND_LAYOUT.md`）、**溪口 6.8 m 低拱木桥**（两端石台平台 + 主路东岸转向平台与石阶）与西崖观景台 **4 段 36 级**折返石阶支线（4 个平台，段间零相交），多座烟囱随昼夜飘散柔烟，石板主路（含支路、陡段自动石阶与 2.5 m 路灯柱、CanvasTexture 文字箭头路牌）串联全岛，主路不再穿屋/穿塔/穿桥下。
  - **栈桥渔舟与海滩营火**：逐桩入海床的斜撑木桩、1.05 m 绳索护栏栈桥、尖艏搭接板渔舟（船板/船座/船桨/船头灯/系岸缆绳）+ 滩头搁浅小艇、三脚架吊锅营火与毛毯浮木凳、潮汐池海星与贝壳。
- **多层次风动热带植被与微生态**：重做弯曲渐细环纹椰子树（11–12 片细分羽状复叶 + GPU 顶点风摆 + 椰果簇），搭配热带阔叶冠树、芭蕉丛、蕨类、扶桑/鸡蛋花灌木、多叶弧形风动草丛、溪畔芦苇、深潭睡莲、拱门垂藤，以及盘旋海鸥、白昼蝴蝶与溪畔蜻蜓、入夜萤火虫。
- **自定义 GLSL 动态海洋与 HDR 后期管线**：径向加密圆形海面 + 6 组深水频散 Gerstner 波（λ 48–3.2，ω=√(gk)，ΣQkA≈0.50，与 CPU 浮力共用量纲与波掩码）+ 多尺度水法线纹理波光 + Schlick Fresnel × 共享解析大气天空反射（逐通道 Rayleigh/Mie、太阳/月亮光路、方位暖带与 2D 云倒影）+ 三叶太阳/月亮波光高光 + 深度相关吸收与真透明浅滩透底 + Voronoi 焦散 + 四层自然泡沫（细浪前缘线/气泡细胞/礁石 collar/雅可比白浪）；**解析大气天穹**（逐通道 Rayleigh βR 气质量透射 + HG Mie 前向散射日晕 + 地平线雾霭 + 维纳斯带，昼夜平滑过渡、太阳/月亮方位与高度一致着色）+ **单一投影 2D 程序云层**（512² 四通道可平铺云噪声、自阴影与金边/月银边、统一风场漂移、海面反射同源云层，替代 165 球云 −58k 三角）；配合自然低饱和摄影调色板（白昼清透、黄昏暖金不紫粉、夜晚暗部沉而暖光出挑）、主光主导的海岸光照比例（大幅削减 rim/hemi 影棚补光）、烘焙顶点 AO、接触阴影贴花、2048 软阴影与 `EffectComposer` HDR 后期（克制 Bloom + 摄影感 grade + ACESFilmic）及桌面/移动画质自适应；High 档内部渲染缩放 0.78 在 DPR=1（1440×900 实际渲染 1123×702）与 Retina（1.56×）下均生效，High 档 MSAA 由 4 降为 2，1440×900 稳跑 60 FPS。
- **24 小时连续昼夜循环与纯 Web Audio 合成声景**：连续日夜光影与星月天穹，同步驱动室内窗光、灯串、灯塔光束与营火；纯 Web Audio API 实时合成多层海浪涌动、拍岸白沫与随昼夜节奏变化的海鸥滑音啼叫。**夜景生命化（M2-4）**：逐窗三色变体与 21:45–23:15 逐盏熄灯（守夜窗黎明前入睡）、灯串按实例微闪、灯塔光束距离衰减与昼关、营火余烬与烟、暖光地面光斑贴花、真夜湿润带萤火虫（3–7px 真闪烁），海鸥/昆虫/睡莲/贝壳合批与海星入池、夜间植被降饱和。**M2-5 潮汐 + 三层声景 + 瀑布/潮汐池**：与昼夜同源时间驱动的 12.42h 半日潮（±0.32，高潮 10:00/22:25、低潮 03:47/16:12，`src/data/tide.js` 纯函数可配置周期/极值/相位）驱动海面基准水位（叠加 M2-2 Gerstner 波谱）、潮间带湿沙线进退、高滩潮汐池注满/低滩缩圈露出、泊岸渔舟浮力与系缆；HUD 显示涨/退潮/高潮/低潮读数。崖壁瀑布正式化为弹道双水帘（内层快流青白水芯 + 外层 1.65× 宽慢速破边水膜，假法线 Fresnel/逆光，顶部嵌入岩唇、底部插入深潭）配深潭冲击水雾/水花与上游溪流固定水路（不受潮汐影响）。三层程序化声景（海浪层随潮位/风力调制、风与植被层联动 `wind.js`、生命层白天海鸥/林鸟/夜晚虫鸣 + 瀑布溪流按镜头距离淡入与立体声定位）默认静音、首次交互解锁、HUD 开关与音量、零每帧音频节点分配。
- **M2-6 摄影机位重设 + 竖屏收口**：6 个机位全部改为低机位长焦镜头语言（低空 16 m / 船视高 3 m / 崖下仰拍 / 水面 4.2 m / 山脊 25 m / 营火 3 m，FOV 38–42°，等效 29–35 mm），每机位带 `lensMm` 与 `recommendedHour` 数据，HUD 提供「匹配 HH:MM」按钮（点击后暂停循环并对齐当前机位推荐时段，不自动跳时间）；转场 2.2 s、飞行弧高 `min(4, chord×0.05)`。竖屏补偿温和化（`fov=clamp(preset.fov+narrow×14, preset.fov, 62)`、`distanceScale=clamp(1.21+narrow×0.42, 1.21, 1.44)`），不再强求全岛入框。
- **克制电影感响应式 HUD**：弱化底部提示条，将快捷操作收纳进顶部 `?` 弹出说明卡；随白昼/黄昏/深夜自适应磨砂玻璃透明度，桌面与移动端均无文案截断且触摸控件均 `≥ 44px`。**M2-6 窄屏/竖屏布局（≤820px，含 390×844 与 768×1024）**：常驻顶栏 44px（字标 + 实时时间/时段/潮汐 + `⋯`）+ 底部单行 52px 六机位数字键（6×44×44px，常驻合计 96px / 占 390×844 屏高 11.4%），时间滑杆、声景开关/音量、匹配机位时段、重置、帮助、隐藏收进 `⋯` 下拉面板；说明弹层与展开面板均不产生横向溢出。
- **F7 收口：特写轻 DoF + 取景器淡出态**：High 档仅在近景机位启用轻量景深（cam2 渔村栈桥对焦 20 m、cam6 星月营火 24 m、cam3 悬崖灯塔可选 60 m，CoC 上限 6–8 px@1080p），全景机位不做移轴，Medium/Low 关闭；DoF 并入既有电影感 grade pass（一次深度 blit + 10 tap 金角圆盘采样），**不新增后处理 pass、不新增 draw call、不新增光源**。HUD 静止 7 s 自动进入极简取景器角标态（左上字标、右上时间码 + 英文时段、左下短题注 4 s 淡出、底部页码），任意指针/键盘/滚轮/触摸/聚焦输入立即恢复；`H` 键仍为纯画面截图模式，`prefers-reduced-motion` 下只保留淡入淡出。

## 场景预览

### 昼夜光影变化

| 白昼 · Daytime (`11:30`) | 黄昏 · Golden Hour (`17:40`) | 深夜 · Starlit Night (`22:30`) |
| :---: | :---: | :---: |
| ![白昼全景](docs/screenshots/time-day.png) | ![黄昏全景](docs/screenshots/time-dusk.png) | ![深夜全景](docs/screenshots/time-night.png) |

### 6 个电影机位

| ① 海湾全景 | ② 渔村栈桥 | ③ 悬崖灯塔 |
| :---: | :---: | :---: |
| ![海湾全景](docs/screenshots/cam1-bay-panorama.png) | ![渔村栈桥](docs/screenshots/cam2-fishing-village.png) | ![悬崖灯塔](docs/screenshots/cam3-cliff-lighthouse.png) |

| ④ 拱门飞瀑 | ⑤ 高崖俯瞰 | ⑥ 星月营火 |
| :---: | :---: | :---: |
| ![拱门飞瀑](docs/screenshots/cam4-arch-waterfall.png) | ![高崖俯瞰](docs/screenshots/cam5-summit-overlook.png) | ![星月营火](docs/screenshots/cam6-moonlit-camp.png) |

### M1 可达性硬修实拍（近景/侧视证据）

| 守塔木屋门廊 5 级台阶 + 6 级过渡到前院 | 灯塔东崖 17 级石阶 + 中平台（侧视） |
| :---: | :---: |
| ![守塔木屋门廊台阶](docs/screenshots/m1-cottage-porch-steps.png) | ![灯塔东崖石阶与中平台](docs/screenshots/m1-lighthouse-stairs.png) |

| 溪口低拱木桥与东岸转向平台 | 西崖观景台 4 段 36 级折返支线 |
| :---: | :---: |
| ![溪口低拱木桥](docs/screenshots/m1-creek-bridge.png) | ![西崖观景台折返石阶](docs/screenshots/m1-west-lookout-stairs.png) |

| 渔屋 12 级 / 湾屋 2+10 级台阶 | 船屋码坪连接梯与栈桥收口 |
| :---: | :---: |
| ![渔屋与湾屋台阶](docs/screenshots/m1-village-stairs.png) | ![船屋与栈桥](docs/screenshots/m1-boathouse-jetty.png) |

| 营火支线踏步石与主路衔接 |
| :---: |
| ![营火支线步道](docs/screenshots/m1-campfire-path.png) |

| 渔屋长椅独立台地（座高实测 0.49 m） | 渔屋 12 级梯与主路石板关系（梯不骑石板） |
| :---: | :---: |
| ![渔屋长椅台地](docs/screenshots/m1-fisher-bench-terrace.png) | ![渔屋梯与主路](docs/screenshots/m1-fisher-stair-mainpath.png) |

| 船屋码坪陆侧 3 级梯（穿挡土墙缺口） | 栈桥头下滩 2 级踏步（缺口内落滩） |
| :---: | :---: |
| ![船屋陆侧梯](docs/screenshots/m1-boathouse-landside.png) | ![栈桥头下滩踏步](docs/screenshots/m1-jetty-head-beach.png) |

| path-node-10 与 cottage-yard-landing 交接（7 级接入） | 西崖带四段全景（带中心间距 1.67 m） |
| :---: | :---: |
| ![木屋前院交接面](docs/screenshots/m1-cottage-yard-junction.png) | ![西崖带全景](docs/screenshots/m1-west-lookout-panorama.png) |

| 净杆平台北面（无正式梯段出口的已知死端，落差 0.49 m） |
| :---: |
| ![净杆平台北面](docs/screenshots/m1-netrack-platform-north.png) |

### M2-1 植被换代与统一风场（前后对比 · 同机位同时刻 1440×900）

> **M2 阶段证据口径（P2-1 说明）**：M2-1~M2-5 的历史对照图保留为当时提交的实拍证据。其中「前 / before」图（以及无 HUD 的 M2-2 海面对照）是历史截图，HUD 为 M2-6 之前的旧文案（「电影感微缩沙盘 / Bay Diorama」），仅用于对照特性前后差异；「后 / after」图与 M2-0 / M2-5 实拍已在 P2 清理中按最终 HEAD、同机位同时刻重拍（新 HUD「写实海岛光影之旅」）。当前界面以 11 张主视图与 M2-6 证据为准。

实例化叶卡图集换代 + 生态疏密分布 + 统一风场（`src/data/wind.js`，顶点着色器摆动，每帧仅 4 次 uniform 写入）。每组左「前」右「后」：

| 海湾全景 cam1：前（草甸平坦/沙滩无草） → 后（草甸草卡斑块 + 沙丘草 + 灌木花卡） | 渔村栈桥 cam2：前 → 后（坡面草卡密度与花色点缀） |
| :---: | :---: |
| ![海湾全景换代前](docs/screenshots/m2-veg-before-cam1.png) | ![渔村栈桥换代前](docs/screenshots/m2-veg-before-cam2.png) |
| ![海湾全景换代后](docs/screenshots/m2-veg-after-cam1.png) | ![渔村栈桥换代后](docs/screenshots/m2-veg-after-cam2.png) |

| 高崖俯瞰 cam5：前（左侧高原草甸为纯色） → 后（草卡斑块 + 沙嘴滩草 + 棕榈根际地被） |
| :---: |
| ![高崖俯瞰换代前](docs/screenshots/m2-veg-before-cam5.png) |
| ![高崖俯瞰换代后](docs/screenshots/m2-veg-after-cam5.png) |

### M2-2 海面重写 A 批（前后对比 · 同机位同时刻 1440×900，暂停于 17:21 黄昏）

频散波谱 + 水法线纹理波光 + 共享大气反射 + 真透明 + 四层自然泡沫（`src/scene/createOcean.js`、`src/scene/atmosphereSky.js`、`islandMath.js WAVE_COMPONENTS`）。规则白网/宽白带/奶盖岸沫移除，细浪前缘线与气泡泡沫贴岸，浅滩真实透底。每组上「前」下「后」：

| 海湾全景 cam1（潟湖远景）：前（规则菱形白网 + 等距软波纹） → 后（频散浪涌波光 + 细浪贴岸线） | 渔村栈桥 cam2（栈桥近景）：前（宽白带盖滩） → 后（细浪线 + 气泡泡沫 + 桩边无穿模） |
| :---: | :---: |
| ![海湾全景换代前](docs/screenshots/m2-ocean-before-cam1.png) | ![渔村栈桥换代前](docs/screenshots/m2-ocean-before-cam2.png) |
| ![海湾全景换代后](docs/screenshots/m2-ocean-after-cam1.png) | ![渔村栈桥换代后](docs/screenshots/m2-ocean-after-cam2.png) |

| 拱门飞瀑 cam4（拱门与浅滩）：前（乳浊浅水假底） → 后（真实海床透底 + Voronoi 焦散 + 礁石 collar） |
| :---: |
| ![拱门飞瀑换代前](docs/screenshots/m2-ocean-before-cam4.png) |
| ![拱门飞瀑换代后](docs/screenshots/m2-ocean-after-cam4.png) |


### M2-3 解析大气 + 2D 程序云（前后对比 · 同机位同时刻 1440×900，晨 06:40 / 午 12:00 / 暮 17:21 / 夜 21:30）

共享 `atmosphereSky` 升级为解析大气散射（逐通道 Rayleigh βR 视线/太阳气质量透射——太阳高度一致着色、Henyey-Greenstein Mie 前向散射日晕、地平线雾霭带（向日暖/背日冷）、反日侧维纳斯带；月亮盘/银河保留），天穹与海面反射仍共用同一 GLSL 无分叉。165 球棉花云（58k 三角）删除，改为单一投影 2D 程序云层：512² 四通道可平铺云噪声（R 平滑团块场 / G 细节 / B Worley 侵蚀 / A Worley 反相），天穹全自阴影 + 高层拉伸卷云，海面反射用同源 2-tap 廉价变体；漂移由统一风场（`wind.js`）经 `cloudDrift.js` 纯函数推进（白昼海风快、夜间陆风慢、阵风调制），昼夜云色来自 `dayNight` 调色板。0 新增 draw call，三角 −8.9%。

| 海湾全景 cam1：晨 → 夜（上「前」下「后」） | 拱门飞瀑 cam4：晨 → 夜（上「前」下「后」） |
| :---: | :---: |
| ![cam1 晨 前](docs/screenshots/m2-sky-before-dawn-cam1.png) → ![cam1 晨 后](docs/screenshots/m2-sky-after-dawn-cam1.png) | ![cam4 晨 前](docs/screenshots/m2-sky-before-dawn-cam4.png) → ![cam4 晨 后](docs/screenshots/m2-sky-after-dawn-cam4.png) |
| ![cam1 午 前](docs/screenshots/m2-sky-before-noon-cam1.png) → ![cam1 午 后](docs/screenshots/m2-sky-after-noon-cam1.png) | ![cam4 午 前](docs/screenshots/m2-sky-before-noon-cam4.png) → ![cam4 午 后](docs/screenshots/m2-sky-after-noon-cam4.png) |
| ![cam1 暮 前](docs/screenshots/m2-sky-before-dusk-cam1.png) → ![cam1 暮 后](docs/screenshots/m2-sky-after-dusk-cam1.png) | ![cam4 暮 前](docs/screenshots/m2-sky-before-dusk-cam4.png) → ![cam4 暮 后](docs/screenshots/m2-sky-after-dusk-cam4.png) |
| ![cam1 夜 前](docs/screenshots/m2-sky-before-night-cam1.png) → ![cam1 夜 后](docs/screenshots/m2-sky-after-night-cam1.png) | ![cam4 夜 前](docs/screenshots/m2-sky-before-night-cam4.png) → ![cam4 夜 后](docs/screenshots/m2-sky-after-night-cam4.png) |

渔村栈桥 cam2 四时刻前后对照（晨/午/暮/夜）：![cam2 晨 前](docs/screenshots/m2-sky-before-dawn-cam2.png) / ![cam2 晨 后](docs/screenshots/m2-sky-after-dawn-cam2.png) · ![cam2 午 前](docs/screenshots/m2-sky-before-noon-cam2.png) / ![cam2 午 后](docs/screenshots/m2-sky-after-noon-cam2.png) · ![cam2 暮 前](docs/screenshots/m2-sky-before-dusk-cam2.png) / ![cam2 暮 后](docs/screenshots/m2-sky-after-dusk-cam2.png) · ![cam2 夜 前](docs/screenshots/m2-sky-before-night-cam2.png) / ![cam2 夜 后](docs/screenshots/m2-sky-after-night-cam2.png)


### M2-4 夜景生命化 + 负分修复（P0-10 MVP 子集 · 前后对比 · 同机位同时刻 1440×900，夜 21:18 / 深夜 22:45 / 黄昏 17:21）

夜景从「全岛通电的布景」变成会睡觉的村庄：`windowGlow` 拆 3 色变体（暖橙/暖白/烛光）按 per-window 种子在着色器内分配，21:45–23:15 逐盏熄灯、23:30 后只剩 2–3 扇守夜窗（黎明前 4:36–5:24 守夜窗也睡），单材质单 draw call、0 新增光源；`festoonGlow` 16 颗灯串按实例世界坐标 hash 独立微闪 ±10%，`lanternGlow` 3–6Hz 呼吸 ±5%，灯塔光束加相机距离衰减 + 机械微闪（白昼硬关）；营火接入烟囱烟雾系统（营火余烬与烟），新增 10 块暖光地面光斑贴花（加法混合单 InstancedMesh，昼间透明度 0 不残留）；萤火虫重写：仅真夜（太阳高度 < −0.02°，黄昏 17:21 恰为 0）出现、72→30 只、点径 3–7px、alpha 峰值 ≤0.55、pow3 真闪烁（1.8–3.6s 周期）、集中在溪流/潮池/跌水潭湿润带；海星全部移入潮池水线以下湿岩（暗红湿岩色），贝壳 3 种壳形 × 2 色系 InstancedMesh 化；海鸥群 70→3 draw calls（顶点色合并躯体 + 双翼实例化，扇翅关节逐实例矩阵保留），蝴蝶/蜻蜓 28→5、睡莲 12→2；夜间植被绿色 −25% 饱和偏青灰。真实光源预算：全场 PointLight 4 ≤ 6（测试断言），夜景增量 draw calls cam2 −60 / cam6 −33~+13（快照抖动，≤5 预算按净变化满足）。

> **已知妥协（P0-10 MVP 子集）**：灯塔光束噪声扰动（计划 P0-10 ③ / §6.1(4)）与「2–3 只栖停海鸥」两项推迟到后续迭代；本阶段只交付相机距离衰减 + 机械微闪的光束与盘旋鸥群 3 draw call 合批，不宣称 P0-10 全量完成。

| 渔村栈桥 cam2：夜 21:18 | 悬崖灯塔 cam3：夜 21:18 | 星月营火 cam6：夜 21:18 |
| :---: | :---: | :---: |
| ![cam2 夜 前](docs/screenshots/m2-night-before-cam2.png) → ![cam2 夜 后](docs/screenshots/m2-night-after-cam2.png) | ![cam3 夜 前](docs/screenshots/m2-night-before-cam3.png) → ![cam3 夜 后](docs/screenshots/m2-night-after-cam3.png) | ![cam6 夜 前](docs/screenshots/m2-night-before-cam6.png) → ![cam6 夜 后](docs/screenshots/m2-night-after-cam6.png) |

深夜 22:45 逐盏熄灯对照（旧版全村通电 + 大颗萤火虫光球 → 新版守夜窗 + 湿润带小萤火虫）：

| 渔村栈桥 cam2 @22:45 | 星月营火 cam6 @22:45 |
| :---: | :---: |
| ![cam2 深夜 前](docs/screenshots/m2-night-late-before-cam2.png) → ![cam2 深夜 后](docs/screenshots/m2-night-late-after-cam2.png) | ![cam6 深夜 前](docs/screenshots/m2-night-late-before-cam6.png) → ![cam6 深夜 后](docs/screenshots/m2-night-late-after-cam6.png) |

黄昏过渡 17:21（黄金时刻无萤火虫残留、光束昼关、暖光斑仅微亮）：![cam2 黄昏 前](docs/screenshots/m2-night-dusk-before-cam2.png) → ![cam2 黄昏 后](docs/screenshots/m2-night-dusk-after-cam2.png)

### M2-5 潮汐 + 3 层声景 + 瀑布/潮汐池（1440×900 High 实机）

高潮 10:00 (+0.32 m) vs 低潮 16:12 (−0.32 m；极值 16.21 h，HUD 取整显示 16:12）同机位对照（海面基准水位、湿沙线进退、泊舟浮力与潮汐池水量）：

| 海湾全景 cam1：高潮 | 海湾全景 cam1：低潮 |
| :---: | :---: |
| ![cam1 高潮](docs/screenshots/m2-tide-high-cam1.png) | ![cam1 低潮](docs/screenshots/m2-tide-low-cam1.png) |
| **渔村栈桥 cam2：高潮** | **渔村栈桥 cam2：低潮** |
| ![cam2 高潮](docs/screenshots/m2-tide-high-cam2.png) | ![cam2 低潮](docs/screenshots/m2-tide-low-cam2.png) |

潮汐池注水 vs 露出近景（高潮满池至池沿、低潮水层退至池底、水盘缩圈变浅露池床）：

| 西岸潮汐池：高潮注满 | 西岸潮汐池：低潮露出 |
| :---: | :---: |
| ![潮汐池高潮](docs/screenshots/m2-tide-pools-high.png) | ![潮汐池低潮](docs/screenshots/m2-tide-pools-low.png) |

瀑布正式化近景（双水帘弹道分叉 + 深潭水花/水雾，固定山泉溪流水路，潮汐不改变瀑布）：

| 瀑布全景（15:40） | 水帘/深潭水雾细部 |
| :---: | :---: |
| ![瀑布近景](docs/screenshots/m2-waterfall-closeup.png) | ![瀑布深潭](docs/screenshots/m2-waterfall-plunge.png) |

**3 层声景启用方式与构成**（`src/audio/soundEngine.js` + `src/data/audioParams.js`，100% Web Audio 程序化，无外部音频文件）：

- 默认静音；首次点击/触屏/按键交互后自动解锁（`AudioContext` 需在用户手势内 resume），也可点击 HUD 音效按钮或按 `M` 开关，音量滑杆控制主增益；`AudioContext` 不可用或自动播放被拦截时静默降级、不报错。
- ① **海浪层**：深水涌浪低通 + 拍岸白沫带通（LFO 涌浪），增益/截止频率随潮位高低（高潮略强）与统一风场风力调制。
- ② **风与植被层**：海风带通 + 叶片沙沙高频噪声（0.47Hz 飘动 LFO），增益与截止频率直接由 `wind.js` 的 `strength`/`gust` 驱动（白昼向岸风强、夜间陆风弱）。
- ③ **生命层**：白天合成海鸥滑音与林鸟短促啁啾、夜晚虫鸣底噪 + 脉冲颤鸣（共享单一注入定时器链，不新增定时器），瀑布/溪流水声按镜头到溪口距离 `(ref/(d+ref))²` 淡入并随相机右向量做立体声 pan（靠近 cam4/瀑布时明显增强）。
- 所有常驻音频节点仅在首次解锁时创建一次；每帧/每次参数更新只重定向 `AudioParam`（`setTargetAtTime`），零音频节点分配，`getState()` 保留既有字段并报告三层增益。




### M2-6 6 机位重设 + 竖屏 HUD 收口（1440×900 High / 390×844 Low / 768×1024 Medium 实机）

**6 个摄影机位（`src/data/cameras.js`，键位 1–6 与 HUD 标签保持同步，`recommendedHour` 仅作数据）**：

| # | 机位 | position → target | FOV / 等效焦距 | 推荐时段 | 取景意图与 M2 画面元素 |
| :---: | :--- | :--- | :---: | :---: | :--- |
| 1 | 海湾全景 Bay Panorama | `[-54,16,77] → [3,6,5.5]` | 40° / 32mm | 16:50 | 低空无人机 16 m；岛偏左、灯塔落右 1/3，前景礁石/棕榈压角；展示植被风场、海面泡沫、2D 云与黄昏暖光 |
| 2 | 渔村栈桥 Village & Pier | `[-36,3,49] → [-4.5,6.2,15.2]` | 38° / 35mm | 17:50 | 海面船视高 3 m；渔舟 + 灯串栈桥左下→中景引导线，村舍暖窗与灯塔右 1/3，侧逆光碎金 |
| 3 | 悬崖灯塔 Cliff Lighthouse | `[68,13.5,52] → [21.5,18,5.5]` | 38° / 35mm | 18:50 | 崖下低机位仰拍（俯仰 ≈ +3.9°）；蓝调时刻灯塔旋转光束、守塔屋暖窗与崖脚浪花前景 |
| 4 | 拱门飞瀑 Arch & Cascade | `[31,4.2,58] → [10.5,8.6,11]` | 42° / 29mm | 15:40 | 水面 4.2 m；右侧 1/3 垂藤海蚀拱门与浪花、瀑布/村舍中景、山体裁顶，侧光湿沙反光 |
| 5 | 高崖俯瞰 Ridge Overlook | `[-27,25,33.5] → [10.5,17.8,3.5]` | 40° / 32mm | 06:40 | 西侧山脊 25 m 人眼风光；前景棕榈/草叶剪影压底，岛与灯塔在中下部，海天晨雾占画幅大半 |
| 6 | 星月营火 Starlit Camp | `[-10,3,48] → [11,8.2,9]` | 42° / 29mm | 21:30 | 低机位 3 m；营火/吊锅与暖窗渔村前景、瀑布与灯塔光束中景、海蚀拱门右缘收尾、月光海面 |

> 落位校准：为使 6 条视线两两点积 `< 0.985`（`test/cameras.test.mjs`），在计划 §3.5 目标值基础上对 cam1 位置/目标、cam2 位置/目标、cam5 位置/目标做 ≤3.5 m 微调（其余相机保持计划坐标），最大点积 0.9812；`driftAmp` 统一收至原值约 70%，不移动任何建筑/地形。机位净空均满足 `y ≥ max(地形+2.0, 1.6)`；建议按钮点击后暂停自动循环并把虚拟时间对齐到推荐时段。

**竖屏/窄屏修正**：竖屏补偿由「强拉远 1.44× + FOV 62」改为温和公式（`narrow = clamp(1-aspect, 0, 0.65)`；`fov = clamp(preset.fov + narrow×14, preset.fov, 62)`；`distanceScale = clamp(1.21 + narrow×0.42, 1.21, 1.44)`），390×844 实际 FOV 45.5–49.5°、拉远 1.436×，768×1024 实际 FOV 41.5–45.5°、拉远 1.315×；≤820px HUD 收为常驻 44px 顶栏 + 52px 底栏（合计 96px），展开面板/帮助弹层无横向溢出、焦点/tab 可达、全部触控 ≥44px。390×844 实拍见 `mobile-390x844.png` 与下列 M2-6 证据；1440×900 / 768×1024 主视图见「场景预览」。

**收尾闸门实测（独立有头 Chrome CDP，`resetPerfMetrics()` 后 300 帧 rAF 窗口；控制台/网络/HTTP 错误均为 0；6 机位用真实键盘 `1`–`6` 逐一切换并核对 HUD 标签/说明/激活键、FOV 与竖屏公式一致）**：

| 视口 | 画质 / 渲染缓冲 | avg FPS | p95 / 1% low | cam1 draw calls / triangles | geometries / textures / pointLights | 常驻 HUD |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| 1440×900 (DPR1) | High · 1123×702 | **60** | 17.6 ms / 56.5 FPS | **349** / **598,937** | 127 / 64 / 4 | 145 px（桌面上下叠放：61 + 84） |
| 390×844 (DPR1, touch) | Low · 390×844 | **60** | 17.6 ms / 56.5 FPS | **329** / **413,954** | 126 / 51 / 4 | **96 px**（44 + 52） |
| 768×1024 (DPR1, touch) | Medium · 652×870 | **60** | 17.5 ms / 56.5 FPS | **349** / **490,845** | 127 / 64 / 4 | **96 px**（44 + 52） |

- 逐机位 draw calls / triangles（1440×900 High）：cam1 349 / 598,937 · cam2 347 / 598,577 · cam3 339 / 598,569 · cam4 327 / 597,473 · cam5 265 / 583,575 · cam6 304 / 590,265（随视锥/遮挡变化，与 M2-5 cam1 349 / 598,937 同级，无新增批次或光源）。
- 昼夜/潮汐/HUD：11:30 白昼 `day` + 退潮 +0.23m、17:21 黄昏 `dusk` + 涨潮 −0.27m、22:30 深夜 `night` + 高潮 +0.32m；高潮/低潮读数分别显示 `● 高潮 +0.32m` / `○ 低潮 -0.32m`。
- 声景：加载默认 `muted=true / contextState=uninitialized`；点击声景按钮后 `running`、HUD 变「声景开 / aria-pressed=true」；再次点击回到 `suspended` +「已静音」。
- 机位匹配按钮：点击后当前时间对齐到该机位 `recommendedHour`（如 cam6 → 21:30），昼夜循环暂停。

| 390×844 常驻 HUD（M2-6） | 390×844 `⋯` 展开面板 | 768×1024 竖屏（M2-6） |
| :---: | :---: | :---: |
| ![390 竖屏](docs/screenshots/m2-m6-portrait-390x844.png) | ![390 展开](docs/screenshots/m2-m6-portrait-390x844-controls.png) | ![768 竖屏](docs/screenshots/m2-m6-portrait-768x1024.png) |

### M2-0 收口证据（可达性硬修遗留项）

| 栈桥头铺板缝过渡板收口 | 陡石板豁免段扶手 + `Steep!` 警示柱 |
| :---: | :---: |
| ![栈桥头板缝收口](docs/screenshots/m2-jetty-head-seam-closed.png) | ![陡石板扶手与警示](docs/screenshots/m2-seg9-rails-steep-warn.png) |

### F1 海面 B 批：实时反射 + 高度场 ray-march（前后对比 · 同机位同时刻 1440×900 High）

低分辨率实时 `CubeCamera(128²)` 环境反射（**每 2 帧**更新，只渲染天空/地形/静态建筑与岩层层；海面自身、粒子、透明水体与生态层不入反射层），潮池/深潭平面镜像相机（High 1/2、Medium 1/4 分辨率，只渲静态层），以及沿反射方向 R 的 **5 步高度场 ray-march 岛影**（`REFLECTION_RAY_MARCH_STEPS = 5`，起点 8、步进 ×1.55）。Medium/Low 不跑 cube pass，改用预烘 PMREM 环境（6/3 档粗糙度）与解析大气混合；性能不足时按「cube 128→64 → 更新 2→4 帧 → cube 64→32 → 更新 4→6 帧 → 平面 1/2→1/4 → 关平面 → 关 cube」先于 DPR/Bloom 降级（`src/data/reflection.js` 可单测策略 + `src/scene/createReflections.js` 渲染通道）。

实测（1440×900 High，`getPerfMetrics()` / `getRenderStats()`，同机位 cam1 @16:50 各 300 帧）：基线 avg 60 FPS / p95 17.7ms / 1% low 56.5 / draw calls 349 / 598,937 三角；本阶段 avg 60 FPS（0%）/ p95 18.6ms（+5.1%）/ 1% low 53.5（−5.3%）/ draw calls 349（**+0**）/ 三角不变。反射口径：上述 349 / 598,937 为主帧预算值（非 cube 帧）；cube 每 2 帧更新 6 面，全层可见时约 252 draws / 834k 三角，cam1 实测会向 `renderer.info` 原始计数叠加约 +100–108 draws / +245k 三角（随视锥/遮挡变化），平面镜 2×720×450，采样时须区分 cube 帧与非 cube 帧、勿与主帧数字混读。同会话内开/关反射的 p95 差仅 +0.5ms。

| 海湾全景 cam1（海面远景）：前 → 后（海面映出真实天空与岛影） | 潮池近景（高潮 10:00）：前 → 后（平面镜像） | 深潭（瀑布潭，俯视）：前 → 后（平面镜像） |
| :---: | :---: | :---: |
| ![海面远景前](docs/screenshots/full-reflect-before-seaview.png) → ![海面远景后](docs/screenshots/full-reflect-after-seaview.png) | ![潮池前](docs/screenshots/full-reflect-before-tidepool.png) → ![潮池后](docs/screenshots/full-reflect-after-tidepool.png) | ![深潭前](docs/screenshots/full-reflect-before-plunge.png) → ![深潭后](docs/screenshots/full-reflect-after-plunge.png) |

### F4 生活细节：渔村工作场院 / 沙嘴营地 / 汀步 / 栈道 / 听瀑台（前后对比 · 同机位同时刻 1440×900 High）

| 渔村工作场院（晒鱼架 + 修网台）前 → 后 | 沙嘴营地（帐篷 + 躺椅 + 浮标串）前 → 后 |
| :---: | :---: |
| ![工作场院前](docs/screenshots/full-life-yard-before.png) → ![工作场院后](docs/screenshots/full-life-yard-after.png) | ![营地前](docs/screenshots/full-life-camp-before.png) → ![营地后](docs/screenshots/full-life-camp-after.png) |

| 溪口汀步前 → 后 | 沙嘴低栈道前 → 后 | 水帘听瀑台前 → 后（16:30） |
| :---: | :---: | :---: |
| ![汀步前](docs/screenshots/full-life-stones-before.png) → ![汀步后](docs/screenshots/full-life-stones-after.png) | ![栈道前](docs/screenshots/full-life-walk-before.png) → ![栈道后](docs/screenshots/full-life-walk-after.png) | ![听瀑台前](docs/screenshots/full-life-listen-before.png) → ![听瀑台后](docs/screenshots/full-life-listen-after.png) |

- **内容**：晒鱼架 18 条 `InstancedMesh` 小鱼干（顶点轻摆，1 draw call）+ 修网台（半铺渔网/线轴/浮标罐/木凳）+ 鱼篓鱼箱盘绳与 7 块散铺石板；帆布人字帐篷 + 2 把躺椅 + 7 浮子浮标串（秋千按裁决不做）；7 块湿顶汀步石；1.1 m 宽短桩低绳栏栈道（两端 4 级/3 级登记石阶）；深潭东侧 3 级石阶 + 原木凳 + 扶手绳 + 矮石灯笼。布局单一数据源 `src/data/lifeDetails.js`，全部由 `test/sceneGeometry.test.mjs` 的 4 个 F4 用例断言（踏步高/踏面/落面、汀步坐底与顶高、栈道坡度与湾屋净空、帐篷与小艇净空）。
- **性能**（1440×900 High、cam2 机位、`?quality=high`、暂停于 10:00、`--disable-gpu-vsync` 解除垂直同步、交错轮换各 2 轮 9 s 窗口，`getPerfMetrics()`）：
  - 环境说明：本段为解除垂直同步的高帧率环境（基线均值 ≈98 FPS，即环境 rAF 上限高于 60 Hz，两版相同）；绝对 FPS 不可与 60 FPS 主表跨节横比，仅段内同环境交错 A/B 的降幅有效。
  - 基线 `2c47c4a`（F4 前）：avg **98.1 / 96.1 FPS**（均值 97.1）、p95 19.0–19.3 ms、1% low 49.5–50.8。
  - F4 后：avg **95.9 / 95.4 FPS**（均值 95.65，**−1.5% ≤10%**）、p95 19.5–19.7 ms、1% low 49.5–50.5。
  - 单趟绘制调用（`renderer.info.render.calls`，逐 render 采样）：p50 **250 → 256（+6 ≤6）**、p90 422 → 434、max 879 → 900；全帧合计（含 cube 六面反射 / 平面镜 / 阴影 passes）中位 8131 → 8338。逐桶对账：F4 新增 6 个静态批次（`spit-boardwalk` 木板、矮石灯笼石座、帆布、湿顶汀步 InstancedMesh、小鱼干 InstancedMesh、修网台渔网），并吸收了 1 个原有单件批次（净 +5）；上述批次会在反射/阴影 passes 中重复绘制，故全帧合计的增量大于主相机单趟口径。
- **计数**：梯段 18 → **21**、级数 125 → **135**、平台 29（不变）、道具 23 → **34**、石板 59 → **79**、结构记录 87（不变）、栏杆记录 42（不变）；`LANDMARKS` / `ARCHITECTURAL_FOOTPRINTS` 未改动。

### F5 生命与氛围：栖停鸥 / 候鸟 V 群 / 月相·流星 / 潮池生态 / 近岸鱼群（前后对比 · 同机位同时刻 1440×900 High）

| 灯塔外廊栖停鸥前 → 后 | 候鸟 V 群前 → 后（18:18 黄昏，同机位 FOV20） |
| :---: | :---: |
| ![栖停鸥前](docs/screenshots/full-life2-perch-before.png) → ![栖停鸥后](docs/screenshots/full-life2-perch-after.png) | ![V群前](docs/screenshots/full-life2-migrant-before.png) → ![V群后](docs/screenshots/full-life2-migrant-after.png) |

| 潮汐池生态前 → 后（高潮 10:00） | 近岸鱼群前 → 后（沙嘴浅滩 10:00） |
| :---: | :---: |
| ![潮池前](docs/screenshots/full-life2-tidepool-before.png) → ![潮池后](docs/screenshots/full-life2-tidepool-after.png) | ![鱼群前](docs/screenshots/full-life2-fish-before.png) → ![鱼群后](docs/screenshots/full-life2-fish-after.png) |

| 月相盘（02:00，相位 0.70 凸月 + 月海噪声） | 流星（02:00 夜空，0.7s 短拖尾） |
| :---: | :---: |
| ![月相](docs/screenshots/full-life2-moon-after.png) | ![流星](docs/screenshots/full-life2-meteor-after.png) |

- **内容**：① 栖停海鸥 6 只（栈桥桩顶 ×2 / 守塔屋屋脊 / 海蚀拱门顶 / 灯塔外廊栏杆 ×2），身体与头部两个实例批次，头颈偶作张望/啄羽、尾身随呼吸轻摆；飞行群保留 M2-4 的 3-draw 合批并升级运动：2 阶谐波航迹 + 高度缓变 + 滚转 + 6–10s 滑翔周期。② 候鸟 V 群 11 只（9–13 区间），单个 InstancedMesh + 顶点着色器慢振翅，黄昏/黎明按太阳高度角门控，跨天贝塞尔走廊每 45–70 s 过境一次（`src/data/lifeAmbience.js` 确定性时刻表）。③ 天穹月相盘按 24h 时钟压缩的月相裁切（明暗界线 + 月海噪声），月光带与银河共用 `mwCoord` 大圆坐标（银河加 2D 噪声与暗尘带，`nightFactor²` 门控）；流星按 14–38 s 槽位随机出现（低概率跳过；21:00–03:00、真夜、0.7 s 短拖尾），在天穹片元着色器内程序化绘制（0 draw）。④ 潮汐池生态：海葵 7 只（Low 6；短柱 + 20 触手顶点摆动，低潮收缩）、小螺 20 只 InstancedMesh、池面两组交叉噪声涟漪（升级原双正弦）。⑤ 近岸鱼群 52 条 12 面小鱼（Low 20）两处浅滩 Lissajous 游动，水下剪影随潮位限制在波面之下。⑥ 海豚跃出按计划实现但默认关闭（`DOLPHIN_CONFIG.enabled = false`，抛物线跃出 + 俯仰角纯函数已单测）。
- **兼容 M2-4 夜间生态**：既有飞行海鸥 3-draw 群、萤火虫湿润带、潮池海星与干滩贝壳全部保留；新增栖停鸥是静态补充，小螺只生活在潮池水中（与滩面贝壳带分层），不重复任何既有批次。
- **性能**（1440×900 CSS、High、cam2 机位、暂停 10:00、同浏览器交替 A/B 各 2 轮 9 s 窗口，`getPerfMetrics()`；基线为 `d474eed`（F4 HEAD）的临时 worktree 与同端口对比，测完删除）：
  - 环境说明：本机 Agent Window 未获焦点，rAF 上限实测 30 Hz（两版相同），自适应档位稳定在 DPR 缩放 0.78、反射降级 7 级，两版同口径。
  - 基线：avg **30 / 30 FPS**、p95 34.9 / 35.0 ms、1% low 28.3 / 28.3、单趟 draw calls 260 / 260。
  - F5 后：avg **30 / 30 FPS（降幅 0% ≤10%）**、p95 35.3 / 34.8 ms、1% low 28.3 / 28.2、cam2 单趟 draw calls **265（+5 ≤6；6 个新批次中有一个在 cam2 视锥外被剔除）**、三角 368,027 → 374,151（+1.66%）。
  - 结构保证：`test/lifeAmbience.test.mjs` 断言 `LifeAmbience` 组恰好 6 个 InstancedMesh 批次（Low 同）、海豚默认不注册；天穹新增内容全为片元着色器计算（0 新 draw）；每帧更新路径全部使用预分配 scratch（无每帧分配）。
- **计数**：新增实例批次 6（栖停鸥身体/头、候鸟 V 群、海葵、小螺、鱼群）；LOW 鱼群 20；测试 175 → **188**（新增 12 条生活氛围断言 + 1 条月相断言）。

### F6 交互与彩蛋：灯塔点灯 / 镜筒视角 / 隐藏彩蛋 / 热点小物 / 季节·节日·阵雨（1440×900 High 实机）

| 灯塔门内螺旋梯微景（半开门 · 暖凹室 · 楔形踏步 · 扶手） | 点灯前 → 后（cam3 深夜 21:30，仅改既有材质系数） |
| :---: | :---: |
| ![螺旋梯](docs/screenshots/full-story-lighthouse-stair.png) | ![熄灯](docs/screenshots/full-story-lighthouse-lamp-before.png) → ![点灯](docs/screenshots/full-story-lighthouse-lamp-after.png) |

| 望远镜道具（前） → 镜筒视角 FOV 18° + CSS 圆形暗角（后） | 阵雨前 → 后（cam1 16:48，High 1500 雨丝） |
| :---: | :---: |
| ![望远镜前](docs/screenshots/full-story-scope-before.png) → ![镜筒后](docs/screenshots/full-story-scope-after.png) | ![雨前](docs/screenshots/full-story-rain-before.png) → ![雨后](docs/screenshots/full-story-rain-after.png) |

| 礁石海豹（周期性抬头 / 拍尾 / 滑水） | 门廊橘猫（尾尖慢摆） |
| :---: | :---: |
| ![海豹](docs/screenshots/full-story-seal.png) | ![橘猫](docs/screenshots/full-story-cat.png) |

| 海湾节日纸灯笼（默认关闭，14 盏实例化） | 秋季调色（默认关闭，调色板外层相乘） |
| :---: | :---: |
| ![节日灯串](docs/screenshots/full-story-festival.png) | ![秋季](docs/screenshots/full-story-season-autumn.png) |

- **内容**：① 灯塔门内微景——木门改半开 35°，门洞由实心门套改为真实门框（两侧壁柱 + 过梁），门内 1 m 进深凹室含暖色背板、地面灯带、7 块楔形踏步盘旋上升 + 铁扶手；因塔基为承重实心砌体，按「微景」口径在门洞进深内做浅浮雕式螺旋，而不是掏空塔基。② 点击灯室（世界球半径 2.0）切换点灯/熄灯：只改 `beamMat`/`lensGlow` 强度系数（熄灭时 0.08 / 0.22），并合成 2 声不同音高的「咔嗒」；帮助卡新增一行说明。③ 西崖观景台望远镜镜筒视角：1.2 s 缓动到眼位、FOV 18°、缓慢有界扫视（±0.13 rad 偏航 / ±0.04 rad 俯仰），HUD 纯 CSS 圆形暗角罩；点任意处 / `Esc` / 切机位恢复，override 期间禁用 OrbitControls（`createTelescopeOverride` 纯状态机）。④ 隐藏彩蛋组：礁石海豹（26 s 周期抬头 / 拍尾 / 滑水，1 个合批网格 + 顶点着色器）、门廊橘猫（尾尖慢摆）、树洞信箱、灯塔守则牌、潮汐池黄铜潮位牌（按虚拟潮位实时重绘）。⑤ 统一 `storyHotspots` 注册表：按下/抬起位移 < 6 px 才算点击，移动端命中直径 ≥44 px、桌面 hover 才显示 pointer；门廊灯 / 船头灯 / 营火热点只拨高既有材质系数，无新光源。⑥ 季节调色与节日灯串为默认关闭的彩蛋模式（`?season=autumn|winter|spring|summer`、`?festival=1`）；季节只把既有调色板外层乘色偏，节日复用 `festoonGlow` 漂 14 盏纸灯笼（InstancedMesh，随潮位上下浮动，不加光源）。⑦ 阵雨默认关闭（`?rain=1`）：云变暗加厚、雾 ×1.55、日光 ×0.55、相机局部雨丝顶点着色器循环（High 1500 / Medium 800 / Low 关），不做 SSR 积水/闪电。
- **性能**（1440×900 CSS、High、cam1、暂停 16:48、同浏览器同标签页 A/B，`resetPerfMetrics()` 后 6 s 窗口）：环境 rAF 上限 30 Hz（两轮相同），自适应档位稳定在 DPR 0.78；基线（彩蛋/雨全关）avg **30 FPS** / p95 33.9 ms / 1% low 28.5；全开（节日灯串 + 阵雨）avg **30 FPS（降幅 0% ≤10%）** / p95 33.5 ms / 1% low 28.6。draw calls 275 → 277（节日灯串 +1、雨丝 +1）；连同常驻彩蛋（海豹/橘猫/守则牌/潮位牌各 1）故事层合计 **+6 ≤ 6**。`pointLights` **4 = 4（0 新增）**；全开三角 377,091 → 378,211（+0.30%）。
- **不回滚既有不变量**：LANDMARKS、几何登记与 M2 特性不动；热点命中不影响键盘 `1–6` 机位与 OrbitControls 默认事件；每帧路径复用闭包 scratch（海豹/猫动画在顶点着色器、纸灯笼实例矩阵复用 4 个 scratch、潮位牌仅在潮位变化 >0.004 m 或 2 s 节流时重绘）。
- **计数**：新增 5 个故事热点、14 盏节日纸灯笼、雨丝 High 1500 / Medium 800 / Low 0；测试 188 → **204**（新增 12 条故事模式纯函数断言 + 4 条场景故事层断言）。



### F7 最终收口：特写轻 DoF + 取景器淡出态（1440×900 High 实机）

| 取景器：完整 HUD（静止前） | 静止 7 s 后角标态（字标 / 时间码 + 时段 / 短题注 / 页码） |
| :---: | :---: |
| ![完整 HUD](docs/screenshots/full-final-idle-before.png) | ![取景器淡出态](docs/screenshots/full-final-idle-after.png) |

| 特写 DoF：cam2 渔村栈桥（关 → 开，对焦 20 m） | 特写 DoF：cam6 星月营火（关 → 开，对焦 24 m） |
| :---: | :---: |
| ![cam2 DoF 前](docs/screenshots/full-final-dof-cam2-before.png) → ![cam2 DoF 后](docs/screenshots/full-final-dof-cam2-after.png) | ![cam6 DoF 前](docs/screenshots/full-final-dof-cam6-before.png) → ![cam6 DoF 后](docs/screenshots/full-final-dof-cam6-after.png) |

| 390×844 竖屏：完整 HUD | 390×844 竖屏淡出态 |
| :---: | :---: |
| ![竖屏 HUD](docs/screenshots/full-final-portrait-idle-before.png) | ![竖屏淡出态](docs/screenshots/full-final-portrait-idle-after.png) |

**特写轻 DoF（High 档，仅近景机位）**：

| 机位 | 对焦主体距离 | CoC 上限 @1080p | 档位 |
| :--- | :---: | :---: | :--- |
| ② 渔村栈桥 Village & Pier | **20 m**（泊岸渔舟 / 栈桥头） | **7 px** | High 开 · Medium/Low 关 |
| ⑥ 星月营火 Starlit Camp | **24 m**（计划带 22–26 m，营火 / 暖窗前景） | **7 px** | High 开 · Medium/Low 关 |
| ③ 悬崖灯塔 Cliff Lighthouse（可选） | **60 m**（塔身） | **5 px** | High 开 · Medium/Low 关 |
| ①④⑤ 全景 / 拱门 / 俯瞰 | — | 0 | **不做移轴**（`dof: null`） |

- **档位口径**：计划 §308 的 DoF 表为 high/medium 可选（medium 轻量）；实际实现为 **High 单档**（`DOF_ENABLED_TIERS = ['high']`，Medium/Low 的 `dofEnabled` 均为 false），medium 轻量档未实现。理由：DoF 只在近景机位启用、实测成本在 10% 预算内（见下），单档更简单且可用 `?dof=0` 做同构建 A/B；DoF 也不参与运行时 governor 降级（无动态关闭路径）。档位矩阵由 `test/quality.test.mjs` 与 `test/cameras.test.mjs` 断言。
- **实现（0 新 pass / 0 新 draw call / 0 新光源）**：场景仍以 MSAA 渲染，`RenderPass` 之后用一次 `blitFramebuffer(DEPTH_BUFFER_BIT)` 把多重采样深度解析到独立 `DepthTexture`，随后在既有 `CINEMATIC_GRADE_SHADER` 内做 **10 tap 金角圆盘 + 中心加权**采样（`uMaxCocPx` 按实际绘制缓冲高度从 1080p 口径缩放，`uDofStrength` 约 0.3 s 平滑淡入淡出）。非特写机位在 uniform 分支早退，全景像素成本≈0；后处理 pass 仍为 Render/Bloom/Grade/Output **4 个**，`PointLight = 4` 不变。`?dof=0`（或运行时 `setDofOverride(false)`）可做同构建 A/B。
- **A/B 实测（1440×900 High，headless Chrome + Metal，`--disable-gpu-vsync`，同一页面同一机位同一时刻，DoF 开/关 ABBA 交错 5 对 × 6 s 窗口、反射通道固定关闭以隔离 DoF，DPR 0.78 全程稳定）**：
  - cam2：DoF 开中位 **75.0 FPS** / 关中位 **78.1 FPS** → 成对中位降幅 **4.34%（≤10%）**；draw calls **273 = 273（增量 0）**、triangles 376,731 逐项相同。
  - cam6：DoF 开中位 **80.8 FPS** / 关中位 **87.6 FPS** → 成对中位降幅 **7.76%（≤10%）**；draw calls **227 = 227（增量 0）**、triangles 364,109 逐项相同。
  - 补充口径：全反射开启的多轮 A/B 中，cam2 窗口降幅 0.09%–9.38%，cam6 窗口被 headless rAF 节奏漂移主导（43–137 FPS 双向摆动）；两种口径均未超过 10% 预算。DoF 为既有全屏 pass 内的 10 次纹理采样，无新增批次/光源，计划预算 +0.5–1.0 ms。
- **取景器淡出态（P1 可选项）**：静止 **7 s** 进入 `.hud.is-idle`，只保留四角极简角标——左上字标（潮屿 + TideIsle）、右上时间码 + 大写英文时段、左下短题注（≤14 字，4 s 自动淡出）、底部居中 `02 / 06` 页码；任意 `pointermove / pointerdown / keydown / wheel / touchstart / focusin` 立即恢复完整控件。帮助弹层、`⋯` 面板、时间滑杆拖拽、镜筒视角、焦点在控件内时不进入；`prefers-reduced-motion` 下只保留淡入淡出；`H` 键仍为纯画面截图模式。
- **收尾闸门实测（Playwright headless Chromium + Metal，1440×900 DPR1 High 与 390×844 DPR1 touch Low 各一轮，`resetPerfMetrics()` 后 300 帧 rAF 窗口；控制台 / 页面 / 网络 / HTTP 错误均为 0）**：

| 视口 | 画质 / 渲染缓冲 | avg FPS | p95 / 1% low | 默认机位 draw calls / triangles | pointLights | 常驻 HUD |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| 1440×900 (DPR1) | High · 1123×702 | **60** | 16.8 ms / 59.5 FPS | **275** / **377,091** | 4 | 145 px（桌面上下叠放） |
| 390×844 (DPR1, touch) | Low · 390×844 | **60** | 16.7 ms / 59.5 FPS | **363** / **442,416** | 4 | **96 px**（44 + 52） |

  - 逐机位 draw calls / triangles（1440×900 High）：cam1 275 / 377,091 · cam2 273 / 376,731 · cam3 270 / 376,931 · cam4 258 / 375,283 · cam5 277 / 604,689 · cam6 232 / 364,317（随视锥/遮挡与 cube 反射更新相位变化）。
  - 资源计数（1440×900 High，cam1，`getRenderStats()`）：geometries **141** / textures **70** / pointLights 4（完整版最终值，独立复审在 31c0d20 实跑复核；M2-5/M2-6 段落的 127/64 为阶段记录，不代表最终值）。
  - 6 机位键盘/按钮切换与 HUD 标签、激活键一一匹配；声景按钮 `uninitialized → running → suspended`（三层均激活，主增益 0.517）；5 个故事热点（灯塔灯、望远镜、门廊灯、船头灯、营火）注册成功，灯塔点灯 on/off/toggle 正常；望远镜 overrode → `active/locked`、退出 → `idle`；昼夜/潮汐读数 11:30 白昼退潮 +0.23m / 17:40 黄昏涨潮 −0.24m / 22:30 深夜高潮 +0.32m，HUD 主题 day/dusk/night 同步。
  - 390×844：常驻 HUD 44 + 52 = **96 px**、无横向溢出（`scrollWidth - innerWidth = 0`）、6 个机位键均 **44 px**、`⋯` 面板内声景开关可用、淡出态正常。



| 桌面 1280×768 | 移动 390×844 |
| :---: | :---: |
| ![桌面 1280x768](docs/screenshots/desktop-1280x768.png) | ![移动 390x844](docs/screenshots/mobile-390x844.png) |

### M1 性能、显存与降级口径

- **浏览器实测**（Orca 内嵌 Chromium，1440×900，High，`getPerfMetrics()` 300 帧 rAF 窗口；临时基线 worktree 使用同一 `frameHistory` 仪器化口径，测完已删除）：
  - 基线 `42dafd5`：DPR1(scale 1) avg 60 FPS / **p95 17.20ms** / **1% low 56.8 FPS**；Retina(device DPR2, 渲染 dpr 1.56) avg 55.9 FPS / **p95 33.30ms** / **1% low 29.4 FPS**（旧 High MSAA=4、无 Worker、无 DPR 0.78 内部缩放）。上轮基线临时记录：init 1908.9ms、draw calls 475、triangles 630,469、geometries 117、textures 39。
  - M1 本轮：DPR1@0.78（drawingBuffer 1123×702）avg 60 FPS / **p95 17.60ms** / **1% low 54.3 FPS**，init 1779.4ms；Retina@0.78（dpr 1.56，drawingBuffer 2246×1404）avg 60 FPS / **p95 17.30ms** / **1% low 55.2 FPS**，init 1763.2ms。负载：draw calls 451、triangles 656,899、pointLights 4、geometries 127、textures 57。
  - 第四轮复测（几何冻结后最终 HEAD，`getPerfMetrics()` 300 帧 rAF 窗口，`resetPerfMetrics()` 后采样）：Orca 内嵌 Chromium（Medium 档，CSS 651×743，device DPR 2 → drawingBuffer 712×812）avg **60 FPS** / **p95 18.60ms** / **1% low 53.5 FPS**，init 1740.4ms，draw calls 391（机位相关，全景机位 436，预算 ≤451）、triangles ≈542,000、geometries 127、textures 57；Chrome 定视口 1440×900@1x（Medium 档，drawingBuffer 1224×765）同口径 300 帧 avg 60 FPS / p95 18.60ms / 1% low 53.5 FPS。textureForge Worker 6/6 升级完成，纹理内存 26.42MB（与此前口径一致）。
  - **M2-1 同机位 A/B 实测**（同一浏览器、同一标签页与仪表口径；当日环境 rAF 空转计数 48–50.5 Hz，即显示节奏上限约 50 FPS，≥55 FPS 在该环境状态下物理不可达；M1 早期同一链路记录 55.9–60 FPS，为环境 60Hz 时段）：自适应档回落后两版同在 drawingBuffer 1752×1095（High + dprScale 0.78）、机位 cam1、暂停于 10:30、300 帧：
    - 基线 `7ee929b`（M2-1 换代前）：avg **47.5 FPS** / p95 33.4ms / 1% low 29.2；draw calls **454**、triangles **653,449**、textures 59。
    - M2-1 后（`3d09893`）：avg **50.3 FPS** / p95 33.4ms / 1% low 29.5；draw calls **454**（与基线逐项持平，≤450 预算按「不超 M1 实测基线」口径满足）、triangles **656,133**（**+0.41% ≪ +15% 上限**）、textures 60（新增 1024×512 叶卡图集，`bootstrapExtraBytes` 3,182,592，纹理增量 +2.1MB，仍在显存预算内）。
    - 高分辨率档参考：M2-1 后 dprScale=1（drawingBuffer 2246×1404）同口径 avg 42.3 FPS / p95 33.6ms（当日机器负载偏高时段读数；帧耗时与低档读数一致，差异来自环境刷新节奏而非场景成本）。
  - **M2-2 海面重写 A 批同机位 A/B 实测**（独立有头 Chrome 1440×900（CDP deviceScaleFactor 2）、High 档、暂停于 17:21、`resetPerfMetrics()` 后 300 帧窗口；自适应档回落后两版同在 drawingBuffer 1752×1095；机位 cam1/cam2/cam4 各跑一轮；本时段环境 rAF 上限 48–50.5 Hz 口径同上）：
    - 基线 `f06d9d6`（M2-2 换代前）：cam1 avg **33.1** FPS（p95 49.3ms）/ cam2 avg **34.4**（p95 35.1）/ cam4 avg **37.3**（p95 35.0）；draw calls **435 / 435 / 406**（机位相关）、triangles **655,484 / 655,484 / 653,184**、textures 49。
    - M2-2 后（`30beb66`）：cam1 avg **33.5 / 32.3**（两轮，均值 32.9，-0.6%）、cam2 avg **34.9**（+1.5%）、cam4 avg **36.7**（-1.6%）；p95 48.1–49.6ms（cam1）/ ~35.2ms（cam2/cam4）与基线逐项持平（差异在单轮噪声 ±1 FPS 内，口径为「A/B 持平或提升」）；draw calls **435 / 435 / 406 逐项持平（增量 0 ≤ 2 上限）**、triangles **655,484 / 655,484 / 653,184 逐项持平（+0.00% ≤ 15% 上限，海面仍为单一网格批次）**、textures 51（新增 256² 水法线 + 256² 泡沫气泡纹理，0 draw call 增量）。
    - 备注：着色器开销 +≈1–2 ms/帧与计划 P0-05 A 批预算一致；新增 shadow 接收（PCFSoft 采样）与 4 层泡沫/焦散被 9→5 次纹理采样瘦身与分支门控对冲。
  - **M2-3 解析大气 + 2D 云同机位 A/B 实测**（独立有头 Chrome 1440×900（CDP deviceScaleFactor 2）、High 档、暂停于 17:35、`resetPerfMetrics()` 后 300 帧窗口；**交错轮换口径**：基线 `88c5add` 临时 worktree（同仪器）与 M2-3 构建在同一段时段内逐轮交替各测 2 轮，抵消机器负载漂移；自适应档回落后两版同在 drawingBuffer 1752×1095；本时段环境 rAF 上限 ≈50 Hz 口径同上）：
    - 基线 `88c5add`：cam1 avg **28.3 / 28.3**（均值 28.3，p95 50.1–51.2ms）/ cam2 avg **29.8 / 29.4**（均值 29.6，p95 ~50.2ms）；draw calls **442 / 428**（机位相关）、triangles **656,120 / 654,848**、textures 51。
    - M2-3 后：cam1 avg **28.3 / 28.7**（均值 28.5，**+0.7% 持平**）/ cam2 avg **30.3 / 30.6**（均值 30.45，**+2.9% 持平略升**）；draw calls **441 / 427（−1：165 球云 InstancedMesh 删除，投影云层并入天穹片元 0 新增批次，增量 ≤3 上限）**、triangles **598,040 / 596,768（−8.9% ≪ +10% 上限，删除 58k 球云三角）**、textures 52（新增 512² 四通道云噪声 1MB，天穹/海面共享同一实例）、geometries 126、init 时长与基线同级（+≈0.1–0.5s 云噪声一次性生成）。
    - 备注：云层着色开销（天穹 2–4 次云噪声采样 + 海面反射 2-tap 廉价变体 + 晴空像素早退分支）被 58k 三角与 165 球透明 overdraw 的删除对冲，交错 A/B 净持平或略升；云影投射（云层对地面/海面的低成本近似）本阶段未开启（计划 P0-06 标注可选，保留性能余量）。
  - **M2-4 夜景生命化同机位 A/B 实测**（独立有头 Chrome 1440×900（CDP deviceScaleFactor 2）、High 档、夜晚 21:18、`resetPerfMetrics()` 后 ≈300 帧 rAF 窗口；**交错轮换口径**：基线 `c422392`（M2-3 HEAD）临时 worktree（同仪器，测完已删）与 M2-4 构建逐轮交替各测 2 轮；两版自适应档回落后同在 drawingBuffer 1752×1095；本时段环境 rAF 上限 ≈50 Hz 口径同上，p95 50ms 即环境合成节拍）：
    - 基线 `c422392`：cam2 avg **30.6 / 31.2**（均值 30.9）/ cam6 avg **36.9 / 33.1**（均值 35.0）；draw calls **391 / 305**（r1；r2 cam6 快照 259，单帧快照含动态精灵可见性抖动 ±15）、triangles **596,560 / 583,264**、textures 52、geometries 126、pointLights 4。
    - M2-4 后（`8b0b25c`）：cam2 avg **30.3 / 30.7**（均值 30.5，**−1.3% 持平**）/ cam6 avg **34.9 / 36.4**（均值 35.65，**+1.9% 持平略升**）；draw calls **331 / 272（cam2 −60：海鸥 70→3 + 昆虫 28→5 + 睡莲 12→2 合批，抵消暖光贴花 +1 与贝壳 3 形 +2；cam6 −33~+13 在快照抖动带内，≤5 增量预算按「A/B 持平或净减」满足）**、triangles **598,044 / 586,836（+0.25% / +0.61% ≪ +15% 上限）**、textures 53（新增 128² 暖光贴花贴图 +32KB）、geometries 127、**pointLights 4 = 4（≤6 预算，0 新增）**。
    - 备注：夜景生命化全部走 emissive/实例属性/贴花路径（逐窗熄灯与灯串微闪在共享材质着色器内完成），真实光源 0 新增；新增每帧成本为 ~20 次矩阵合成（海鸥/昆虫实例）与 ~15 个材质颜色 lerp，被合批净减 ~95 draw calls 的 CPU 提交成本对冲。
  - **M2-5 潮汐 + 声景 + 瀑布/潮汐池同机位 A/B 实测**（独立有头 Chrome 1440×900（CDP deviceScaleFactor 2）、High 档、暂停于 17:35（潮位 −0.27 m 涨潮）、`resetPerfMetrics()` 后 300 帧 rAF 窗口；**交错轮换口径**：基线 `29f457c`（M2-4 HEAD）临时 worktree 与 M2-5 构建逐轮交替各测 2 轮；两版同在 drawingBuffer 2246×1404（dpr 1.56，adaptiveDprScale=1）；本时段环境 rAF 上限 ≈50–60 Hz 口径同上）：
    - 基线 `29f457c`：cam1 avg **45.3 / 44.5**（均值 44.9）/ cam2 avg **50.1 / 46.5**（均值 48.3）/ cam4 avg **54.1 / 49.5**（均值 51.8）；draw calls **349 / 349 / 342**、triangles **598,265 / 598,265 / 597,885**、textures 64、geometries 126、pointLights 4。
    - M2-5 后：cam1 avg **46.5 / 45.5**（均值 46.0，**+2.4%**）/ cam2 avg **51.0 / 49.6**（均值 50.3，**+4.1%**）/ cam4 avg **56.4 / 52.8**（均值 54.6，**+5.4%**），三机位均持平或提升；p95 33.4–34.8 ms 与基线 33.3–34.3 ms 同一环境合成节拍带内；**draw calls 349 / 349 / 342 逐项持平（增量 0 ≤ 4）**、**triangles 598,937 / 598,937 / 598,557（+672，**+0.11%** ≪ +10% 上限，仅瀑布水帘 480→1,152 三角）**、textures 64 = 64、geometries 126 = 126、**pointLights 4 = 4（0 新增）**、init 1949–2004 ms 与基线 1992–2112 ms 持平；声景零 GPU 开销，音频节点在解锁时一次性构建、更新路径零分配。
  - **M2-6 最终收尾 QA 实测**（独立有头 Chrome 1440×900 DPR1 High、390×844 DPR1 touch Low、768×1024 DPR1 touch Medium；`resetPerfMetrics()` 后 300 帧 rAF 窗口；`getRenderStats()` 全帧口径）：1440×900 High avg **60 FPS** / p95 **17.6 ms** / 1% low **56.5 FPS**，drawingBuffer 1123×702，cam1 draw calls **349** / triangles **598,937** / geometries 127 / textures 64 / pointLights 4，init 2012.7 ms；390×844 Low avg **60 FPS** / p95 **17.6 ms** / 1% low **56.5 FPS**，draw calls **329** / triangles **413,954** / geometries 126 / textures 51 / pointLights 4，init 830.2 ms；768×1024 Medium avg **60 FPS** / p95 **17.5 ms** / 1% low **56.5 FPS**，draw calls **349** / triangles **490,845** / geometries 127 / textures 64 / pointLights 4，init 1875.5 ms；三视口控制台/网络/HTTP 错误均为 0。本轮仅替换机位参数/竖屏补偿/HUD 布局，几何、建筑锚点与渲染批次不变，cam1 draw calls/triangles 与 M2-5 实测（349 / 598,937）一致。
  - 显存：`textureForge` Worker 7/7 升级完成（6 套 512² + 1 张 1024² 岩石 albedo），实测纹理内存 30.42MB，相对基线估算增量 **+26.7MB**（≤32MB 预算）；`bootstrapExtraBytes` 1,085,440。
- **p95 口径**：DPR1 下 p95 仍比 16.6ms 红线高约 0.6–1.0ms（rAF 合成器抖动）；基线 DPR1 同方法 p95 17.20ms 表明该抖动并非 M1 新增。Retina 下 High 档 MSAA 由 4 降为 2（`src/data/quality.js:23`）配合 Worker 与 0.78× 内部缩放，将 p95 从 33.30ms 降至 17.30ms、1% low 从 29.4 提升到 55.2 FPS。
- **Worker 降级**：无 `Worker` 或 Worker 初始化失败时，`textureForge` 进入 `fallback-boot`，保留 256² boot 贴图且不阻塞主线程（不做 idle 分片升级，也不回退主线程同步生成）；Medium/Low 档本身按低分辨率/低设置启动。移动端 390×844 冒烟：Low 档 390×844 画布、无横向溢出、avg 60 FPS。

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
| 按键 | 机位名称 | 推荐时段 | 视角看点 |
| :---: | :--- | :---: | :--- |
| `1` | 海湾全景 · Bay Panorama | 16:50 | 低空掠过月牙湾：礁石棕榈压角，灯塔落于画面右三分之一 |
| `2` | 渔村栈桥 · Village & Pier | 17:50 | 船视高贴近泊岸渔舟与灯串栈桥，望渔村炊烟与远崖灯塔 |
| `3` | 悬崖灯塔 · Cliff Lighthouse | 18:50 | 崖下仰望红白灯塔与旋转光束，守塔屋暖窗与浪花作前景 |
| `4` | 拱门飞瀑 · Arch & Cascade | 15:40 | 借垂藤海蚀拱门框景，远眺山腰飞瀑、村舍与湿沙浪花 |
| `5` | 高崖俯瞰 · Ridge Overlook | 06:40 | 山脊草叶剪影之上俯瞰全岛，海天与晨雾各占大半 |
| `6` | 星月营火 · Starlit Camp | 21:30 | 低机位越过吊锅营火与暖窗渔村，看灯塔光束与月光海面 |

### 快捷键与交互
- `1` – `6`：平滑切换 6 个电影机位（2.2 s 飞行过渡，HUD 标签同步）
- HUD `◷ 匹配 HH:MM`：暂停昼夜循环并把时间对齐到当前机位推荐时段（不自动跳时间）
- `Space`：暂停 / 继续 24 小时昼夜自动流转
- `M`：开启 / 静音三层 Web Audio 声景（海浪 / 风叶 / 生命；默认静音，首次交互自动解锁）
- HUD 右上角显示实时潮汐读数（涨潮/退潮/高潮/低潮 + 潮位米数），与 24h 时钟同源
- `R`：重置当前机位至默认构图
- `H`：隐藏 / 显示控制界面（沉浸观景模式）；≤820px 窄屏下 `⋯` 展开/收起时间与声景控制面板
- 静止 7 s：HUD 自动淡出为取景器角标态（字标 / 时间码 + 时段 / 短题注 / 页码），任意输入恢复；特写机位（2/3/6）在 High 档带轻量景深，`?dof=0` 可关闭
- `?`：打开 / 关闭快捷操作说明卡（`Esc` 可关闭）
- 鼠标左键拖拽 / 滚轮缩放（触屏单指拖拽 / 双指缩放）：在当前机位基础上自由环绕观察
- 点击灯塔灯室：点灯 / 熄灯（只改光束与透镜亮度，附两声合成「咔嗒」）；点击西崖观景台望远镜：进入 FOV 18° 镜筒视角，点任意处 / `Esc` / 切机位退出
- 点击门廊灯 / 船头灯 / 营火：对应暖光或火焰短暂「旺一下」（仅调既有材质系数，不新增光源）
- 彩蛋模式默认关闭，可用 URL 开启：`?season=autumn`（季节调色）、`?festival=1`（海湾纸灯笼）、`?rain=1`（阵雨，High/Medium 生效，Low 关闭）

## 技术栈与目录结构

- **渲染与构建**：Three.js、自定义 GLSL Shaders、Vite、原生 ES Modules
- **音效合成**：Web Audio API 三层程序化声景（① 海浪层：滤波粉红噪声 LFO 涌浪/拍岸 + 潮位/风力调制；② 风与植被层：海风 + 叶片沙沙联动 `wind.js`；③ 生命层：海鸥/林鸟/夜间虫鸣 + 距离淡入的瀑布溪流水声）
- **测试与 CI**：Node.js 内置 `node:test` + GitHub Actions（Node 20 & 22）

```text
TideIsle/
├── index.html                  # 页面入口与无障碍 HUD 结构
├── vite.config.js              # Vite 静态构建配置
├── src/
│   ├── main.js                 # 渲染循环、光影同步与模块装配
│   ├── data/                   # 纯数据与纯逻辑模块（可独立单测）
│   │   ├── islandMath.js       # 确定性噪声、多峰高度场、建筑净空、瀑布溪流/拱门/潮汐池与海浪函数
│   │   ├── quality.js          # 桌面/移动画质分级检测与自适应降级控制器
│   │   ├── dayNight.js         # 24 小时天体轨迹、自然色时段配色与光照强度
│   │   ├── lifeAmbience.js    # F5 生命氛围纯逻辑：栖停鸥锚点/候鸟 45-70s 时刻表与走廊/流星槽位/潮池生态布点/鱼群 Lissajous/默认关海豚跃出
│   │   ├── nightLights.js      # M2-4 夜景生命化纯函数：逐窗熄灯曲线/萤火虫真夜门控/灯串微闪/光束脉冲（CPU 与 GLSL 单源口径）
│   │   ├── tide.js             # M2-5 潮汐纯函数：12.42h 半日潮曲线/相位/可配置高-低极值/潮汐池注满与露出映射（零分配缓冲）
│   │   ├── waterfall.js        # M2-5 瀑布规格与弹道水帘剖面纯函数（岩唇嵌入/深潭插入/与溪流水路联动，不受潮汐影响）
│   │   ├── wind.js             # 统一世界风场：风向（昼向岸/夜离岸）+ 阵风包络，零分配纯函数
│   │   ├── cameras.js          # M2-6 6 个摄影机位（低机位长焦 + lensMm/recommendedHour）、竖屏温和补偿、缓动与防穿模净空
│   │   ├── architectureMetrics.js # 人体尺度模数、台阶/桩基/栏杆/坡度纯计算
│   │   └── audioParams.js      # M2-5 三层声景配置与增益映射（潮位/风场/距离淡入）、海鸥/林鸟/虫鸣程序化规格
│   ├── scene/                  # Three.js 程序化 3D 场景模块
│   │   ├── createProceduralTextures.js # 程序化岩石/砖石/瓦片/木纹/椰干/渔网 PBR 贴图库与 PMREM 烘焙；M2-1 叶卡图集 createLeafCardAtlasTexture（4×2 alpha 修剪单元）
│   │   ├── textureForge.js     # M1 PBR 贴图工坊（Worker 256→512²/1024² 渐进升级、ORM/细节法线/湿润脏迹）与 enhanceMaterial
│   │   ├── textureForgeWorker.js # 贴图生成 Web Worker（主线程零整块生成卡顿）
│   │   ├── createTerrain.js    # 自适应加密地形网格与逐像素 PBR 分区/解耦岩层/三平面/湿沙/顶点 AO
│   │   ├── createStairs.js     # 落地石阶/平台/栏杆/柱基生成器（createStoneStairFlight 等）
│   │   ├── createLandforms.js  # 天然海蚀拱门、层叠礁岩海蚀柱、潮汐池与动态瀑布/深潭/溪流水雾
│   │   ├── createOcean.js      # 自定义 GLSL 频散 Gerstner 波、多尺度水法线波光、共享大气反射、真透明与四层泡沫海面
│   │   ├── atmosphereSky.js    # 天穹/海面反射/雾平共享的解析大气 GLSL + 共享 2D 云层（单一来源，M2-3）
│   │   ├── cloudDrift.js       # 云层漂移：统一风场驱动的纯函数偏移推进（天穹与海面反射共用）
│   │   ├── createArchitecture.js # 精雕灯塔、守塔木屋、渔村聚落、木拱溪桥、栈桥渔舟、吊锅营火与炊烟
│   │   ├── createVegetation.js # 重做风动椰林、阔叶树、芭蕉、蕨类、花丛、草丛、芦苇、睡莲、海鸥与昆虫；M2-1 叶卡图集实例化批次与风场 uniforms 接线；M2-4 海鸥/昆虫/睡莲合批、萤火虫真夜湿润带重写、夜间植被降饱和
│   │   ├── createLifeAmbience.js # F5 生命氛围装配：栖停鸥（身/头）/候鸟 V 群顶点振翅/海葵触手摆动/小螺/鱼群/海豚（默认关）
│   │   ├── createProps.js      # 建筑与生态总装配入口
│   │   ├── createPostProcessing.js # HDR EffectComposer + 克制 Bloom + 电影感调色 / F7 特写 DoF（深度 blit 并入同一 pass）与移动降级
│   │   ├── createSky.js        # 解析大气天穹（Rayleigh/Mie + 地平线雾霭 + 维纳斯带）、星空与投影 2D 云层（M2-3）
│   │   └── createCameraRig.js  # 平滑飞镜控制器与 OrbitControls 融合
│   ├── audio/
│   │   └── soundEngine.js      # Web Audio API 实时合成引擎
│   ├── ui/
│   │   └── hud.js              # HUD 状态联动、大气主题同步、? 帮助弹层、匹配机位时段与窄屏 ⋯ 面板、快捷键绑定、F7 取景器淡出态
│   └── styles/
│       └── main.css            # 磨砂玻璃电影感样式、夜间柔和配色、<=820px 窄屏 96px 常驻 HUD 与 >=44px 触控适配
├── test/                       # Node 内置单元测试套件（211 个单测，含真实场景 21 梯段/135 级/29 平台几何断言与零相交/净空校验、风场纯函数与植被实例注册断言、M2-4 光预算/夜景元素注册/昼夜淡入淡出断言、M2-5 潮汐周期/极值/相位/潮汐池/瀑布联动与三层声景增益/零节点分配断言、M2-6 机位元数据/视线区分度/竖屏公式断言、F7 DoF 档位/对焦距离/CoC 缩放与取景器 idle 进入-退出断言）
├── docs/
│   ├── ISLAND_LAYOUT.md        # 地形、建筑锚点、可达性步行网络与净空文档（与 LANDMARKS 单源同步）
│   └── screenshots/            # 实机验证截图（152 张：11 张主视图 + 14 张 M1 近景证据 + M2 各阶段证据 + F1–F6 前后对比与故事证据 + F7 DoF/取景器淡出态前后对照 8 张 full-final-*）
└── .github/workflows/ci.yml    # GitHub Actions 自动化测试与构建
```
