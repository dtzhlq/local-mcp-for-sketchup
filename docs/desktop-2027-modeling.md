# SketchUp 2027 桌面建模

## 桌面更新与 Agent 支持范围

下表对应 2027.0 的桌面发布项目。Ruby 运行时按已连接宿主报告能力。两个版本的安装入口见[安装说明](INSTALL.md)。

| 桌面项目 | 当前 Agent 入口和证据 |
| --- | --- |
| Procedures | 三种内置程序和扩展注册协议已接通。日常 Agent 实测覆盖零净距、双截面、双向差集、保留层级、保留输入与保留输出。古建样件的独立验收见[程序与实测](native-procedures-2027.md)。 |
| 剖面填充 | 五类原生赋值目标均有实机读回，剖面图中可辨认木纹与石纹。 |
| CRS 与交换 | IFC 已测导入过滤、坐标及标签，IFC4 导出已解析投影与坐标。DWG、DXF、USD、TrimBIM 的逐格式证据见下文。 |
| 实体集合 | 集合复制、输入与输出边界从 Ruby 读取。实机校验了复制后的偏移量和独立对象标识。 |
| 多文档 | 队列写入绑定宿主会话、文档和模型修订。文档关闭时清理缓存并使本次操作失效。在 macOS 27.0.267 的两个实际文档间切换后，来自第一份文档的旧会话返回 HANDSHAKE_DOCUMENT_MISMATCH。重新连接后，新对象仅出现在第二份文档。 |
| 大纲排序、触控板、统一界面 | 按标签排序、导航手势和面板停靠由桌面界面管理。未提供对应 MCP 建模操作。 |
| 隐藏线性能、Mac 架构 | 隐藏线性能由宿主提供，未做性能基准。SketchUp 2027 的 macOS 目标是 Apple Silicon。 |
| LayOut | 视口图像调整和无纸绘图属于 LayOut。Ruby 也新增了 LayOut 表格自适应尺寸，当前服务连接 SketchUp 模型。 |

来源为 [SketchUp Desktop 2027.0 发布说明](https://help.sketchup.com/en/release-notes/sketchup-desktop-20270)与 [Ruby API 2027.0 变更清单](https://ruby.sketchup.com/file.ReleaseNotes.html)。

## 调用与实测

通过 `get_model_info({runtime:"queue",desktop_2027:{}})` 读取当前模型的图案库、默认剖面、投影坐标和宿主能力。写入使用 `build_model` 的现有会话合同和事务。以下操作也列在 `get_capabilities` 的 DSL 注册表中。所有参数直接传 JSON。

对于超过 256 个组件定义的模型，目录中的已注册营造法式构件以族 ID 和定义持久 ID 列出。要读取某根柱或某扇窗的实际参数、控制实体和输出信息，将目录中的定义 ID 字符串传入 `desktop_2027.procedure_definition_ids`（每次最多 16 个）。结果里的 `procedure_definitions` 按请求顺序返回。

| 操作 | 输入 |
| --- | --- |
| hatch_define | `name`、本地 .skh 的 `path`、可选 `properties` |
| hatch_update | 现有 `name` 和 `properties`，可设置 name、color（#rrggbb）、uv_scale（两个正比例）、rotation_degrees、pattern_file（.pat）和 texture_file（图片）。后两项传 null 清除。 |
| hatch_assign | `target` 的 kind 为 material（ref 指向材质名）、entity（ref 指向群组、组件或剖切面的 ID）或 default。pattern 指向图案名，null 清除赋值。默认样式保存一份图案数据。 |
| hatch_remove | `name` 指定移除的模型图案。 |
| crs_set | `location` 是现有坐标系的字段补丁。新建时提供 name 和有效 tgl_id，按项目提供 eastings、northings、height、x_axis、scale 和 map_unit 等字段。map_unit 形如 {"name":"METRE","conversion":1}，conversion 表示每地图单位多少米。坐标沿用项目地图单位，scale 沿用 SketchUp CRS API 的定义。写入 CRS 和模型地理定位是两项独立状态。 |
| crs_clear | 清除模型的 CRS。 |
| entities_copy | `source_refs` 指定同一父容器的实体，`destination` 为 {scope:"model"}，或 {scope:"output" / "control",ref:ID}；可附加 translate_mm 或 SketchUp 列主序矩阵 matrix。变换在目标集合本地坐标下解释。 |

对象引用接受根对象的唯一 MCP ID，或模型中的完整 `pid:123.456` 路径。查询 `desktop_2027.hatch_targets` 接受 hatch_assign 同款 target 数组，`collections` 接受 destination 同款选择器数组，返回本地毫米边界与元素数。修改子集合前须确保目标定义属于指定实例。程序生成的结果可以读，修改程序输入用 control。

`import_model` 和 `export_model` 支持 options 字典，CLI 对应 `--exchange-options-json`。IFC 2027 导入支持 preserve_origin、tags_handling、ifc_types_filter、entity_names_filter、guids_filter、filter_mode。导出结果中的 `forwarded_option_keys` 记录传给 SketchUp 的键。DWG/DXF 接受 Ruby 文档列出的材质、共面合并、面朝向、原点等导入选项，以及 CAD 版本、面、边、尺寸和文字等导出选项。桌面新增的 CAD 镶嵌、标注导入、SubD/Polyface 选择和 USD 特性与纹理级别尚无经公开 Ruby 接口验证的单次调用参数。桥接器在调用宿主导入或导出前拒绝相应选项。TrimBIM 使用普通 `export_model` 导出，构件追踪由宿主写入。

剖面验证数据见 `examples/desktop-2027/section-and-copy.mjs`。传入本机 SketchUp 的 “HatchPatterns/Default Hatching” 目录即可生成请求及读回选择器，木柱、台基和水平偏移后的副本可在同一个有纵剖面的模型中检查。Windows 和 macOS 使用相同的请求结构。

参考 [SketchUp 2027 Ruby API](https://ruby.sketchup.com/file.ReleaseNotes.html)、[CRS](https://ruby.sketchup.com/Sketchup/CRSLocation.html)、[导入选项](https://ruby.sketchup.com/file.importer_options.html)、[导出选项](https://ruby.sketchup.com/file.exporter_options.html)。

IFC 导出按当前宿主选择公开参数。2026 和 2027 可设置 IFC 版本、标准空间层级、仅导出选区、隐藏几何以及 IFC 4 的镶嵌几何。2026 请求 2027 的 IFC 导入筛选时，服务在开始导入事务前返回所需能力和宿主版本。DWG/DXF 导入兼容旧拼写 `merge_coplaner_faces`。两种拼写同时出现时，取值须相同。

**macOS SketchUp 27.0.267 实测。** 在同一打开的专用模型中，木柱和石台基分别显示木纹和石纹剖面。五类赋值目标均由 Ruby 回读。木柱复制后横向偏移 1100 mm，原柱与副本各有独立标识。测试还核对了图案旋转、颜色、比例、解除分配及移除。

本仓库两个 IFC4 小样本为测试生成的虚构场地。对 survey.ifc 按类型和名称取交集，只导入 Survey Oak Column；按类型和 GUID 取并集则匹配 Survey Beam 和 Other Column。对 survey-layered-offset.ifc，保留原点的导入边界起点为 [80000,160000,3000] mm，关闭时为 [0,0,0]。三种标签策略均对照了实际图层。IFC4 导出经 IfcOpenShell 解析，投影为 EPSG:27700，平面坐标为 (505050,181818)，高程为 29。此时 SketchUp 的 `georeferenced?` 标志为 `false`。同一组导出的 DWG 经 LibreDWG 解析出 8 个 MESH、36 条 LINE 和 9 个 INSERT。其他产物已读回 DXF 几何、USDA 网格、USD/USDC 文件头及 USDZ 包内容。

**27.0.267 文件交换专项实测。** 以下结果来自三个独立的 macOS SketchUp 进程，每项完成后均已退出。

| 格式 | 调用与产物 | 当前可向 Agent 承诺的范围 |
| --- | --- | --- |
| TrimBIM | 同一模型导出 TRB 和 IFC4。将 TRB 导入独立样件，按实例 GlobalId 找到 IFC4 中的同一构件，再由其 `IfcRelDefinesByProperties` 关系读取 `SU_Interoperability.GUIDDefinition`。石台基 `pid:164.114` 对应一个原始定义，两根同名木柱 `pid:164.115` 和 `pid:164.116` 具有不同的实例标识，指向同一个原始定义。 | 有配套 IFC4 时，三次放置均可唯一追溯。仅导入 TRB 时，本次 Ruby 回读覆盖 12 个放置路径、2078 条实例或定义属性字典记录。两项原始定义 GUID 均未出现在这些记录中，TRB 单文件内的逐对象定义绑定尚未得到独立验证。 |
| DWG/DXF | 高低镶嵌对照中，含 ACIS 圆环的 DXF 两次导入均为 1152 面、1728 边；DWG 圆锥两次均为 41 面、80 边。DWG 标注图的两组导入均为 129 条边、1 个面、1 个构造点及 4 个组件实例。 | 公开导出选项确实改变 DWG 文件：开启边线多出 25 条 LINE，关闭面后 MESH 从 26 降至 0，切换为 AutoCAD 2000 后文件头从 AC1027 变为 AC1015。逐次请求未改变曲面镶嵌精度、标注导入或网格类型。 |
| USD | 同一带染色棋盘纹理的面导出六份 USDA，分别覆盖两种候选参数写法下的普通、往返与烘焙请求。OpenUSD 可解析全部文件；用解码后的像素摘要代替纹理文件名后，六份 USDA 内容一致，16 × 16 纹理的 RGBA 像素也一致。 | 可导出 USD 系列文件。当前公开 Ruby 参数表没有提供针对这些特性与纹理级别的切换方式。 |

TrimBIM 配对样件的原始定义 GUID 均取自 IFC4。三个对应关系及输入文件 SHA-256 记录在本地 `output/desktop-2027-live/followup-exchange-trb/public-guid-join.json`。[宿主追踪属性集说明](https://help.sketchup.com/en/release-notes/sketchup-desktop-20270) · [Ruby 实体属性字典](https://ruby.sketchup.com/Sketchup/Entity.html#attribute_dictionaries-instance_method)

| TRB 导入放置路径 | 导入时读到的实例 GlobalId | 配套 IFC4 的原始定义 GUID | IFC 属性关系编号 |
| --- | --- | --- | --- |
| `pid:164.114` 石台基 | `0Gfy3qd_nNHANWACmZkwnG` | `0gXrb9pQ6RHfG4fZcHxgCf` | `#73` |
| `pid:164.115` 木柱 | `0gsvYcykPQHBeoeHER52Ac` | `39KWUqxLOZIO3uoUgSjDPV` | `#74` |
| `pid:164.116` 木柱 | `2zOpKIZNWjH8YsajFtqJx8` | `39KWUqxLOZIO3uoUgSjDPV` | `#75` |

本地采证目录为 `output/desktop-2027-live/followup-exchange-{trb,cad,usd}/`，每项的 `analysis.json` 记录实际结果。DWG 圆锥、标注图及五组输出的对照见 `output/desktop-2027-live/candidate-dwg-small-2191fa909502-macos-2027-qa/analysis.json`。可用 [TRB 与 IFC 校对脚本](../scripts/qa-trimbim-tracking.py) 和 [CAD / USD 产物对照脚本](../scripts/qa-compare-exchange-2027.py) 重算。Trimble 另提供查询已上传模型对象属性的 [Connect Model API](https://developer.trimble.com/docs/connect/tools/api/model)，需要项目文件访问权限。

## 2026 与 2027 当前模型验收

| 验收入口 | macOS Apple Silicon 实测结果 |
| --- | --- |
| 2026 原有建模与调参 | 26.2.242 创建两份共享定义的直廊，其中一份旋转 90°。原调参入口把柱高改到 3100 mm，六处接头的物理测量通过。 |
| 2026 交付文件的选区升级 | 在 27.0.267 中预览并转换第一座直廊。两份实例均保留其变换、材质、可见性和图层。第二份仍使用 2026 的定义。转换后复核，原文件的 SHA-256 与签名交付一致。 |
| 2027 人工改单窗，再由 Agent 改开间 | 用户将右窗设为唯一后，左窗实测九棂、右窗六棂。Agent 把柱间距改到 4200 mm，屋面总宽变为 4800 mm，两窗保持各自棂数。 |
| 2027 五间十架椽殿堂 | macOS 27.0.267 经典图形引擎。同一整殿实例包含 7 个装配和 19 个已注册的族。西梢窗在原生面板从 25 棂改为 9 棂，再经 Agent 修改梁截面、斗栱材份和明间面阔。柱脚实测间距由 8100 增至 8400 mm，修改后的梁宽 520 mm、高 810 mm，相邻梁与铺作保持原尺寸。窗棂实测从西向东为 9、25、版门、25、25。改明间后的完整模型修订覆盖 888,283 个唯一实体。五间成对收成三间后，实测西次间 9 棂、正中版门、东次间 25 棂，窗中心分别在中轴以西和以东 6900 mm，两处柱顶与栌斗的间隙均为 0 mm。 |
| 2027 第三方 Ruby 扩展 | 普通发现入口可读方形族的厘米单位。另在「图元信息 → 控件」将边长从 20 改为 35，退出编辑后实测同一实例由 200 × 200 mm 变为 350 × 350 mm。另一个只向 SketchUp 注册的组件能读回原始值 3 和控制边；单位未知，参数修改被拒绝，模型修订值相同。 |
| 2027 多文档 | 切换文档后，旧连接被拒绝，重连后仅修改目标文档。另在两个打开的文档中关闭当前绑定的一份，宿主清除了其缓存，队列返回 HANDSHAKE_DOCUMENT_MISMATCH，留下的文档未出现请求中的盒子。 |
| 2027 复制到程序输入 | 将一个额外的源实例沿 X 偏移 −1000 mm 复制到 Copy Along 的控制集合。控制实体由 3 个增至 4 个，生成实例由 4 个增至 6 个。读回的控制集合宽 1300 mm，输出集合宽 1320 mm。 |

12 月 1 日在独立的明间 27 尺五间殿堂上实测四项屋面改参。主屋面北坡椽段由 719 减至 476，副阶北坡由 573 减至 418。两道檐口的瓦距均从 285 增至 375 毫米，两个角端分别升高 90.75 和 82.50 毫米。前一座明间 28 尺的样件用于改单窗、改面阔和成对增删开间。[实测与退出回执](../output/desktop-2027-live/final-five-bay-full-roof/physical-acceptance.json)

2026 年 12 月 1 日，macOS SketchUp 27.0.267 使用候选包 `macos-final-20261130-162108-a712bc90` 完成了 0.4.0 签名交付旧殿堂的选区升级。打开 26.2.242 原件后，Agent 预览并审核根实例 `pid:886281`。11:24 发出唯一一次转换，11:26 宿主提交，11:27 任务返回 `completed`。原根实例及其位置、可见性、图层和材质一致。七个装配均已读回原生族，五组材质的正反面出现次数及面积通过逐组核对，正面和反面各计 852,348 次。签名回执已完成校验，专用进程正常退出，原始 SKP 哈希一致。[整殿实机验收](../output/desktop-2027-live/old-model-historical-hall-v3/acceptance-summary.json) · [七个装配和原生参数](../output/desktop-2027-live/old-model-historical-hall-v3/verified.json) · [退出回执](../output/desktop-2027-live/old-model-historical-hall-v3/closed.json)

此前同模型的一次开发构建测试只取得迟到原生回执，未完成当时的几何核验。此次复测在原进程内选择签名原文件，修正验收脚本的方法名后，以只读 Bridge 回执核对模型身份和运行时修订；验收期间采样的 SketchUp 占用峰值为 3,695.65 MiB。[同进程就绪回执](../output/desktop-2027-live/old-model-historical-hall-v3/ready.json)

2026-11-30 的 macOS 双宿主候选包使用同一份 Apple Silicon 服务和 RBZ。公开源码 SHA-256 为 `b11dfddb71c0ce5a957eb963113573bb92875d3daee54cc328b1731bf8a6963b`，与同日交给 Windows Agent 的源码快照一致。两份验收均通过随包 Node 的公共 MCP stdio 入口完成，每项验证完退出对应宿主，两个磁盘样件的哈希均保持原值。

- **26.2.242** 使用 MCP 协议 `2025-11-25` 发现 48 个工具。旧请求在空白样件创建并读回 100 × 200 × 300 mm 的六面盒，改名后持久 ID 仍为 19。另两次批量请求分别将剖面填充操作和原生 Procedure 重算放在建盒操作之后。服务均在写入前返回 `OPERATION_NOT_ALLOWED`、所需能力和宿主版本，模型修订值和群组快照相同，原生观察器记录的新增实体均为零。
- **27.0.267** 使用 MCP 协议 `2026-07-28` 发现 48 个工具。从空白样件创建控制几何，再通过普通 Agent 任务创建、读取和编辑三种内置 Procedure。在持久 ID 63 的 Copy Along 上实测五个实例的变换矩阵，沿斜面和保持竖直的两种方向均通过，转角设置读回两个端点。Follow Me 生成一个 350 × 10 × 10 mm 的六面体；两个相交盒子的 Solid Tools 并集生成一个 140 × 100 × 100 mm 的六面体，两者均有 12 条边。
- 两次建模回执与相应退出回执的 PID 一致，2026 为 89408，2027 为 89797。这次运行的汇总位于 `output/desktop-2027-live/local-resume-20261130/macos-dual-live.json`。早先一次 2026 冷启动超过三分钟，未执行建模，随后已关闭该进程并重新完成上述验收。

macOS 上还使用已发布的 0.4.2 服务包和 2027 开发包，在临时 Codex、Cursor 配置中分别安装两个版本。重复配置后，原有 `local-mcp-for-sketchup` 与独立的 `local-mcp-for-sketchup-2027` 入口均保留。另做了 12 轮双进程同时配置，两项入口均写入成功。

macOS SketchUp 2025 已启动至 Trimble 登录界面，未进入建模窗口。该次没有取得扩展加载、MCP 连接或基础编辑的实测结果。

Windows x64 的 SketchUp 26.2.243 已用 RC2 预览包在独立测试目录运行。实机回执记录随包 Node v24.18.0、MCP 协议 `2025-11-25` 和 48 个工具。旧请求创建了 100 × 200 × 300 mm 的六面盒，改名后持久 ID 仍为 19。带剖面填充、原生 Procedure 的两次批量请求均返回 `OPERATION_NOT_ALLOWED`，两次的模型修订值保持一致，根级新增实体数均为零。启动器记录 `HOST_EXIT_PENDING`，没有生成 `closed.json`。随后在 Windows 任务管理器按测试 PID 7660 筛选，结果为空，确认该进程已退出。

### Windows 2026 日常 Agent 验收

2026-11-30 的开发候选包在 Windows x64、SketchUp 26.2.243 上完成以下三项建模验收。回传的 Windows 服务和 RBZ 的 SHA-256 均与交付包逐字节计算的摘要一致。该套候选包与上文 macOS 双宿主样件使用同一源码快照。

| 验收项 | Windows 回执 |
| --- | --- |
| 2026 旧请求与能力检查 | 随包服务发现 48 个工具，创建并读回 100 × 200 × 300 mm 六面盒，改名后实例持久 ID 仍为 19。剖面填充和原生 Procedure 两个批次均在写入前返回 `OPERATION_NOT_ALLOWED`，新增实体为 0，模型修订相同。`closed.json` 确认测试进程退出，空白样件文件摘要相同。 |
| 日常客户端安装和建模 | Alma Desktop 0.4.32 使用 GLM-5.4，经 stdio 连接候选服务。客户端记录了能力发现、当前文档读取和握手，然后通过受审创建入口生成 `GLM54-Win-Check`，读回为 120 × 180 × 240 mm、6 面、12 边、8 顶点。客户端回执记录此专用进程已退出。 |
| 旧古建入口 | 单跨直廊调参前后为同一文档、同一根实例 `pid:15068`，模型修订已改变。几何核验回执记录四根柱均从 2800 mm 改为 3100 mm，两侧纵向柱距均为 3000 mm，两端横向柱距均为 2000 mm。该回执只含几何结果，原始顶点和该样件的进程退出记录未随包返回。 |

本地原始回传归档为 `output/desktop-2027-live/local-resume-20261130/Windows-Result-20261130-205603-afc19f61-795df553.zip`（SHA-256 `88abc29a45fa7c05149218d359a624dca09241e01f11aa3be5da52b9186ed73a`）。已发布的 Windows 2026 版本继续使用预览渠道。可按 [Procedure 操作与测量记录](native-procedures-2027.md)、[通用中式装配](traditional-timber/ASSEMBLY.md) 和 [五间十架椽殿堂](traditional-timber/NATIVE-YF-DIAN.md) 复查对应入口与样件。

12 月 1 日的候选服务包含古建编辑超时后的回执恢复。macOS 26.2.242 和 27.0.267 分别通过同一份候选的公开 stdio 入口验收，均发现 48 个工具。2026 保留旧请求，2027 回读阵列修改后的 5 个成员、30 个面和 60 条边。[候选包与跨平台验收](../output/desktop-2027-live/candidate-late-timber-update-20261201/核验清单.md)

同一候选的 Windows 核心复核已于北京时间 12 月 1 日 12:51 完成。Windows 测试机上的 SketchUp 26.2.243 使用随包 Node v24.18.0，通过 stdio 以 MCP 协议 `2025-11-25` 发现 48 个工具。旧请求创建了 100 × 200 × 300 毫米的六面盒，改名前后持久 ID 均为 19。剖面填充和原生 Procedure 两条混合请求均在写入前返回 `OPERATION_NOT_ALLOWED`，新增实体均为 0，模型修订相同。建模回执和退出回执对应同一进程 17736。退出后样件哈希与输入相同。回传所列服务、RBZ 和样件摘要均已与交付包内文件逐项比对。[Windows 核心验收](../output/desktop-2027-live/candidate-late-timber-update-20261201/windows-2026-host-acceptance.json) · [原始回传 ZIP](../output/desktop-2027-live/windows-core-glm-20261201/Windows-Core-Result-20261201-f69354f9-20261201-125023-be6f493d-1bb64ee7.zip)

## 后续材质与环境工作

原地材质升级、定向贴图包和按照片意向选取实拍 HDRI 的实现与宿主边界见 [0.5.0 候选记录](CANDIDATE_0.5.0.md)。
