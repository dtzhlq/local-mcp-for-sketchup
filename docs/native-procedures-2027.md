# Native SketchUp 2027 procedures

The current 0.5.1 development service and Ruby extension negotiate `0.5.1-desktop.1`. Procedure operations use `native-procedures.v1`. The November 30 native measurements below were taken during development, before the final capability-version increment.

For new models, use the [parameter-first Agent workflow](PARAMETER_FIRST_0.5.1.md) to declare editable controls and a single new target before creating input geometry. The historical host measurements below retain their original versions.

## Public interface

The existing `build_model` JSON DSL accepts:

| Operation | Purpose |
| --- | --- |
| `native_procedure_attach` | Attach `copy_along`, `follow_me`, `solid_tools` or a registered family to a non-procedural component instance. |
| `native_procedure_update` | Patch parameters on a managed native procedure without replacing its control geometry. |
| `native_procedure_recompute` | Force native regeneration from the current control geometry. |
| `native_procedure_edit_controls` | Replace supported native path or profile inputs and regenerate the existing procedure. |
| `native_procedure_detach` | Convert the instance to an ordinary component. Specify `retain: "input"` or `retain: "output"`. |

Each operation requires exactly one `target_id` (unique root instance) or canonical `entity_path` such as `pid:123.456`, and explicit `instance_policy: "single"` or `"all"`. Single edits isolate shared ancestors/definitions and return the new occurrence binding. Definition-wide edits inspect affected occurrences and reject locked, generated-output, or otherwise inaccessible occurrences.

```json
{
  "version": 1,
  "units": "mm",
  "operations": [{
    "op": "native_procedure_update",
    "target_id": "qa-curtain-mullions",
    "instance_policy": "single",
    "parameters": { "count": 19 }
  }]
}
```

`distance` and `gap` use millimetres at the DSL boundary; only the Ruby adapter converts to/from SketchUp inches. Follow Me has no scalar parameters: edit its path/profile inputs with SketchUp, then use `recompute` when needed. Solid Tools accepts `operation: "union" | "subtract" | "intersect"` and the documented Boolean flags.

Copy Along bounds generated copies from transformed path geometry before executing. For a zero gap the bridge measures a conservative minimum projected width from the source geometry. Degenerate sources with no measurable width return an explicit error. The limit is 10,000 output component copies.

## Reviewed Agent interface

The reviewed Agent defaults to the selected occurrence when `instance_policy` is omitted. Set it to `all` to review and edit every occurrence that uses the definition. The low-level DSL requires the policy explicitly.

Use `start_agent_task` with `intent: "discover"` and `inputs: {topic: "native_procedures", runtime: "queue"}` to read installed built-in and custom family capabilities. Use `reviewed_existing_model_edit` with a root target ID or nested occurrence path and an explicit single/all instance policy. The approval preview includes affected paths, parameter values, control replacements and the retained geometry on detach. A single edit isolates shared ancestors/definitions and returns the new occurrence path. Definition-wide changes require a complete occurrence inventory.

In addition to attach/update/recompute, `native_procedure_edit_controls` replaces specified Follow Me path points and/or profile polygons (3D local millimetres). The replacement is local to the chosen definition. Other components that use the old shared input remain intact. `native_procedure_detach` converts the instance to ordinary geometry, with explicit `retain: "input"` or `"output"`. If output is empty, keeping output is refused before modifying the model.

An installed extension calls `AlmaSketchupMCP.register_native_procedure_family(id:, version:, description:, parameters:, control_geometry:, procedure:, name: nil)` with the same qualified ID and version used in its `Sketchup::Procedure` constructor. The optional family name, required description and control-geometry description are nonempty text. Parameter keys are identifiers and accept string or symbol keys in Ruby. Each declaration has a `type` of `number`, `integer`, `boolean` or `string`. Optional fields are `label`, `description`, `default`, `required` (Boolean) and a nonempty `enum` of distinct values of that type. Numeric declarations can also specify ordered `minimum` and `maximum` bounds and a `unit` label. Bounds, enum entries and defaults are checked together before the procedure is registered. Use finite numbers and JSON-safe integers. Missing units stay unspecified. An explicit unit such as `cm` is passed through unchanged, and the extension converts to SketchUp's native inches when building geometry.

The opt-in [external square example](../examples/native-procedures/external_square.rb) defines an independent procedure with a centimetre field, native UI and a geometry callback. The service bundle includes it at `app/examples/native-procedures/external_square.rb`. Load that file explicitly in SketchUp 2027 after the MCP extension. On an ordinary component instance, attach `example.geometry.square` and set `side_cm` to `20` for a 200 mm square face. The same field accepts edits through the native panel or a reviewed MCP update. Discovery's full result includes the registered schema.

A cooperating extension attaching a procedure outside MCP can set the definition attributes `AlmaSketchupMCP/native_procedure_type` and `AlmaSketchupMCP/native_procedure_version`. A family ID without the version attribute uses the initial version-1 convention. An absent ID, uninstalled family or mismatched schema version exposes the raw native parameter values and input/output geometry. The bridge leaves parameter units unspecified and permits explicit detachment. A mismatch between declared field types and stored values also leaves the original values and controls readable. A parameter-read error is reported alongside the available control and output geometry. SketchUp can retain input when asked to retain empty output. The bridge rejects that request before editing so the user can choose input explicitly. [ComponentDefinition API](https://ruby.sketchup.com/Sketchup/ComponentDefinition.html#make_non_procedural-instance_method)

## Human / Agent continuation

1. Read the current model and `native_procedure` fields with `inspect_model(includeSnapshot: true)`.
2. Edit control geometry in native SketchUp. Exit component editing before reading the comparison baseline or making an Agent mutation; native control transforms observed inside an editing context can include its translation.
3. Obtain a new queue handshake. Parameter and control-entity geometry both participate in the model revision.
4. Patch only desired parameters. The Ruby transaction verifies the input digest is unchanged by that operation.
5. Read back parameters, root PID, control edge coordinates, and output summary. Preserve the returned occurrence binding after any `single` isolation.

Snapshots expose `parameters`, `parameters_native`, `control_summary`, and `output_summary`. Edge coordinates use mm in each entity's parent definition; nested instance transforms must be applied for a common coordinate system. Transformation matrix translations are explicitly labelled as SketchUp inches. Control summaries are bounded at 256 entities and report truncation; the full revision/input fingerprint is separate from this display limit.

A managed marker or a registered family's matching ID and schema version is required for typed parameter mutation. Existing unmarked components expose their raw native parameters and controls. Their procedure can be explicitly detached without interpreting the parameter schema.

## Current-model verification on November 30, 2026

The normal reviewed Agent Gateway on macOS SketchUp 27.0.267 edited a dedicated current document. Fourteen successful procedural mutation tasks completed with the development-model policy scoped to this test fixture. Fixture geometry setup used the expert DSL. Operation receipts and before/after measurements are in the local, ignored `output/desktop-2027-live/procedures/evidence-*.json` files, produced by `scripts/qa-native-procedure-gateway.mjs`.

- The same solid component (persistent ID 87) produced X intervals of [0,140], [60,100], [100,140] and [0,60] mm for union, intersection, subtraction and reversed subtraction.
- Subtracting from a nested target with preserved structure retained two distinct named child instances; B1 measured 40 mm and B2 measured 80 mm wide.
- Copy Along (PID 119) produced three 100 mm blocks. At zero end-to-end gap their combined length was 300 mm. Detaching with input retention converted the original instance to a regular component.
- Follow Me (PID 123) changed from a single 300 mm sweep to two 250 mm sweeps by providing the new path and two profiles. Recompute retained the shape, and detaching with output retention kept the two-sweep result on the same instance.
- A nested single-instance change isolated the shared parent and rebound its child from `pid:4419.4418` to `pid:4419.4422`; its sibling stayed on the original definition. A subsequent all-instances change updated that sibling and a separate root occurrence without modifying the isolated child. The first nested request failed validation before mutation because the generic executor rewrote the operation’s scope fields. That original failure is retained in `evidence-nested-single.json`; the corrected run is recorded in `evidence-nested-single-v2.json`.
- The daily discovery endpoint enumerated the three built-in tools and the two installed timber procedure families. Third-party declarations are validated against the installed runtime catalog.
- In a separate current-model run on the same SketchUp version, the normal Gateway discovered the independently loaded `example.geometry.square` Ruby extension and its centimetre unit. The same instance (persistent ID 51) measured 200 × 200 mm after attachment and 350 × 350 mm after editing `side_cm` from 20 to 35. Each result contained one face and four edges. The extension is distributed as `examples/native-procedures/external_square.rb`.

## Packaged stdio procedure lifecycle on macOS 27.0.267

The Apple Silicon candidate created the procedure inputs in a blank document through the public stdio Gateway. The reviewed edit flow attached Copy Along, Follow Me and Solid Tools. The three original occurrences then went through recompute, detach keeping input, reattach and detach keeping output. Each stage has a completed task receipt and a separate read of world-coordinate vertices. The model stayed open throughout each run.

| Fixture operation | Physical readback |
| --- | --- |
| Copy Along, 600 mm straight path and 20 mm wide template | Requested 80 mm origin spacing produced eight copies. A zero face gap produced 30 touching copies. A 30 mm face gap produced 12 copies. |
| Retain input | The array retained one six-face template and its 600 mm guide. The sweep retained a 10 × 10 mm face and its 350 mm guide. Solid Tools retained both six-face operands, with X ranges of 0–100 mm and 60–140 mm. |
| Recompute and retain output | All three retained the measured positions, face counts and edge counts. The array had 72 faces, the sweep had six faces and measured 350 × 10 × 10 mm, and the union had six faces and measured 140 × 100 × 100 mm. |

A separate 3D bent guide used a 20 × 40 × 65 mm template with fixed orientation. The 80 mm origin spacing held on the first straight leg. With a requested zero gap, that leg had 41.6667 mm between adjacent faces. The observed straight-path face gaps apply to the straight guide described above.

The two test processes exited with a remaining SketchUp process count of zero and matching input file hashes. Measurements are in `output/desktop-2027-live/local-resume-20261130/procedure-lifecycle-live.json`. Individual reviews, native geometry summaries and package hashes are in `candidate-procedure-lifecycle-d2f53321ca-macos-2027-qa/procedure-lifecycle/` under the same live output directory.

## Dedicated curved curtain wall fixture

`scripts/qa-native-procedures.mjs` is an explicitly invoked, staged live QA runner. Its default target is `output/native-procedures/curved-curtain-wall.skp`; set `SKETCHUP_PROCEDURE_QA_DIR` to use a different dedicated fixture directory. It checks the exact active file path before mutation and refuses existing stage files to avoid blind replay.

The fixture contains one shared 16-segment curve, a Copy Along mullion program, four Follow Me programs (glass and three rails), and a separate editable occurrence named `EDIT_CURVE_PATH` in front of the wall. The guide is a native curve made from edges, not a NURBS or custom Bezier procedure. All geometry is built through existing DSL operations; native attach/update uses the new adapter. No Ruby expert script moves the path.

```sh
# Read-only; requires the matching installed and running SketchUp bridge.
node scripts/qa-native-procedures.mjs inspect unique-stage-name

# Mutations additionally require the actual current user authorization reference.
SKETCHUP_QA_AUTHORIZATION_REF='actual-user-authorization-reference' \
  node scripts/qa-native-procedures.mjs update unique-update-stage 19
```

Bootstrap is limited to a new, unmodified document. Subsequent stages inspect or edit the current fixture in the same open document.

The generic geometry checker reports the deliberately edge-only control guide as zero-face geometry and overlapping bounding boxes for the assembled curtain wall. These are not evidence of a failed Procedure, nor do the checks establish fabrication-ready glass segmentation or watertight assembly quality.

## API coverage and older SketchUp versions

The historical November 2 curtain wall evidence covers Copy Along and Follow Me. The expanded implementation adds control edits, explicit detachment and custom registration. For 2027 desktop capabilities outside Procedures see the desktop modeling guide.

On a matching new bridge running in SketchUp 2026 or earlier, absent APIs produce `native_procedures.api_available=false`. The new operations fail explicitly before modifying geometry. Ordinary operations retain their existing runtime requirements. An older installed bridge paired with a newer server is a different issue: source/capability mismatch blocks live mutation until the service and extension match. Do not disable that guard to claim compatibility.

Apple Silicon SketchUp 26.2.242 loaded the bridge and reported `native_procedures.api_available=false`. The service created an object, read it and renamed it in the same open document. Its persistent ID stayed `19`. Additional regression tests cover plugin loading when the 2027 API is absent.

本轮 macOS 桌面验收范围为 2026 和 2027。Windows 2026 保留原预览渠道。2026.2.242 在同一模型中按原创建请求生成两份共享定义的直廊，其中一份旋转 90°。通过原有调参入口把柱高改为 3100 mm 后，两份实例仍共享定义，六处实际构件连接复核通过。签名交付文件为 857403 字节。

## Official API sources

- [Native Procedures](https://ruby.sketchup.com/file.native_procedures.html)
- [ComponentDefinition procedure API](https://ruby.sketchup.com/Sketchup/ComponentDefinition.html)
- [Ruby API release notes](https://ruby.sketchup.com/file.ReleaseNotes.html)

Live evidence and remaining acceptance boundaries are recorded in [the fixture validation report](native-procedures-validation-2026-11-02.md). Solid Tools geometry, Windows loading, arbitrary imported procedural models, and custom-procedure persistence are not covered by the curtain-wall result.

### 中式开间和旧格栅窗

在已加载两个古建 procedure 的 2027 宿主通过 `discover` 的 `topic: "native_procedures"` 取得 `timber_bay_creation`，替换稳定幂等键及当前连接后提交普通 `create_model`。该模型有两扇共享定义的窗、一组柱檩和一组双坡屋面。单窗宽高、框宽、厚度和槛底标高使用毫米，棂数使用整数。在模型中选择开间，右键“编辑开间内的窗”，选择“仅编辑左窗”或“仅编辑右窗”，即可在“实体信息”面板调整选中窗的参数。完成后退出开间编辑，Agent 可用原生 procedure 审阅入口调整同一开间的 `bay_width_mm`。生成屋面通过两条相同的支承线确定跨度和坡面位置，窗定义保留在控制几何。

旧模型中的通用 `traditional_assembly` 格栅窗使用 `preflight_model` 查看转换范围。输入为 `{"runtime":"queue","timber_upgrade":{"creation_task_id":"<原任务>","root_path":"pid:<选中的根>","part_id":"<原装配中的窗 ID>"}}`。执行时在 `reviewed_existing_model_edit` 使用同一输入。服务从原创建记录重新解析规则、材质及尺寸，核对当前文档、原始子树和唯一的窗组件。预览逐项给出参数值、计数或毫米单位，以及原装配参数、派生尺寸、渲染规则默认值或原材质绑定。受控转换保留目标实例的位置，并隔离共享祖先和同型副本。支持单件转换协议的宿主也可以转换其他已绑定的通用构件。原始装配规则、参数和材质用于构建该件的原生定义；原轮廓作为输入保留。修改旧模型上层装配时，原先的手工偏离保护仍会阻止覆盖已转为 procedure 的局部几何。

macOS 27.0.267 双窗样件实测时，两扇窗起初共用一个六棂定义。用户在原生面板修改窗棂并将右窗设为唯一后，左窗为九棂，右窗为六棂。Agent 把柱间距从 3600 mm 调到 4200 mm 后，屋面总宽从 4200 mm 变为 4800 mm。再次读回确认两扇窗各自的定义标识、实例标识和实际棂数均保留。

原生单跨试件可从 `scripts/traditional-timber/native-window-bay-fixture.rb` 读取几何和构件身份。针对完整旧殿堂的自动路由与验证仍取决于各装配的几何对照和原生编辑验证。

复杂装配沿用原版营造规则。在 SketchUp 2027 中，Ruby procedure 在模型内保存参数与控制构件，并在原生面板编辑后更新几何。安装匹配的服务包会登记一个本机 Node 可执行文件及规则模块，供 Ruby 在需要时计算构件尺寸和布置。计算器使用本地文件，关闭 Agent 和 MCP 服务后仍可运行。将模型交给另一台电脑编辑时，接收方也需要安装相应的扩展和规则包。双窗试件的窗和开间直接使用 Ruby 规则。

### 从现有选区预览转换

在 SketchUp 中选中一个建筑根实例、构件或构件内的几何，然后调用 `preflight_model`，输入 `{"runtime":"queue","timber_upgrade":{"selection":"current"}}`。预览会逐项列出构件、原始任务、实例路径、位置、材质、共享副本数量、可用转换和阻止原因。选中整屋时，`@root` 指该建筑的根实例。选中构件内的面或边时，预览会指明实际转换的上级构件。

营造法式旧殿可选择七个主要装配或其中有规则定位的单件。单件预览列出从根到原构件的放置名称，跨共享定义时使用具体实例路径。选中构件内部的面或边时，查看预览中实际转换的构件名和路径。其他构件的手工修改导致旧出处无法核对时，预览保留现场并报告所选对象和来源根。

从可转换项取出 `reviewed_inputs`，补上当前 `connection_task_id` 后提交 `reviewed_existing_model_edit`。预览会冻结所选文档、实体路径、模型版本和来源记录的摘要，执行前会重新核对。日常发现入口为 `discover` → `native_procedures` → `timber_selection_preview`。原有的 `creation_task_id`、`root_path` 和 `part_id` 三字段输入仍可使用。

来源核对限于当前文档的创建索引和可验证的交付文件。旧的受管交付文件可直接按其签名回执找回来源。对缺少创建记录、存在冲突或经过人工修改的构件，预览会返回具体原因。同名构件和外形相似的对象不会被用来推断来源。

五间十架椽殿堂使用原有 PartGraph 规则生成整殿、七个装配和各构件的原生 Procedure。参数、单件路径和可复算样件见[五间十架椽殿堂的原生 Procedure](traditional-timber/NATIVE-YF-DIAN.md)。

整屋升级已注册两种来源。通用 `traditional_assembly` 根实例转换为 `alma.timber.assembly`，营造法式 `traditional_timber` 殿堂转换为 `alma.timber.yf_dian.hall`。审核时可以查看原任务参数、材质对照和全部依赖的 procedure 族。转换时先核对完整模型修订及选中根的几何摘要，再隔离该实例及其内部共享定义。生成后会复核根的放置矩阵、材质、图层、可见性及 procedure 参数。旧殿堂没有记录渲染版本时，沿用原版本的细瓦表达。

从 2026 签名交付的 SKP 升级时，网关核对原交付路径、大小与 SHA-256、每个来源根的几何、保存时和打开后的模型 GUID，并要求 2027 报告文档尚未修改。两端完整修订不同的情况下，网关优先比较扣除 2027 桌面资源字段后得到的完整旧修订；如呈现选项也随版本变化，则要求文件确认为 2026 写出，并用原生文件元数据再次独立核验 GUID。收据中记录的全模型几何摘要也必须相符。审核和执行继续绑定本次打开的 2027 完整修订。

新版服务还在已核验的古建来源记录中保存直接装配的几何与放置信息。选区升级发现来源几何不一致时，`changed_members` 列出能定位的构件 ID、实例路径和差异类型，例如原窗构件的几何变了或该路径上的原件已缺失。旧记录只有整屋校验值时，预览返回可确认的选区和根路径。两种情况都会保留当前几何。

macOS 26.2.242 → 27.0.267 的跨版本实测使用两份原本共享定义的直廊。选中并确认首份后，它的根实例 PID 25131 保留，定义由 49990 变为 49995，具备原生整屋参数。另一份 PID 25132 仍用原定义 49990。两个实例的变换、可见性、标签、材质及正反面材质覆盖面积经宿主回读核对。此时重新选中第二份，预览能识别文档已经修改。作为输入的 2026 文件仍与签名交付时逐字节一致。核验记录位于本地 `output/desktop-2027-live/legacy-handoff/generic/2027-result.json`。

早期 2026 的单栋交付收据缺少单独的模型几何摘要。若 2027 计算出不同的构件指纹，升级还需找到旧版签名验收记录，确认原规则最后一次生成、独立验收和保存使用同一完整修订。当前模型必须直接来自经逐字节验证的交付文件，文件与宿主 GUID 相符，文档仍处于未修改状态。网关再核对两版的展开实体数、唯一实体数、可达定义数，并逐根核对原实例 ID、实际定义及包围盒。缺少上述证据时，沿用原构件指纹检查。

同一签名交付文件在独立的 2027 实机单件场景中只升级第一份直廊的檐部。转换后的路径为 `pid:25131.49998`，回读椽宽 50 mm、椽高 90 mm、椽距 300 mm。共享副本的檐部 `pid:25132.49993` 保持普通组件。根部位置、材质、正反面面积及源文件哈希均已核对。对应记录为 `output/desktop-2027-live/legacy-handoff/generic/2027-member-result.json`。

历史五间殿堂的第一轮实机转换使用 26.2.242 签名交付文件（SHA-256 前 12 位为 `4c2cb7cb680f`）。2027 原生提交与独立只读回查得到同一完整修订。根实例 `pid:886281` 及七个一级装配均取得对应的原生 procedure，五组材质的正反面面数保持一致，面积差小于 `1e-6` 平方英寸。这轮网关任务在读取 976,616,209 字节的明细回执时失败，原始宿主回执另存了 SHA-256 和关键字段。转换几何与网关的完成状态分别保存在 `output/desktop-2027-live/old-model-historical-hall-v1/` 的 `original-commit-summary.json`、`postcommit-native-revision.json` 及 `apply.json`。

第二轮使用同一份 2026 签名交付物与按装配汇总的回执。2027 返回了 21,957,844 字节，原生转换前后的根实例均为 `pid:886281`，完整修订与第一轮独立实机读回一致。宿主从认领到写回用时 30 分 20 秒，原请求在 10 分钟处超时。关闭这个测试进程后，使用原幂等键和原输入再次调用 `submit_agent_task_input`，网关从私有队列收下匹配的提交回执，给原任务写入签名账本并将状态恢复为 `verifying`。这一步的宿主调用数为零。本轮最终实机读回仍待完成。原始回执、任务状态、退出与源文件核对分别见 `output/desktop-2027-live/old-model-historical-hall-v2/` 的 `late-native-response.json`、`late-native-receipt.json`、`memory-stop.json`。

12 月 1 日，同一签名原件的第三轮实测已完成。一次转换写入后，Agent 在当前打开的 27.0.267 文档中完成了七个装配、五组材质和整屋参数的复核，任务返回 `completed`，原文件哈希相同。[签名旧殿堂的完成回执](../output/desktop-2027-live/old-model-historical-hall-v3/acceptance-summary.json)

达到 10 分钟等待时限时，若宿主已认领完整匹配的单实例古建转换请求，服务将继续监听原请求，最长共 60 分钟。显式设置的较短时限仍生效。遇到晚到回执时，可用原幂等键重试，或对记录了原提交键的任务使用 `resume_agent_task`。网关核对原请求 ID、审批计划、目标实例、构件族、参数和宿主提交状态。再次恢复处于 `verifying` 的任务时，网关需从原文档会话读取改后的完整修订、根变换与未选范围，才会登记 `completed`。

新版候选服务也能恢复已审核的单座古建根实例改参。若宿主认领了请求、Agent 却未在时限内收到结果，按响应中的 `next_action` 用原 `task_id` 调用 `resume_agent_task`。取得回执时，任务可先进入 `verifying`；在原 SketchUp 文档保持打开的情况下，再次恢复以核对几何和修订。已关闭的原文档只能证明它当时提交过写入。五间殿堂加跨的原始 36,418,121 字节回执已在新版服务中恢复，此次认领没有发起任何宿主调用。[原任务的恢复记录](../output/desktop-2027-live/candidate-full-hall-61dd885bfb06-macos-2027-qa/pair-add-late-recovery.json)

在 27.0.267 的独立直廊上，验收程序将首次提交回执对客户端延迟 6 秒。原任务从超时恢复到 `completed`，同一文档中根实例保持不变，只有一次原生改参写入。三跨直廊改成五跨，两端各新增 1250 毫米，实测柱数从 8 增至 12。此前整殿长操作提供自然超时的回执，直廊样件补上了仍在原文档中完成核验的过程。[迟到回执的实机验收](../output/desktop-2027-live/candidate-late-claim-generic-macos-2027-qa/verified.json)
