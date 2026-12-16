# 0.5.1：先设计参数，再建模

0.5.1 通过现有 `start_agent_task` / `submit_agent_task_input` 入口，在生成前确定哪些内容由原生 Procedure 控制。服务与插件的产品版本均为 `0.5.1`，能力版本为 `0.5.1-desktop.1`。这份源码改动没有发布、打 tag 或替换已安装插件。

## 宿主和模式

以实际连接到的宿主能力为准，不能从客户端名称、安装目录或期望年份推断：

| 实际运行环境 | 创建前行为 |
| --- | --- |
| 已知旧版 SketchUp | 保持原有普通创建和本地编辑流程，例如 2026 中已有长廊的柱高修改。明确要求 2027 原生 Procedure 时，报告宿主能力缺口并停止。 |
| SketchUp 2027+ 且原生 Procedures API 可用 | 普通创建缺少模式时先返回选择：`native_parametric` 或 `static_geometry`，尚不生成几何。 |
| 2027+ 但所需 Procedure 或保护能力不可用 | 原生请求返回具体缺口；不会静默生成普通几何代替。 |
| 未知宿主或 Mock | 读回明确标为未知或离线。普通几何可以沿既有路径运行，但不能报告原生生成成功，也不能当作旧宿主兼容证据。 |

将选择放入 `inputs.modeling_mode`。普通几何模式不需要填写参数设计说明。既有 `native_timber_bay` 保留其专用创建入口和实际能力检查；它不使通用 `native_procedure_attach` 成为普通创建操作。

## 生成前的参数设计

首版原生设计支持 `copy_along`、`follow_me`、`solid_tools`，复用已有适配。普通 Agent 输入中的 `code` 仍是受控 JSON DSL，只创建一个新根组件及其本任务定义的输入；原生操作由服务在审阅步骤中组装，不应混入 `code`。`inputs.task`、场景计划、图像任务和既有模型继续使用各自流程，本次原生设计不会把它们自动转换。

Copy Along 的设计字段示例：

```json
{
  "modeling_mode": "native_parametric",
  "parameter_design": {
    "procedure_type": "copy_along",
    "target_id": "array",
    "parameters": { "distribution": "count", "count": 5 },
    "editable_parameters": ["count"],
    "invariants": ["保留源构件形状和路径", "仅影响新建 array 根实例"],
    "affected_scope": { "target_id": "array", "instance_policy": "single" },
    "input_groups": ["guide"]
  }
}
```

这是 `inputs` 的参数设计片段。完整请求还需 `runtime: "queue"`、本次输入几何的 `code`、新连接的 `connection_task_id` 和稳定的幂等键。示例要求 `code` 定义并实例化新根 `array`，以及其内部需要展开的 `guide` 输入组。不能用模型中已有对象的 ID 代替这些新建目标。

- `parameters` 是首轮原生值；生成前按实际 Procedure 的参数契约检查类型、枚举和范围。
- `editable_parameters` 列出用户打算后续修改的原生控件，至少一项；Follow Me 使用 `path` 和/或 `profiles`。它描述设计意图，不会隐藏 SketchUp 原有面板里的其他控件。
- `invariants` 说明应保留的输入和设计边界，是审阅说明，不是任意约束程序或规则解释器。执行器额外检查实际会话、修订、目标和未选范围。
- `affected_scope` 必须绑定同一个本任务新建根实例，首版只支持 `single`。
- `input_groups` 可选，仅用于将本次目标内部的指定输入组展开成 Procedure 需要的控制几何。服务检查作用范围后，通过既有审阅操作执行；不能借此修改任务以外的共享定义或旧模型内容。

## 实际控件和边界

| Procedure | 在哪里修改 | 可编辑内容和边界 |
| --- | --- | --- |
| Copy Along | 选中原生程序组件，在 SketchUp 原生「实体信息」（本机界面为「图元信息」）的「控件」页使用 By Count 数量数值项。 | 数量 `count` 为 2–10,000；也支持原点间距 `distance`、端到端间隙 `gap` 及现有分布、放置和朝向选项。间距大于 0，间隙可为 0，DSL 距离单位为毫米。服务和宿主检查实际路径及输出预算；固定朝向沿弯路的实际面间隙可能不同，应读回几何。 |
| Follow Me | 进入组件编辑，修改源路径或截面；没有专用的数值参数项。审阅入口也可替换支持的 path/profile 输入。 | `parameters` 为 `{}`，`editable_parameters` 列出 `path` 和/或 `profiles`。它仍是原生可编辑 Procedure，不能因为没有标量参数就报告为普通静态几何。 |
| Solid Tools | 使用既有审阅改参入口；原生界面以宿主实际暴露的控件为准。 | `operation`：union / subtract / intersect；`reverse`、`preserve_target_structure`。输入必须满足原有适配和布尔运算要求，不能保证任意脏网格或非实体运算成功。 |

`control_entities` 是原生源控制，`entities` 是生成结果；尺寸与关系验收应读取生成几何并转到同一坐标系。现有受审 `mirror_copy` 以同名组件定义创建新实例并反射，不复制实例参数来源；实例材质、标签、隐藏状态及自定义属性等覆盖有限制。它没有针对程序化组件的一律拒绝，但共享定义本身不证明本地编辑、保存重开后的联动。组合必须由实际读回验证，不能预先宣称可用或静态。

当前控制值、可用操作、输入与输出摘要来自实际宿主回执。方案中的字段不代表对象已存在、已挂接或已经产生对应几何。

## 审阅、恢复与手工修改

服务端确认尚未派发写入的参数预检错误返回 `parameter_design_preflight_error`、具体 `field_errors` 和本次 `correction.token`，任务保留在 `awaiting_input`。沿同一 `task_id` 提交 `parameter_correction_token`、修正后的完整设计/输入及新的幂等键；旧键仍返回原拒绝。修正会重新生成和审阅具体方案，不能复用实质改动前的审批。已派发、部分成功或结果不明不进入这条纠错路线。

原生创建先保存普通输入创建的回执，再对同一个新建目标准备受控挂接。后续沿同一父任务提交或恢复；本地审阅仍绑定具体编辑子任务、计划哈希、会话、模型修订和影响范围。输入已生成而挂接未完成时，回执必须显示这个部分完成状态，不能报告原生成功。恢复时复用原有任务和回执，不重建输入，不自动重放结果不明的写入。

父任务回执 `kind: "parameter_creation_result"` 区分以下阶段：

| `stage` | 可以报告的结果 |
| --- | --- |
| `inputs_pending` | 输入创建尚未得到可用完成回执，原生输出未确认。 |
| `inputs_outcome_unknown` | 输入写入结果不明；`geometry_created: null`，不能报告未创建或已创建，也不能自动重建。 |
| `inputs_created_quality_pending` | 普通输入已创建，输入质量检查尚未完成；暂不挂接原生 Procedure。 |
| `inputs_created_native_pending` | 普通输入已经创建，原生挂接仍待审阅、执行或核验。 |
| `native_outcome_unknown` | 原生挂接写入结果不明；`native_generated: null`，不能声称未挂接或已成功，也不能自动重放。 |
| `native_completed` | 原生挂接完成并读回；检查 `actual_controls` 和 `native_procedure` 了解实际状态。 |

`geometry_created` 和 `native_generated` 分别表示普通输入创建和原生生成的已知结果；`true` 为已证实，`false` 为未发生，`null` 为结果不明。不能把 `null` 当作 `false`，也不能把计划中的控件当作已生成。`creation_task_id`、`review_task_id` 保留对应回执，`affected_scope` 指向读回的新根路径。缺少模式时返回 `parameter_design_selection` 和 `geometry_created: false`。普通几何结果中的 `modeling_selection` 保留实际宿主分类。

`native_editing` 给出实际编辑方式：Copy Along 指向 SketchUp Entity Info（实体信息）的 By Count；Follow Me 返回 `control_kind: "control_geometry"` 和 `editable_controls: ["path", "profiles"]`，编辑位置是组件内的源路径或截面。Follow Me 的 `actual_controls: {}` 是合法的无标量参数回执，不能据此降格为普通静态几何。

挂接完成后，Copy Along、Follow Me 和 Solid Tools 保存输出指纹。Agent 更新、重算或替换控制几何前先核对：输出曾被手改、无法完整核对或没有可信基线时，拒绝操作并保留当前模型。普通读取不会重新认可变化后的输出。显式分离仍按既有 `retain: "input" | "output"` 审阅入口处理。

SketchUp 自身的原生控件仍然可编辑。原生 UI 调参也可能改变保存的输出基线，此后 Agent 会保守拒绝重算；不能以重新读取模型来绕过保护。已有样件继续先准备输入，再走审阅编辑，不会因升级自动转换。

## 验证范围

[执行计划与验收记录](plans/0.5.1-parameter-first.md) 记录本任务的实际检查结果。离线 Gateway、Ruby 和版本检查只能证明各自的执行路径与拒绝行为。

已有 Copy Along 回归用例：通过普通 Agent 入口创建，保存并关闭测试文件，停止 Agent/MCP 后重开，在 SketchUp「实体信息」修改 By Count 数量，再读回输出几何，并核对无关对象保持不变。不能用自动重算脚本代替这个原生界面步骤，也不触碰用户已打开的模型。保存重开与原生编辑必须有真实宿主证据；未实际完成的环节明确列为未验证，不能由方案或旧版录像代替。

2026-12-10 的 macOS SketchUp 27.0.267 实测已完成上述单个用例：停服重开后，用户在原生 By Count 控件将数量从 4 改为 5；独立观察器读回五个 20×20×20 mm 实体，无关对象的 PID、变换和几何摘要均未改变。这是 0.5.0 已有原生编辑能力与 0.5.1 新入口的回归证据，不是“Agent 自主选择参数并实现设计关系”新增价值已验收；也不扩大为其他 Procedure、旧版实机或 Windows 的验证结论。

新增价值按执行计划中的原始设计意图盲测验收。2026-12-11 的单个盲 Agent 在首写前自行选择 Follow Me 源路径、固定截面/内端和受审共享镜像；实机零写入预检拒绝后沿同一任务修正成功，并生成原生模型。实际输出为总长 6000 mm、居中净宽 1200 mm、高 3000 mm，无关对象未变。验收者通过原生界面保存，停止 Agent/MCP 后冷重开保留相同几何及原生定义。锁屏解除并恢复同一文件后，用户在右组件内延长源路径 1000 mm，退出编辑时两侧实际输出变为 8000 mm；入口两边仍为 ±600 mm、居中偏差 0、墙高 3000 mm，无关对象完整记录未变。该单样件的自主设计及停服本地联动通过；输入中有一次临时延长撤回，不能称为一次无纠错手势。最终 8 米为内存读回，磁盘仍是已保存的 6 米基线，未追加保存或第二次重开。普通 delivery 携带路径及 direct save_model 均被既有边界拒绝，自动保存交付也未计通过。详见 [执行计划与验收记录](plans/0.5.1-parameter-first.md)。

0.5.0 的 [Procedure 测量记录](native-procedures-2027.md) 和 [宿主验收记录](CANDIDATE_0.5.0.md) 保留其原版本范围，不替代 0.5.1 的验证。
