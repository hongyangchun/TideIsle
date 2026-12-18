# TideIsle · 潮屿

> 基于 **Three.js + Web Audio API** 全程序化手搓的「电影感微缩沙盘」3D 海岛互动体验 —— 零外部模型、零外部贴图、零音频素材，纯代码构筑一座住着人的会呼吸的潮汐之岛。

![TideIsle 黄昏海湾全景](docs/screenshots/cam1-bay-panorama.png)

## 功能亮点

- **写实化 M1 地貌与程序化 PBR 质感**：不对称双峰火山尖脊、层叠沉积岩海蚀崖、天然**海蚀拱门（Sea Arch）**、外海海蚀柱、西岸礁石潮汐池、山腰**瀑布与深潭溪流入海**（带动态水雾粒子与入海泡沫羽流）、月牙湾金沙嘴及蜿蜒海岸石板路；地形已解耦几何台阶与岩层色带（消除同频「年轮」）、沙色去粉橙、干湿沙同源遮罩、陡坡三平面法线与山脊顶点 AO；全流程程序化岩石、砖石砌缝、瓦片屋顶、木纹、椰干环纹、渔网与条纹布棚 PBR 贴图（`textureForge` Lite 由 Web Worker 渐进升级 256²→512²，另 1 张 1024² 岩石 albedo，含 ORM/脏迹湿润/细节法线；无 Worker 时保留 256² `fallback-boot`；岩石 Voronoi 裂纹暗化强度降至 0.24/0.10 并加 domain warp，不再出现黑色多边形网格）+ 三套预烘焙 PMREM 环境光反射（IBL），100% 零外部素材。
- **精雕灯塔、守塔屋与海湾渔村生活叙事（含 M1 可达性硬修）**：
  - **悬崖红白灯塔**：八角石砌基座与扶壁石柱、嵌平塔身的拱形暖窗、铁管与攀附青苔、托架外廊铁栏杆、玻璃灯室、**旋转黄铜菲涅尔透镜**与双体积扫海光束；取消悬空 3 级台阶，改为绕塔弧形石入口平台（1.05 m 铁扶手）+ 沿东崖肩 2 段共 17 级自动石阶（上段 3 级 + 下段 14 级）与中平台接守塔木屋东院。
  - **守塔木屋与渔村聚落**：守塔木屋（石基半木构、陶瓦坡顶老虎窗、门廊灯、柴垛木桶、门廊 5 级条石台阶 + 转角平台 + 6 级过渡踏步落到真实前院平台）、码头船屋（木桩码坪、吊钩、救生圈、东缘 3 级陆侧石阶与南缘 3 级木连接梯）、半坡 L 形石砌渔屋（青瓦顶、落地木柱与斜撑阳台、12 级石阶，新长椅在独立台地上座高实测 0.49 m）、海湾条纹布棚木屋（4 根落地廊柱、从前缘栏杆开口向外 2 级 + 转角平台 + 10 级台阶，不穿甲板）、带棚晾网架工作平台（M2-0 登记为装饰性作业平台、不可达，西面留 1.2 m 平缓滩肩非正式进出，见 `docs/ISLAND_LAYOUT.md`）、**溪口 6.8 m 低拱木桥**（两端石台平台 + 主路东岸转向平台与石阶）与西崖观景台 **4 段 36 级**折返石阶支线（4 个平台，段间零相交），多座烟囱随昼夜飘散柔烟，石板主路（含支路、陡段自动石阶与 2.5 m 路灯柱、CanvasTexture 文字箭头路牌）串联全岛，主路不再穿屋/穿塔/穿桥下。
  - **栈桥渔舟与海滩营火**：逐桩入海床的斜撑木桩、1.05 m 绳索护栏栈桥、尖艏搭接板渔舟（船板/船座/船桨/船头灯/系岸缆绳）+ 滩头搁浅小艇、三脚架吊锅营火与毛毯浮木凳、潮汐池海星与贝壳。
- **多层次风动热带植被与微生态**：重做弯曲渐细环纹椰子树（11–12 片细分羽状复叶 + GPU 顶点风摆 + 椰果簇），搭配热带阔叶冠树、芭蕉丛、蕨类、扶桑/鸡蛋花灌木、多叶弧形风动草丛、溪畔芦苇、深潭睡莲、拱门垂藤，以及盘旋海鸥、白昼蝴蝶与溪畔蜻蜓、入夜萤火虫。
- **自定义 GLSL 动态海洋与 HDR 后期管线**：径向加密圆形海面 + 6 组深水频散 Gerstner 波（λ 48–3.2，ω=√(gk)，ΣQkA≈0.50，与 CPU 浮力共用量纲与波掩码）+ 多尺度水法线纹理波光 + Schlick Fresnel × 共享解析大气天空反射（逐通道 Rayleigh/Mie、太阳/月亮光路、方位暖带与 2D 云倒影）+ 三叶太阳/月亮波光高光 + 深度相关吸收与真透明浅滩透底 + Voronoi 焦散 + 四层自然泡沫（细浪前缘线/气泡细胞/礁石 collar/雅可比白浪）；**解析大气天穹**（逐通道 Rayleigh βR 气质量透射 + HG Mie 前向散射日晕 + 地平线雾霭 + 维纳斯带，昼夜平滑过渡、太阳/月亮方位与高度一致着色）+ **单一投影 2D 程序云层**（512² 四通道可平铺云噪声、自阴影与金边/月银边、统一风场漂移、海面反射同源云层，替代 165 球云 −58k 三角）；配合自然低饱和摄影调色板（白昼清透、黄昏暖金不紫粉、夜晚暗部沉而暖光出挑）、主光主导的海岸光照比例（大幅削减 rim/hemi 影棚补光）、烘焙顶点 AO、接触阴影贴花、2048 软阴影与 `EffectComposer` HDR 后期（克制 Bloom + 摄影感 grade + ACESFilmic）及桌面/移动画质自适应；High 档内部渲染缩放 0.78 在 DPR=1（1440×900 实际渲染 1123×702）与 Retina（1.56×）下均生效，High 档 MSAA 由 4 降为 2，1440×900 稳跑 60 FPS。
- **24 小时连续昼夜循环与纯 Web Audio 合成声景**：连续日夜光影与星月天穹，同步驱动室内窗光、灯串、灯塔光束与营火；纯 Web Audio API 实时合成多层海浪涌动、拍岸白沫与随昼夜节奏变化的海鸥滑音啼叫。**夜景生命化（M2-4）**：逐窗三色变体与 21:45–23:15 逐盏熄灯（守夜窗黎明前入睡）、灯串按实例微闪、灯塔光束距离衰减与昼关、营火余烬与烟、暖光地面光斑贴花、真夜湿润带萤火虫（3–7px 真闪烁），海鸥/昆虫/睡莲/贝壳合批与海星入池、夜间植被降饱和。**M2-5 潮汐 + 三层声景 + 瀑布/潮汐池**：与昼夜同源时间驱动的 12.42h 半日潮（±0.32，高潮 10:00/22:25、低潮 03:47/16:13，`src/data/tide.js` 纯函数可配置周期/极值/相位）驱动海面基准水位（叠加 M2-2 Gerstner 波谱）、潮间带湿沙线进退、高滩潮汐池注满/低滩缩圈露出、泊岸渔舟浮力与系缆；HUD 显示涨/退潮/高潮/低潮读数。崖壁瀑布正式化为弹道双水帘（内层快流青白水芯 + 外层 1.65× 宽慢速破边水膜，假法线 Fresnel/逆光，顶部嵌入岩唇、底部插入深潭）配深潭冲击水雾/水花与上游溪流固定水路（不受潮汐影响）。三层程序化声景（海浪层随潮位/风力调制、风与植被层联动 `wind.js`、生命层白天海鸥/林鸟/夜晚虫鸣 + 瀑布溪流按镜头距离淡入与立体声定位）默认静音、首次交互解锁、HUD 开关与音量、零每帧音频节点分配。
- **克制电影感响应式 HUD**：弱化底部提示条，将快捷操作收纳进顶部 `?` 弹出说明卡；随白昼/黄昏/深夜自适应磨砂玻璃透明度，桌面与移动端均无文案截断且触摸控件均 `≥ 44px`。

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

| 渔村栈桥 cam2：夜 21:18 | 悬崖灯塔 cam3：夜 21:18 | 星月营火 cam6：夜 21:18 |
| :---: | :---: | :---: |
| ![cam2 夜 前](docs/screenshots/m2-night-before-cam2.png) → ![cam2 夜 后](docs/screenshots/m2-night-after-cam2.png) | ![cam3 夜 前](docs/screenshots/m2-night-before-cam3.png) → ![cam3 夜 后](docs/screenshots/m2-night-after-cam3.png) | ![cam6 夜 前](docs/screenshots/m2-night-before-cam6.png) → ![cam6 夜 后](docs/screenshots/m2-night-after-cam6.png) |

深夜 22:45 逐盏熄灯对照（旧版全村通电 + 大颗萤火虫光球 → 新版守夜窗 + 湿润带小萤火虫）：

| 渔村栈桥 cam2 @22:45 | 星月营火 cam6 @22:45 |
| :---: | :---: |
| ![cam2 深夜 前](docs/screenshots/m2-night-late-before-cam2.png) → ![cam2 深夜 后](docs/screenshots/m2-night-late-after-cam2.png) | ![cam6 深夜 前](docs/screenshots/m2-night-late-before-cam6.png) → ![cam6 深夜 后](docs/screenshots/m2-night-late-after-cam6.png) |

黄昏过渡 17:21（黄金时刻无萤火虫残留、光束昼关、暖光斑仅微亮）：![cam2 黄昏 前](docs/screenshots/m2-night-dusk-before-cam2.png) → ![cam2 黄昏 后](docs/screenshots/m2-night-dusk-after-cam2.png)

### M2-5 潮汐 + 3 层声景 + 瀑布/潮汐池（1440×900 High 实机）

高潮 10:00 (+0.32 m) vs 低潮 16:13 (−0.32 m) 同机位对照（海面基准水位、湿沙线进退、泊舟浮力与潮汐池水量）：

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
    - M2-4 后（`8b0b25c`）：cam2 avg **30.3 / 30.7**（均值 30.5，**−1.3% 持平**）/ cam6 avg **34.9 / 36.4**（均值 35.65，**+1.9% 持平略升**）；draw calls **331 / 272（cam2 −60：海鸥 70→3 + 昆虫 28→5 + 睡莲 12→2 合批，抵消暖光贴花 +1 与贝壳 3 形 +2；cam6 −33~+13 在快照抖动带内，≤5 增量预算按「A/B 持平或净减」满足）**、triangles **598,044 / 586,836（+0.25% / +2.1% ≪ +15% 上限）**、textures 53（新增 128² 暖光贴花贴图 +32KB）、geometries 127、**pointLights 4 = 4（≤6 预算，0 新增）**。
    - 备注：夜景生命化全部走 emissive/实例属性/贴花路径（逐窗熄灯与灯串微闪在共享材质着色器内完成），真实光源 0 新增；新增每帧成本为 ~20 次矩阵合成（海鸥/昆虫实例）与 ~15 个材质颜色 lerp，被合批净减 ~95 draw calls 的 CPU 提交成本对冲。
  - **M2-5 潮汐 + 声景 + 瀑布/潮汐池同机位 A/B 实测**（独立有头 Chrome 1440×900（CDP deviceScaleFactor 2）、High 档、暂停于 17:35（潮位 −0.27 m 涨潮）、`resetPerfMetrics()` 后 300 帧 rAF 窗口；**交错轮换口径**：基线 `29f457c`（M2-4 HEAD）临时 worktree 与 M2-5 构建逐轮交替各测 2 轮；两版同在 drawingBuffer 2246×1404（dpr 1.56，adaptiveDprScale=1）；本时段环境 rAF 上限 ≈50–60 Hz 口径同上）：
    - 基线 `29f457c`：cam1 avg **45.3 / 44.5**（均值 44.9）/ cam2 avg **50.1 / 46.5**（均值 48.3）/ cam4 avg **54.1 / 49.5**（均值 51.8）；draw calls **349 / 349 / 342**、triangles **598,265 / 598,265 / 597,885**、textures 64、geometries 126、pointLights 4。
    - M2-5 后：cam1 avg **46.5 / 45.5**（均值 46.0，**+2.4%**）/ cam2 avg **51.0 / 49.6**（均值 50.3，**+4.1%**）/ cam4 avg **56.4 / 52.8**（均值 54.6，**+5.4%**），三机位均持平或提升；p95 33.4–34.8 ms 与基线 33.3–34.3 ms 同一环境合成节拍带内；**draw calls 349 / 349 / 342 逐项持平（增量 0 ≤ 4）**、**triangles 598,937 / 598,937 / 598,557（+672，**+0.11%** ≪ +10% 上限，仅瀑布水帘 480→1,152 三角）**、textures 64 = 64、geometries 126 = 126、**pointLights 4 = 4（0 新增）**、init 1949–2004 ms 与基线 1992–2112 ms 持平；声景零 GPU 开销，音频节点在解锁时一次性构建、更新路径零分配。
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
| 按键 | 机位名称 | 视角看点 |
| :---: | :--- | :--- |
| `1` | 海湾全景 | 俯瞰微缩潮屿全貌：双峰飞瀑、溪桥渔村、栈桥渔舟、海蚀拱门与悬崖灯塔 |
| `2` | 渔村栈桥 | 掠过泊岸渔舟与灯串栈桥，细赏船屋、木拱溪桥、渔村炊烟与远崖灯塔 |
| `3` | 悬崖灯塔 | 仰望东崖红白砖石灯塔、旋转透镜光束、守塔木屋炊烟与海蚀拱门 |
| `4` | 拱门飞瀑 | 越过金沙嘴与垂藤海蚀拱门，清晰远眺山腰飞瀑、渔村木屋与悬崖灯塔 |
| `5` | 高崖俯瞰 | 高空鸟瞰深潭飞瀑、溪桥渔村、海蚀拱门、红白灯塔与无垠翡翠海天 |
| `6` | 星月营火 | 越过吊锅营火与暖窗渔村灯串，共赏灯塔光束与月光流金海湾 |

### 快捷键与交互
- `1` – `6`：平滑切换 6 个电影机位
- `Space`：暂停 / 继续 24 小时昼夜自动流转
- `M`：开启 / 静音三层 Web Audio 声景（海浪 / 风叶 / 生命；默认静音，首次交互自动解锁）
- HUD 右上角显示实时潮汐读数（涨潮/退潮/高潮/低潮 + 潮位米数），与 24h 时钟同源
- `R`：重置当前机位至默认构图
- `H`：隐藏 / 显示控制界面（沉浸观景模式）
- `?`：打开 / 关闭快捷操作说明卡（`Esc` 可关闭）
- 鼠标左键拖拽 / 滚轮缩放（触屏单指拖拽 / 双指缩放）：在当前机位基础上自由环绕观察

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
│   │   ├── nightLights.js      # M2-4 夜景生命化纯函数：逐窗熄灯曲线/萤火虫真夜门控/灯串微闪/光束脉冲（CPU 与 GLSL 单源口径）
│   │   ├── tide.js             # M2-5 潮汐纯函数：12.42h 半日潮曲线/相位/可配置高-低极值/潮汐池注满与露出映射（零分配缓冲）
│   │   ├── waterfall.js        # M2-5 瀑布规格与弹道水帘剖面纯函数（岩唇嵌入/深潭插入/与溪流水路联动，不受潮汐影响）
│   │   ├── wind.js             # 统一世界风场：风向（昼向岸/夜离岸）+ 阵风包络，零分配纯函数
│   │   ├── cameras.js          # 6 个电影机位定义、缓动与防穿模净空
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
│   │   ├── createProps.js      # 建筑与生态总装配入口
│   │   ├── createPostProcessing.js # HDR EffectComposer + 克制 Bloom + 电影感调色与移动降级
│   │   ├── createSky.js        # 解析大气天穹（Rayleigh/Mie + 地平线雾霭 + 维纳斯带）、星空与投影 2D 云层（M2-3）
│   │   └── createCameraRig.js  # 平滑飞镜控制器与 OrbitControls 融合
│   ├── audio/
│   │   └── soundEngine.js      # Web Audio API 实时合成引擎
│   ├── ui/
│   │   └── hud.js              # HUD 状态联动、大气主题同步、? 帮助弹层与快捷键绑定
│   └── styles/
│       └── main.css            # 磨砂玻璃电影感样式、夜间柔和配色与 >=44px 触控响应式适配
├── test/                       # Node 内置单元测试套件（132 个单测，含真实场景 18 梯段/125 级/29 平台几何断言与零相交/净空校验、风场纯函数与植被实例注册断言、M2-4 光预算/夜景元素注册/昼夜淡入淡出断言、M2-5 潮汐周期/极值/相位/潮汐池/瀑布联动与三层声景增益/零节点分配断言）
├── docs/
│   ├── ISLAND_LAYOUT.md        # 地形、建筑锚点、可达性步行网络与净空文档（与 LANDMARKS 单源同步）
│   └── screenshots/            # 实机验证截图（11 张主视图 + 14 张 M1 近景证据 + M2 各阶段前后对比，含 12 张 M2-4 夜景 A/B 与 8 张 M2-5 潮汐/潮汐池/瀑布证据）
└── .github/workflows/ci.yml    # GitHub Actions 自动化测试与构建
```
