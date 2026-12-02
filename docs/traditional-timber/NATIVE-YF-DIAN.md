# 五间十架椽殿堂的原生 Procedure

在注册了殿堂族的 SketchUp 2027 中，日常创建入口使用 `create_model`，任务种类为 `traditional_timber`。原规则仍决定七个装配的构件、几何、放置变换和材质。新建时，桥接器把已生成的构件实体转为原生控制几何。每个定义保留创建时的规则包指纹和几何生成版本，供以后改参时核对。用户在原生面板改参时，Ruby 回调调用已配置的本地 Node 规则编译器，并在当前模型中生成几何。服务包内附编译器，关闭 Agent 后仍可改参。共享铺作和瓦件沿用同一个定义。预检的 `native_procedure.semantic_definitions` 给出本次图中可挂接的语义定义数。

```json
{
  "version": 1,
  "kind": "traditional_timber",
  "id": "dian",
  "units": "mm",
  "parameters": { "chi_mm": 300, "tile_detail": "light" },
  "placement": { "origin_mm": [0, 0, 0] }
}
```

| 层级 | 在模型中的内容 | 族 ID |
| --- | --- | --- |
| 整殿 | 五间、十架椽、单槽殿堂 | `alma.timber.yf_dian.hall` |
| 七个装配 | 大木构架、门窗围护、主屋面、副阶、瓦脊、成对鸱尾、檐端装饰 | `alma.timber.yf_dian.assembly.` 加 `frame`、`enclosure`、`roof`、`subsidiary`、`ridges`、`chiwei`、`terminals` |
| 构件 | 柱、梁枋、铺作、椽、瓦、脊、门窗、装饰和其他规则构件 | `alma.timber.yf_dian.member.` 加 `column`、`beam`、`bracket`、`rafter`、`tile`、`ridge`、`tiled_ridge`、`joinery`、`lattice_window`、`ornament`、`member` |

整殿的原生参数面板和 MCP 共用尺制、构件尺寸和屋面排布参数。`chi_mm` 规定一尺的毫米数，`column_height_chi` 等尺寸以该尺计量。`tile_detail` 选择瓦面表示。具体字段、范围、默认值和跨参数约束见规则清单。装配与构件使用同一套源规则重新求值；仅影响其他部位的参数可能对当前构件没有几何影响。[营造法式规则说明](RULES.md)

主屋面和副阶的椽距上限分别由 `rafter_spacing_chi` 和 `subsidiary_rafter_spacing_chi` 控制，默认沿用 0.925 尺和 0.875 尺。每段屋坡仍按整根椽均分。`tile_pitch_chi` 为同类瓦陇的中心距，默认 0.95 尺。`wing_lift_fen` 是翼角飞椽端相对原檐坡的额外抬高，默认取本屋面的 9.5 材份。改变起翘时，角梁、瓦脊和端饰沿同一屋面重定位。

具体构件还提供局部尺寸或数量。尺寸以毫米计，窗棂数以根计。宿主以原规则计算的实际值初始化这些字段。

| 对象 | 原生字段 | 重新生成的几何 |
| --- | --- | --- |
| 破子棂窗 | `bars` | 指定这扇窗的实际棂数。保持窗框开口和每根棂的截面，在两侧框间等距排布。 |
| 正脊、垂脊 | `ridge_width_mm`、`ridge_course_height_mm` | 规定脊身宽度及每层瓦连灰缝的高度。底座、收分、灰缝和盖瓦截面随之调整，保留原屋脊路径。 |
| 完整柱组件 | `column_diameter_mm` | 改变柱身直径，依原柱分段、柱头收分和栌斗肩部计算截面，柱础按同一柱径重新计算。 |
| 明栿、草栿、矩形截面梁椽 | `section_width_mm`、`section_height_mm` | 明栿保留梁颈宽和梁头高，重算卷杀与梁身。带椀口的草栿继续使用原来的檩座约束。 |
| 柱头、补间和转角铺作 | `cai_fen_mm` | 以一份的毫米数重算本朵铺作的栱、斗和各层定位。 |

例如一尺 300 毫米时，示例主柱的初始直径为 717.75 毫米，明栿截面为 412.5 × 693 毫米，主铺作一份为 16.5 毫米。把某根柱的 `column_diameter_mm` 改为 850，能在它的底部截面直接量得 850 毫米。

在 SketchUp 中进入殿堂装配层级，选中一根柱、一道梁、一攒铺作或一扇窗，右键选择「仅编辑此构件的尺寸」。对话框显示这次放置实际使用的柱径、梁截面、材份或棂数。确认后退出组件编辑，按构件的放置路径向所选装配写入局部参数。共享的外层组件和殿堂实例按这一次放置独立，随后调整明间面阔仍可保留该件的尺寸。取消或提交相同值会保留当前编辑层级。

若有意一起修改使用同一个定义的实例，可选「编辑共享定义（图元信息）」，在原生控件中输入新值。SketchUp 把 Procedure 参数存放在组件定义上。已设为唯一或在整屋中另有局部覆盖的构件可保留自己的尺寸。通过 MCP 继续编辑有创建记录的整殿时，可用 `modify_design_parameters` 的 `inputs.parameter_edit`。选中根实例，按构件的完整放置路径传 `changes.member_patches`。例如，以下请求只改一根明栿的宽度，保留原梁高、用户在面板改过的窗和其余实例。将示例中的任务 ID 和实例路径换为当前模型读回的值，再执行返回的审阅任务。后续将 `changes` 设为 `{"middle_bay_chi":28}` 即可单独调整明间。

```json
{
  "creation_task_id": "<创建任务 ID>",
  "scope": "single",
  "targets": [{"entity_path": "pid:123"}],
  "changes": {
    "member_patches": [{
      "path": ["dian-frame", "dian-mingfu-1-long-placed"],
      "parameters": {"section_width_mm": 520}
    }]
  }
}
```

`reviewed_existing_model_edit` 中的 `native_procedure_update` 也支持直接设置原生字段。选中根或装配后，`member_overrides` 会替换所选对象保存的整份显式覆盖清单。路径从当前装配起，逐级使用 PartGraph 放置名称。下例将显式覆盖清单设为一根檐柱的柱高，传 `"[]"` 会清空该清单。

```json
{
  "procedure_type": "alma.timber.yf_dian.hall",
  "parameters": {
    "member_overrides": "[{\"path\":[\"dian-frame\",\"dian-main-column-0--1\"],\"parameters\":{\"column_height_chi\":28}}]"
  }
}
```

父装配重算时，SketchUp 先生成当前定义的输出几何。父件回调返回后，桥接器再给新子定义挂接原生 Procedure。Gateway 在原事务内完成挂接，直接在「实体信息」中改参时，插件在下一次 UI 事件中完成挂接。已编辑的子件值按放置路径带入下一次父件求值。

覆写一片瓦时使用该片瓦的放置名称。原规则的 `surface` 表示连续瓦面，`detailed` 则具有单片闭合瓦的几何。局部调整可使该件脱离原有相邻支承，程序对照验证的是选中构件是否取自指定规则和参数。

离线回归 `node test/native-yf-dian.mjs` 对照原规则的网格与放置变换，检查七个装配、柱、明栿、铺作、椽、瓦、脊、门窗与鸱尾，并核对未选中的兄弟构件。生成独立檐柱的普通 DSL 样件可运行 `node scripts/traditional-timber/native-yf-dian-fixture.mjs`。该样件含柱身和柱础两个子定义；一尺 300 毫米时，修改檐柱高从 26 尺到 28 尺，原规则下的柱身最高点从 7,920 毫米升至 8,520 毫米。

独立窗脊样件由同一生成器的 `--window-ridge` 选项输出。该样件保留西次间前窗及正脊的原始放置关系。测量选取跨过该开间的正脊段，对比相邻瓦层同一端点的底面标高。脊身按原规则向上均匀收分，可用连续两层实体宽度反推名义脊宽，并单独核对底座及顶层的实宽。

## 对称增减开间

整殿的 `side_bay_pairs` 取 1、2、3，分别生成三间、五间和七间。每次从两端成对增减，中央版门始终保留在原明间的轴线上。五间沿用原规则。三间、七间为项目变体，其檐柱自明间两侧到角柱对称升起，角柱比中心柱高 0.4 尺。单元和柱位的原始名称继续标识保留的窗、明栿和柱头铺作。

`reviewed_existing_model_edit` 对整殿执行 `native_procedure_update`，例如 `parameters: {"side_bay_pairs":1}`。也可以在根实例的实体信息中改「明间两侧开间对数」。普通窗与随跨生成的木件按选定对数重排。原创建任务也可使用 `modify_design_parameters`，在 `parameter_edit.structure_change` 中传 `{"operation":"insert_bay_pair"}` 或 `{"operation":"remove_bay_pair","member_actions":[…]}`，再执行返回的原生审阅计划。若删除或重新编号的部位存在局部修改，审阅返回 `yf_bay_change.conflicts`，含实际构件路径和改过的值。原生参数面板也会报告冲突。

需要处理局部修改时，将逐项决定编码成 JSON 字符串传给 `bay_change_actions`。每项必须给出预览返回的 `path` 和 `parameters`。明确选 `action:"remove"` 才可丢弃该项；`action:"relocate"` 同时指定 `to` 作为保留的同类构件路径。下例把西梢间被改成九棂的窗迁往西次间。已有不同局部修改的目的构件会报告冲突。原值若在预览后变化，重新取当前模型的修改清单。

```json
{"parameters":{"side_bay_pairs":1,"bay_change_actions":"[{\"path\":[\"dian-enclosure\",\"dian-front-opening-0\"],\"parameters\":{\"bars\":9},\"action\":\"relocate\",\"to\":[\"dian-enclosure\",\"dian-front-opening-1\"]}]"}}
```

新建殿堂时，沿直线等距重复且面标记一致的瓦列使用 Copy Along，截面恒定且垂直于路径的直脊层使用 Follow Me。单块裁边瓦、翼角和逐根有独立标识的椽子沿用原规则。旧实例升级保留原控制几何。

## 整殿改参离线快检

从仓库根目录运行 `node test/yf-hall-feedback.mjs`。命令先用一跨双窗的 Ruby 生成器检查两窗从 6／6 到 9／6、柱距从 3600 到 4200 毫米及两处柱梁接头，再用殿堂规则工作程序和 Ruby 的局部替换逻辑回放西梢窗、明栿、改明间、成对删插跨和屋面调整。回放只向局部替换器传入被量测的窗、梁和一攒铺作，另从同一阶段的规则几何量取明间两柱与栌斗间隙、正屋和副阶的瓦距及翼角顶标高。

五间收成三间时，西梢窗、原边架明栿和最外侧铺作三处编辑都需要处置。该样件指定把九棂窗迁入西次间，移除另外两项。恢复五间并再次调整屋面后，西次间仍为九棂，重建的西梢窗为二十五棂。输出 JSON 记录七个状态及本次耗时。SketchUp 面板操作、宿主事务和原生阵列与扫掠的实际输出另由下列实机步骤验收。

## SketchUp 2027 实机测量

檐柱、窗与脊、整殿三个样件各用一个独立的 SketchUp 2027 测试进程。每个进程打开其专用空白 `fixture.skp`，使用同目录下的 `state/` 队列，并由测试启动器写入 `startup.json` 和 `ready.json`。在各进程的 Ruby 启动脚本中，紧接桥接器启动语句加载仓库或服务包中的 `scripts/traditional-timber/qa-yf-measure.rb`。观察器读取活动文档的实体和顶点。单窗面板阶段还会选中西梢窗并调用产品的单件编辑入口。驱动检查进程 ID、活动文档路径和宿主版本，再连接各自的队列。

使用已获授权的专用样件，将 `SKETCHUP_QA_AUTHORIZATION_REF` 设置为对应的授权引用，然后从仓库根目录或服务包的 `app/` 执行。每个目录变量指向对应样件的工作目录。

```sh
node scripts/traditional-timber/qa-native-yf.mjs "$COLUMN_FIXTURE_DIR" column
node scripts/traditional-timber/qa-native-yf.mjs "$DETAILS_FIXTURE_DIR" details
node scripts/traditional-timber/qa-native-yf.mjs "$HALL_FIXTURE_DIR" hall
node scripts/traditional-timber/qa-native-yf.mjs "$HALL_FIXTURE_DIR" hall-window-open
# 在 SketchUp 弹出的西梢窗单件尺寸面板输入 9 并确认。
node scripts/traditional-timber/qa-native-yf.mjs "$HALL_FIXTURE_DIR" hall-window-read
node scripts/traditional-timber/qa-native-yf.mjs "$HALL_FIXTURE_DIR" hall-edits
node scripts/traditional-timber/qa-native-yf.mjs "$HALL_FIXTURE_DIR" hall-bays
node scripts/traditional-timber/qa-native-yf.mjs "$HALL_FIXTURE_DIR" hall-roof
```

单柱阶段通过普通 DSL 创建柱身和柱础，从柱身原生面的世界坐标量取底部直径与最高点，改参后重复测量，并比对同一根实例的持久 ID。整殿阶段使用日常的 `create_model`，输入为 `chi_mm=300` 和 `tile_detail=surface`。观察器读回七个直接子装配的族、原生 Procedure 状态及持久 ID，分别从首角柱、中间檐柱和末角柱的柱身顶面量到真实栌斗斗底水平面的中心，同时记录各斗底面积和安装原点。几何测量容差为 0.2 毫米。

macOS SketchUp 27.0.267 整殿实测使用一尺 300 毫米、连续瓦面的五间十架椽模型。七个直接子装配均具备独立的原生 Procedure。取前左角柱、居中檐柱与后右角柱，实测柱顶标高依次为 7920、7800、7920 毫米。分别与栌斗底面中心比对，三处距离均小于 0.001 毫米。这三个测点覆盖本次支承验收。宿主回读的展开几何为 551024 个面。该样件包含 2748 个原生定义，使用加设破子棂窗、叠瓦脊专门参数前的 17 个族。当前新建殿堂使用 19 个族。8 GiB Apple Silicon 机器上，此整殿验收的 SketchUp 物理内存峰值约 5.94 GiB。

在 2026 年 11 月 30 日晚的 19 族样件中，日常创建任务已完成。七个装配、19 个族均有实物，三处柱顶与栌斗底面间距均小于 0.001 毫米。在原生单件面板将西梢窗由 25 棂改成 9 棂，再从西往东数得 9、25、0、25、25 棂，中间为版门。Agent 按定义 ID 读回西窗参数和生成几何。下一步审核梁与斗栱修改时返回 `MODEL_REVISION_INCOMPLETE`，没有写入该次修改。此样件的明间面阔调整、成对插删跨和全屋屋面重排仍需同模型验收。当前模型的创建、窗面板和退出回执均保存在本地 `output/desktop-2027-live/candidate-full-hall-4c959856519c-macos-2027-qa/`。

在后续同版本经典图形引擎的完整样件中，Agent 先修改明栿与铺作，再把明间从 27 尺改到 28 尺。柱脚中心距从 8100 增至 8400 毫米。明栿实测宽 520、高 810 毫米，相邻梁和斗栱为原尺寸。每一步均实测西窗 9 棂、其余三窗各 25 棂，中央为版门。改面阔后的完整修订计入 888,283 个唯一实体，实体上限为 1,000,000。几何读数与宿主回执见 [本地整殿记录](../../output/desktop-2027-live/candidate-full-hall-61dd885bfb06-macos-2027-qa/progress-after-width.json)。

同一模型由五间收为三间，预览列出西梢窗、边架明栿与最外侧铺作三处局部修改。本次将九棂窗移入西次间，随删跨移除另外两处修改。实测三个开口从西向东为 9 棂、版门、25 棂，中心横坐标分别为 −6900、0、6900 毫米，两处支承间隙均为 0。Agent 已按原提交回执完成三间状态的核验。[三间实测](../../output/desktop-2027-live/candidate-full-hall-61dd885bfb06-macos-2027-qa/yf-qa/paired-three.json) · [原提交任务的完成回执](../../output/desktop-2027-live/candidate-full-hall-61dd885bfb06-macos-2027-qa/yf-qa/pair-reduce-applied.json)

随后在同一根实例上从三间加回五间，实测从西向东为 25 棂、9 棂、版门、25 棂、25 棂。五个开口中心的横坐标分别为 −12300、−6900、0、6900、12300 毫米，两处柱顶到栌斗底的间隙均为 0 毫米。SketchUp 已提交这次写入，原生调用内部耗时约 18 分 20 秒。该候选服务在收到回执前已将任务记为超时，此次没有重复执行加跨。[五间实测与原任务状态](../../output/desktop-2027-live/candidate-full-hall-61dd885bfb06-macos-2027-qa/pair-add-native-final-result.json)

恢复五间后，在北坡测量，主屋面有 729 段椽、125 个瓦当，副阶屋面有 577 段椽、141 个瓦当。两处檐口中部的瓦距均为 285 毫米。宿主另报 12 个瓦件阵列，每个生成 8 个实例。原观察器只数定义最外层的面，因此这份基线没有量到两条 Follow Me 的嵌套输出。此 28 尺样件测完加跨基线后已关闭。[屋面基线](../../output/desktop-2027-live/candidate-full-hall-61dd885bfb06-macos-2027-qa/verified-five-roof-baseline.json) · [进程退出记录](../../output/desktop-2027-live/candidate-full-hall-61dd885bfb06-macos-2027-qa/closed.json)

另在一个明间 27 尺的完整五间样件中，Agent 一次修改主椽距、副阶椽距、瓦陇中心距和翼角起翘。两个北坡的实测如下。主、副屋面的 Copy Along 数量均与实际实例数一致，两道 Follow Me 脊件改前、改后均各有六个面。[同一整殿改前、改后实测](../../output/desktop-2027-live/candidate-final-fullroof-5602fca02e78-macos-2027-qa/yf-qa/hall-roof-verified.json)

| 量取部位 | 主屋面北坡 | 副阶北坡 |
| --- | ---: | ---: |
| 椽段数 | 719 → 476 | 573 → 418 |
| 瓦当数 | 124 → 94 | 140 → 106 |
| 檐口中部瓦距 | 285 → 375 毫米 | 285 → 375 毫米 |
| 翼角端部升高 | 90.75 毫米 | 82.50 毫米 |

另取明间 28 尺规则的十件构件，沿用同一批实例及其定义改参。相邻圆椽的实际中心距在主屋面从 276.18 增到 417.49 毫米，在副阶从 262.48 增到 357.72 毫米。两个样件各自完成后均已关闭。[十件构件测量与进程退出记录](../../output/desktop-2027-live/final-five-bay-full-roof/physical-acceptance.json)

同一样件执行成对删跨时，原生调用内部计时约 229 秒，其中几何更新约 138 秒、快照约 13 秒、提交后的模型修订约 74 秒。该时长仅覆盖这次原生调用。服务的提交后核验已合并读取；在小样回归里，正常提交从 5 次宿主读取减为 1 次，中断恢复从 2 次减为 1 次。可运行 `node test/assembly-commit-recovery.mjs` 核对读取次数与修订、目标和相邻实例的检查。

整殿验收脚本按步骤保留模型写入回执和实测。在模型已经提交、Agent 报告生成中断的情况下，脚本按原任务 ID 和提交回执继续核验。在同一个专用进程中重新运行相同步骤时，可复用已完成的回执。若缺少提交记录，脚本会在该步停止，以便检查宿主。

受审的单实例古建装配编辑和转换可使用精简提交回执。宿主先完成全模型修订计算，再返回原生提交凭据、修订值、所有受影响实例路径及目标参数。后置读回继续独立检查目标、根实例位置和未选范围。使用原成对删跨回执做离线对照，队列响应从 28,619,714 字节减到 2,337 字节，生成的待核验结果逐项相同。普通建模和完整几何读取沿用原接口。该实验只测量响应字节数，宿主重算耗时待实测。[离线字节与修订对照](../../output/desktop-2027-live/hall-cost-offline/reviewed-timber-commit-projection.json)

macOS SketchUp 27.0.267 单柱实测中，原生实例的持久 ID 为 1229。调整柱高和柱径后，从柱身端面顶点测得高度由 7920 毫米变为 8520 毫米，底径由 717.75 毫米变为 850 毫米。测量记录位于本地 `output/desktop-2027-live/yf-column-fixed/yf-qa/verified.json`。

同版宿主另测了一陇板瓦和一段等截面正脊。Copy Along 输出 8 份瓦件，共 736 个面，Follow Me 输出 6 个面。重算前后，两者相对原生成器的最大顶点偏差均为 0 毫米，材质分区和面积一致。把瓦件阵列单独改为 9 份后，重算上级会指出这个构件、回滚本次操作，并保留 9 份。见本地 `output/desktop-2027-live/candidate-roof-unit-223a99c6ea1e-macos-2027-qa/geometry-verified.json` 与同目录的 `local-edit-readback.json`。

在同版宿主的西次间小样中，通过原生更新把破子棂窗从 25 棂改到 9 棂，窗框保留原宽。正脊的连续两层实体收分反算得到脊身宽度从 270 毫米变为 400 毫米，瓦层间高差由 27 毫米变为 35 毫米，顶层实际宽度由 216 毫米变为 320 毫米。两件构件的实例 ID 在修改前后均一致。小样与宿主读回记录位于本地 `output/desktop-2027-live/yf-window-ridge/`。

每个目录的 `yf-qa/verified.json` 收录本阶段的验证结果。整殿记录另外列出日常创建任务的 ID 和质量状态。发生连接中断时，使用下列只读阶段检查宿主里已有的几何，结果分别写入 `column-read.json` 与 `hall-read.json`。创建和改参各有独立的派发日志，可据此核查中断时运行到哪一步。

```sh
node scripts/traditional-timber/qa-native-yf.mjs "$COLUMN_FIXTURE_DIR" column-read
node scripts/traditional-timber/qa-native-yf.mjs "$DETAILS_FIXTURE_DIR" details-read
node scripts/traditional-timber/qa-native-yf.mjs "$HALL_FIXTURE_DIR" hall-read
```
