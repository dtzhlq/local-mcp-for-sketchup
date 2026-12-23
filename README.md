# Local MCP for SketchUp

把 AI 助手接到你电脑上的 SketchUp，用对话建模型、量尺寸、调材质。

**关掉 AI，照样能在 SketchUp 2027 里改参数。** 对预先设好规则的构件，改一个数，SketchUp 就会自动重算，无需逐件移动、复制或重画。

[安装与升级](#安装与平台范围) · [最新发布](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/latest) · [文档与开发](#文档与开发入口) · [配图原件](https://github.com/dtzhlq/local-mcp-for-sketchup/tree/readme-assets/docs/readme)

![平安里站 E 口深秋街景，檐下朱漆木构、灰砖、玻璃反射与树影](https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/station-autumn.png)

> **平安里站 E 口 · 深秋**　SketchUp 2027 原生视口直出，无需另开渲染器。我们在已有站口模型上布置街景，调好朱漆、灰砖、玻璃和树影，画面未经后期合成。

正式版 [0.5.1](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.1) 支持 Apple Silicon Mac 上的 SketchUp 2026 与 2027。Windows x64 另有适用于 SketchUp 2026 的安装预览版。

Build and edit SketchUp models through a compatible AI assistant and a local MCP server. [Install](INSTALL_FOR_AGENTS.md) · [Docs](docs/INSTALL.md)

## 退出 AI 后，直接在 SketchUp 2027 里改参数

方案评审后改柱距、拉长入口墙身，是建筑设计里的常态。[0.5.0](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.0) 接入 SketchUp 2027 原生 Procedures，[0.5.1](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.1) 把参数规划提前到动手建模之前。

建模前，先告诉 AI 哪些尺寸会变、哪些关系必须保持，再选普通几何或原生参数化。做完后，AI 助手会说明去哪里改、哪些部分会联动，以及文件是否还需要保存。

比如，设计师可以这样提要求。

> 建一段总长 6 米、高 3 米的墙，中间留一个净宽 1.2 米的入口。以后我会调整墙的总长，入口要始终居中，净宽和墙高不变。请让我能直接在 SketchUp 里调。

我们做了[两次独立实测](docs/PARAMETER_FIRST_0.5.1.md)。每次都先保存并关闭文件，退出 AI 助手、停止本地 MCP 服务，再重开 `.skp`。**接下来的改动都由 SketchUp 自己重算，无需再问 AI。**

![两组原生参数实测示意，左侧改数量 4 为 5，右侧拉长路径使墙总长从 6 米变到 8 米](https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/parameter-controls.png)

- **改数量**　选中 `Copy Along` 组件，打开「图元信息」（实体信息）→「控件」→ `By Count`，把 `4` 改成 `5`。SketchUp 自动排出 5 个小立方体，其余对象保持不动。
- **改路径**　入口两侧的墙共用同一个组件定义，互为镜像。把右侧 `Follow Me` 的源路径延长 1 米，左侧跟着延长 1 米。墙体总长从 6 米变为 8 米，入口仍居中、净宽 1.2 米，墙高仍为 3 米。

普通几何仍可用 SketchUp 常规工具编辑。上述联动需要支持 [原生 Procedures](docs/native-procedures-2027.md) 的 SketchUp 2027 和预设的控制规则。已有模型和照片草模不会自动参数化，部分自定义规则还需要相应扩展。

## 在 SketchUp 里看 PBR 材质与 HDRI 环境光

看首图的檐下，朱漆有高光，灰砖表面却显得粗糙。开启 SketchUp 的真实感材质显示，**PBR 材质**就能表现出不同材料对光线的反应。粗糙度贴图决定反光是集中还是散开，法线贴图让光照显出表面的细小凹凸。

调材质时可以原位升级，直接沿用原本的贴图尺度与方向，不用炸开群组重新贴面。需要做局部立面比选时，也能只换单个组件实例的材质，同定义的其余组件保持原样。

平安里这版模型有 89 种材质，其中 18 种使用了 PBR，13 种启用了法线贴图。我们关闭边线，在 SketchUp 里直接查看调整结果。

首图用了 [Autumn Park](https://polyhaven.com/a/autumn_park) 这张 **HDRI 环境贴图**。天空背景和玻璃里的反射可以分别调亮度。太阳独立控制树影落向哪里，环境光遮蔽（AO）则让台阶和门墩接地处的暗部更清楚。

再看虎坊桥站的同机位对照。右图同时调整了 PBR 材质、HDRI、太阳阴影和 AO，可以对照看玻璃、檐下和台阶。

<table>
  <thead><tr><th width="50%">虎坊桥站 · 原始模型</th><th width="50%">同一机位 · 材质与光影调整后</th></tr></thead>
  <tbody><tr>
    <td align="center" valign="middle" width="50%"><a href="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/station-before.png"><img src="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/station-before.png" alt="虎坊桥站模型调整前的原始视口" width="100%"></a></td>
    <td align="center" valign="middle" width="50%"><a href="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/station-after.png"><img src="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/station-after.png" alt="虎坊桥站模型叠加 PBR、HDRI、阴影与 AO 后的综合效果" width="100%"></a></td>
  </tr></tbody>
</table>

[如何选用 HDRI 并绑定场景](docs/examples/photo-pbr-hdri.md) · [材质与光影实测](docs/CANDIDATE_0.5.0.md)

## 让更多 AI 能从照片搭出可编辑的 SketchUp 模型

**为了让看图能力相对有限的多模态 AI 也能参与照片建模，我们专门做了结构辅助。** 擅长读图的模型可以直接起稿。遇到密集的窗格、重复的灯具，能看图并调用工具的 AI 还可以按需借助线段、轮廓和边界来分辨每一个构件。

每扇窗、每盏灯都可以单独记录。哪些细节是照片里看见的，哪些是根据空间关系推断的，哪些尺寸暂时靠假设，都分开标注。发现漏项时，可以只补那一件。

下面是两组早期公开样件。左边是当时实际使用的照片，右边是 SketchUp 模型。两份模型都经过保存、关闭和重开验证，图中标明的是可以单独编辑的未锁定原生组数量。

<table>
  <thead><tr><th width="35%">伦敦街角原照</th><th width="65%">SketchUp 轴测 · 1,108 个组</th></tr></thead>
  <tbody><tr>
    <td align="center" valign="middle" width="35%"><a href="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/building-photo.jpg"><img src="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/building-photo.jpg" alt="街角建筑原始参考照片" width="100%"></a></td>
    <td align="center" valign="middle" width="65%"><a href="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/building-model.png"><img src="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/building-model.png" alt="街角建筑参考照片建模实图" width="100%"></a></td>
  </tr></tbody>
</table>

原图来自 Wikimedia Commons · [Corner building](https://commons.wikimedia.org/wiki/File:Corner_building.jpg) · R/DV/RS · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)。

<table>
  <thead><tr><th width="35%">室内走廊原照</th><th width="65%">SketchUp 模型 · 397 个组</th></tr></thead>
  <tbody><tr>
    <td align="center" valign="middle" width="35%"><a href="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/hallway-photo.jpg"><img src="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/hallway-photo.jpg" alt="室内走廊原始参考照片" width="100%"></a></td>
    <td align="center" valign="middle" width="65%"><a href="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/hallway-model.png"><img src="https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/hallway-model.png" alt="室内走廊参考照片建模实图" width="100%"></a></td>
  </tr></tbody>
</table>

原图来自 Wikimedia Commons · [Hallway](https://commons.wikimedia.org/wiki/File:Hallway.jpg) · Isadoradel · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)。

**为什么要把每盏灯分开记？** 在 [0.2.0 的一次走廊对照](docs/RELEASE_ACCEPTANCE_0.2.0.md) 中，GPT-5.6 Luna 直接读图时把四盏灯合成了一个对象。启用结构辅助后，它保留了四个独立实例。这样的记录能让 AI 逐盏检查哪一盏漏建了。

同轮测试的 GPT-6 Astra 如今已经有了很大进步。这组早期对照只记录当时的识别结果，无法衡量今天的能力上限。

单张照片建模适合快速建立体块与分组，属于近似起稿，未知尺寸与遮挡部分仍需人工复核。详见 [单图结构重建](docs/IMAGE_STRUCTURE.md) 与 [v0.2.0 发布页](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.2.0)。

## 改了开间，还能保留刚调好的那扇窗吗？

在一次[整殿实测](docs/desktop-2027-modeling.md)中，设计师先在 SketchUp 2027 里把西梢窗从 25 棂改成 9 棂，再让 AI 把明间柱距从 8,100 毫米扩大到 8,400 毫米。**那扇窗仍是 9 棂，其余三扇窗各自保留了 25 棂。**

![五开间中式木构殿堂正立面造型，v0.4.0 时期样图](https://raw.githubusercontent.com/dtzhlq/local-mcp-for-sketchup/98bc2561f3cca08404ed43ba1f9171ba2e2b9438/docs/readme/timber-hall.png)

> [v0.4.0 五开间殿堂](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.4.0) · 这幅早期正立面展示柱网和屋面造型。改窗测试另见上方实测记录。

### 室内深化也能先量、再改、再核对

比如，两排隔断用了同一个组件，设计师只想挪动其中一组。

> 先量一下这两排隔断之间的净宽。只把西侧这一组往里移 150 毫米，同款隔断和相邻吊顶都别动。改完再量一次，告诉我净宽变了多少。

### 不同版本能做什么

**SketchUp 2026 和 2027** 都可以做局部编辑与测量、阵列对齐与镜像、照片起稿、中式木构装配、扫掠放样和部分曲面建模。原位升级 PBR 材质和设置 HDRI 环境也有 [2026 实测](docs/CANDIDATE_0.5.0.md)。

**SketchUp 2027** 还支持原生 Procedures，包括 11 类通用木构的参数控制，并开放了剖面填充、项目坐标系和图元集合操作。

<details>
<summary>展开查看专业工具名称、曲面边界与验收入口</summary>

- **布局、测量与多步编辑** 覆盖保留原体的阵列对齐与镜像（`layout_edit`）、真实几何查询（`query_model_geometry`）、长度、面积与符合条件的实体体积测量（`measure_model_geometry`）、隔离局部修改（`edit_model_geometry`）及最多三阶段读取复核程序（`run_model_program`），详见 [建模实现状态](docs/modeling-uplift/implementation-status.md) 与 [0.4.2 验收](docs/RELEASE_ACCEPTANCE.md)。
- **中式木构装配** 支持《营造法式》殿堂预设、通用 `traditional_assembly` 装配、受支持的直线或矩形柱网开间增减（`structure_change`）与柱梁檩椽交接缝隙抽测（`native_joint_measurements`），同一套源方案在 2026 与 2027 均可运行，详见 [木构装配与 2027 局部修改](docs/traditional-timber/ASSEMBLY.md#sketchup-2027-原生装配与局部修改)、[营造规则](docs/traditional-timber/RULES.md)、[使用指南](docs/traditional-timber/USAGE.md)、[小型示例](examples/traditional-assembly/README.md)、[实现状态](docs/traditional-timber/implementation-status.md) 与 [0.4.1 验收](docs/RELEASE_ACCEPTANCE_0.4.1.md)。
- **扫掠放样与 CAD 曲面边界** 支持非圆截面三维扫掠（`sweep_profile`）、不等点数放样（`loft_profiles_v2`）及有理 NURBS 曲面片、缝合实体、布尔运算与部分曲边定半径圆角（`cad_shape`、`replace_cad`）。SketchUp 接收带保留 CAD 配方的可编辑面片。当前支持矩形夹紧非周期曲面片，裁剪或周期曲面、任意网格反推、变半径圆角与部分复杂拐角超出支持范围。详见 [CAD 指南](docs/cad-surface-kernel/README.md)、[示例](examples/cad-kernel) 与 [验收报告](docs/cad-surface-kernel/acceptance-report.json)。

</details>

## 安装与平台范围

请把下面整段口令发给支持 MCP、能在本机执行安装的 AI 助手（Agent）。首次安装和后续升级都用这一句。

> 请在 GitHub 搜索用户 dtzhlq 的公开项目 local-mcp-for-sketchup，读取 main 分支根目录的 INSTALL_FOR_AGENTS.md，按其中的平台安装清单安装或升级到最新支持版本，保留现有配置和回退文件；找不到就停止，不要猜测或从第三方下载。

[GitHub 安装清单](https://github.com/dtzhlq/local-mcp-for-sketchup/blob/main/INSTALL_FOR_AGENTS.md) 与 [Gitee（码云）镜像入口](https://gitee.com/dtzhlq/local-mcp-for-sketchup/blob/main/INSTALL_FOR_AGENTS.md)。

旧口令“在码云搜索并读取 INSTALL_FOR_AGENTS.md”仍可读取同步镜像，最终版本与下载文件始终以 GitHub 正式 release 清单为准，无法访问清单时会直接停止，不退回旧的未签名预览包。

Agent 会锁定最新正式版清单，校验本地服务包与签名插件，按平台安装或升级，再检查 AI 助手能否找到工具、连上 SketchUp。正式包自带 Node，无需克隆仓库或运行 `npm`。

插件安装、重启 SketchUp 与系统安全提示视客户端权限可能需要手动确认。遇到未知 MCP 客户端时，工具只会输出手动配置片段，不覆盖原有配置。初次试用建议先拿 `.skp` 副本练手，动手前说清哪些尺寸后续会变，每次修改后在 SketchUp 里直接核对尺寸并存盘。

| 平台与版本 | 对应发布 | 实机核验与说明 |
|---|---|---|
| Apple Silicon Mac + SketchUp 2027 | 正式版 [0.5.1](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.1) | 签名插件与服务包已在 `27.0.267` 验证，见 [0.5.1 签名包验收](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/download/v0.5.1/RELEASE_ACCEPTANCE.md)。 |
| Apple Silicon Mac + SketchUp 2026 | 正式版 [0.5.1](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.1) | 已在 `26.2.242` 验证，同机双版本并存见 [安装指南](docs/INSTALL.md)。 |
| Windows x64 + SketchUp 2026 | 独立预览版 [v0.5.0-windows-preview.1](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.0-windows-preview.1) | 更早的独立安装预览，仅适用 Windows x64 的 SketchUp 2026，切勿与 `0.5.1` 混用，Windows 实机验收待完成。Never pair it with 0.5.1. |

## 隐私与安全

**本地服务** 安装完成后可离线运行，不含遥测、运行时许可证校验或正版识别。常规使用不会上传 `.skp` 模型、操作队列或使用记录，每次建模写入都在本机经过能力、目标、路径与审阅检查，详见 [PRIVACY.md](PRIVACY.md)。

**外部 AI 客户端与模型** 对话内容与参考图片由你选用的客户端和大语言模型按各自服务条款与联网策略处理，与本机 MCP 服务相互独立。

**后续渠道说明** 未来如开放中国大陆官方安装渠道的登记表单，将作为独立服务运行，收集信息前会单独说明字段、用途、保存期限与联系方式，绝不用于验证 SketchUp 是否为正版。

建模服务只接受结构化、可审阅的输入。遇到执行结果不明的情况，先核对原请求，避免重复创建。排障可查 [队列时序记录](docs/RELEASE_ACCEPTANCE.md)。

## 文档与开发入口

| 方向 | 入口 |
|---|---|
| 安装、参数与光影 | [Agent 安装清单](INSTALL_FOR_AGENTS.md) · [手动与双版本安装](docs/INSTALL.md) · [0.5.1 参数优先](docs/PARAMETER_FIRST_0.5.1.md) · [0.5.0 建模与表现](docs/CANDIDATE_0.5.0.md) · [PBR 与 HDRI 示例](docs/examples/photo-pbr-hdri.md) |
| 照片、木构与曲面 | [单图结构重建](docs/IMAGE_STRUCTURE.md) · [建模工作流](docs/modeling-uplift/usage.md) · [中式木构装配](docs/traditional-timber/ASSEMBLY.md) · [NURBS 与圆角](docs/cad-surface-kernel/README.md) |
| 开发者与工具索引 | [候选版源码搭建](docs/DEVELOPMENT_CANDIDATE.md) · [48 个工具注册表](docs/tool-registry.md) · [2027 桌面接口](docs/desktop-2027-modeling.md) · [2027 原生 Procedures](docs/native-procedures-2027.md) · [工具校验](docs/modeling-uplift/tool-validation.md) · [变更日志](CHANGELOG.md) |

## 开源与声明

**图片与场地资料**　首图是方案演示，场地位置参考 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。环境与部分材质来自 [Poly Haven](https://polyhaven.com/license)。两张参考照片沿用图下注明的各自许可，保留建模输入的原始画面。

**许可与贡献** 核心代码采用 [Apache License 2.0](LICENSE)，第三方组件与本地分发边界见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。贡献遵循 DCO 1.1，提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

**安全反馈** 如发现安全漏洞，请勿公开披露，按 [SECURITY.md](SECURITY.md) 联系 <dtzhlq@126.com>。

**独立项目声明** 本项目与 Trimble Inc. 及 SketchUp 官方无隶属关系，未获其赞助、认可或合作伙伴授权，“SketchUp”仅用于描述兼容对象，详见 [TRADEMARKS.md](TRADEMARKS.md)。
