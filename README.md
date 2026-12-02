# Local MCP for SketchUp

**0.5.0 local candidate** · SketchUp 2027 Procedures, in-place PBR updates, scoped material packages and HDR scene recall. [Candidate scope, host evidence and local setup](docs/CANDIDATE_0.5.0.md). The published installation links below continue to refer to their own releases.

**0.4.2 — 48 MCP tools.** This update adds reviewed array/alignment/mirror helpers, explicit bay insertion/removal, native joint-gap evidence and execution timing. Final macOS package checks, signature loading and bounded native modeling verification cover Apple Silicon Mac and SketchUp 2026; exact artifact evidence and release gates are recorded in [release acceptance](docs/RELEASE_ACCEPTANCE.md).

An independent local MCP server for generating and editing SketchUp models through reviewed operations. Deterministic geometry, native measurement and execution recovery live in the MCP service and are available to any compatible model/client.

[Changes](CHANGELOG.md) · [48 tools](docs/tool-registry.md) · [Modeling guide](docs/modeling-uplift/usage.md) · [NURBS and curved-edge fillets](docs/cad-surface-kernel/README.md) · [Candidate setup](docs/DEVELOPMENT_CANDIDATE.md)

The development build supports the 2027 desktop modeling API and keeps the existing SketchUp 2026 requests and timber generators. The 2027 extension exposes built-in and registered Ruby Procedures, section hatching, project coordinates and entity collection operations. On macOS, the same open bay retained its nine-bar and six-bar windows when the Agent increased the column span to 4200 mm. The installation guide explains how to connect both years on one machine. [Desktop API coverage](docs/desktop-2027-modeling.md) · [Procedures and model measurements](docs/native-procedures-2027.md) · [Side-by-side setup](docs/INSTALL.md)

## Chinese timber modeling

v0.4.0 adds a fixed Yingzao Fashi hall preset through the existing task Gateway, explicit historical-unit scale, source-bound parameters and scoped instance updates. The default light tiles retain visible laps; the optional surface mode omits transverse laps for a quieter distant view. See [rules](docs/traditional-timber/RULES.md), [MCP usage](docs/traditional-timber/USAGE.md) and [native acceptance](docs/traditional-timber/implementation-status.md).

v0.4.1 introduced the general `traditional_assembly` compiler and independent-root scene workflow. See [usage and limits](docs/traditional-timber/ASSEMBLY.md), [small inputs](examples/traditional-assembly/README.md) and [0.4.1 acceptance](docs/RELEASE_ACCEPTANCE_0.4.1.md). The bounded A/B/C development acceptance and native saves are complete; D composition/gap checks are offline.

The SketchUp 2027 development candidate also creates native Procedures for the eleven general timber families. A window can retain its local lattice count as a corridor bay changes width or moves after an insertion. The same source plan continues to work on older hosts. [Native timber controls, examples and supported topology](docs/traditional-timber/ASSEMBLY.md#sketchup-2027-原生装配与局部修改)

## What's new in 0.4.2

The existing task Gateway now discovers every creation kind and supplies callable templates. Reviewed layout helpers preserve original objects, explicit structure changes retain source lineage and shared-root isolation, and joint summaries distinguish native sampled measurements from compiler expectations. See the [workflow guide](docs/modeling-uplift/usage.md) and [assembly limits](docs/traditional-timber/ASSEMBLY.md).

| Workflow | What it enables |
|---|---|
| `layout_edit` | Root arrays and world-bounds alignment for groups/components; mirror copies for supported root components. |
| `structure_change` | Insert or remove one bay in supported straight-path or rectangular-grid traditional assemblies, then verify each root from its current source. |
| `native_joint_measurements` | Surface-gap evidence for selected column/beam, beam/purlin and purlin/rafter pairs, with bounded summaries. |
| `queue_diagnostics.timing` | Recent lock, dispatch, queue and response-stage diagnostics; no speedup benchmark is implied. |

The existing geometry tools remain available:

| Capability | What it enables |
|---|---|
| `query_model_geometry` | Real vertices, edges, face loops, transforms and nested instance paths; revision-bound snapshots with bounded paging. |
| `measure_model_geometry` | Native lengths, areas, eligible solid volumes and supported geometric relations, with explicit unavailable results. |
| `edit_model_geometry` | Atomic local edits, root geometry editing, shared-instance isolation and native readback. |
| `run_model_program` | Up to three read–compute–review–execute–readback stages using real intermediate geometry. |
| `sweep_profile` / `loft_profiles_v2` | Non-circular profiles along 3D paths, scale/twist, unequal-point-count lofts and concave caps. |
| `cad_shape` / `replace_cad` | Rational NURBS patches, sewn solids, CAD booleans and selected curved-edge fillets; retained parameters for later regeneration. |

Sweep, loft and CAD operations use the existing creation, editing and program entry points; they do not add more top-level tools. Full transforms, public tool contracts and protocol adapters share the same business handlers. Session contracts, review policy, revision checks, atomic transactions and idempotent receipts remain in force. Unknown execution outcomes are resolved through the original request, not blind mutation replay.

## Verified behavior and limits

The modeling candidate was checked in a combined native SKP: sweep/loft creation, rotated nested-instance edits, staged face splitting and push/pull, rollback, stale references, root edits and save/close/reopen. See the [modeling evidence](docs/modeling-uplift/implementation-status.md).

CAD verification covered rational curves with an analytic radius, parameter changes, intersecting-cylinder curved-edge fillets and a six-patch NURBS solid. A full SketchUp restart and disk reopen passed on 2026-09-19, preserving parameter association and geometry counts. Deliberately modified geometry remained correctly marked stale. See the [CAD acceptance report](docs/cad-surface-kernel/acceptance-report.json).

SketchUp receives editable tessellated faces with retained CAD recipes, not native NURBS entities. Support is bounded to rectangular clamped nonperiodic patches and supported constant-radius fillets. Arbitrary historical mesh reconstruction, trimmed/periodic patches, variable-radius fillets and every complex corner are not supported. An invalid four-edge corner example is retained as a rejected case.

A GLM investigation identified an MCP creation-QA scope issue and missing read-only `String.indexOf` support; both were fixed. Its remaining stages then executed successfully after one model correction, without replaying creation. This is a bounded compatibility result, not a universal model-quality benchmark. Windows and cross-model CAD verification are not claimed.

## 让 Agent 帮你安装或升级

**0.4.2 包含 48 个工具、官方签名插件与配套服务包。下面的自动安装入口按平台读取已发布且完成验收的清单；旧版安装包不会自动获得新版能力。**

把这句话发给 Agent；后续正式更新无需更换口令：

> 请在 GitHub 搜索用户 dtzhlq 的公开项目 local-mcp-for-sketchup，读取 main 分支根目录的 INSTALL_FOR_AGENTS.md，按其中的平台安装清单安装或升级到最新支持版本，保留现有配置和回退文件；找不到就停止，不要猜测或从第三方下载。

直接入口：

- [GitHub 安装入口](https://github.com/dtzhlq/local-mcp-for-sketchup/blob/main/INSTALL_FOR_AGENTS.md)
- [Gitee（码云）镜像入口](https://gitee.com/dtzhlq/local-mcp-for-sketchup/blob/main/INSTALL_FOR_AGENTS.md)

旧的“在码云搜索并读取 INSTALL_FOR_AGENTS.md”口令仍可用于读取已同步的入口；最终版本和下载文件以 GitHub 正式 release 的清单为准。不能访问清单时明确报告，不退回旧的未签名预览包。

Agent 会发现最新正式版，固定该版本清单，校验服务包和签名插件，按真实平台安装或升级，再验证客户端工具发现和 SketchUp 连接。无需系统 Node、克隆 main 或运行 npm。SketchUp 安装/重启、系统安全提示等步骤视 Agent 能力可能需要用户操作；“一句话发起”不等于所有客户端无人值守。

## Published platform packages

The [0.4.2 release](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.4.2) targets Apple Silicon Mac / SketchUp 2026 (48 tools). The matching Windows x64 / SketchUp 2026 installation preview is [v0.4.2-windows-preview.1](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.4.2-windows-preview.1), using the same runtime baseline and final signed RBZ. Its manifest must bind the exact Windows archive and installed-server CI report. Official signing, installed macOS checks and bounded native evidence are documented in the [release record](docs/RELEASE_ACCEPTANCE.md); final manifests bind source and CI to the selected artifacts. Native Windows acceptance of the published preview remains pending. The December 1 development candidate passed the Windows 2026 core modeling and compatibility checks on SketchUp 26.2.243. The November 30 candidate also has a real-client record for Alma Desktop and GLM-5.4. [Windows candidate acceptance](docs/desktop-2027-modeling.md#windows-2026-日常-agent-验收) The stable installation entrypoint offers that preview explicitly when no stable Windows target matches. Intel Mac and other SketchUp versions have no matching package in these releases.

## Install and documentation

- Development source and local candidate setup: [candidate instructions](docs/DEVELOPMENT_CANDIDATE.md).
- NURBS/fillet recipes and limits: [CAD guide](docs/cad-surface-kernel/README.md), [examples](examples/cad-kernel).
- Four modeling tools and reusable programs: [usage](docs/modeling-uplift/usage.md), [tool validation](docs/modeling-uplift/tool-validation.md).
- Single-image reconstruction: [image structure](docs/IMAGE_STRUCTURE.md). These are approximate reconstructions with explicit scale/hidden-geometry assumptions, not single-photo measured replicas.
- Third-party components and local distribution boundaries: [notices](THIRD_PARTY_NOTICES.md).

Use the current [installation](docs/INSTALL.md) and [release acceptance](docs/RELEASE_ACCEPTANCE.md) records for 0.4.2. Historical 0.4.1, 0.4.0, 0.3.0 and 0.2.0 assets and evidence remain available on their original Releases. Extension Warehouse publication was declined; no listing or official endorsement is claimed. Existing ALMA environment variables and Ruby namespaces remain intentional.

## 设计原则

- 安装完成后可在本地运行，不要求持续联网；
- 不包含遥测、运行时许可证校验或正版识别；
- 只接受结构化、可审阅的建模输入；
- 变更模型前执行能力、目标、路径和审批检查；
- 未知 MCP 客户端只生成手动配置片段，不猜测或覆盖其配置；
- Mock、离线和实机证据分层记录。

## 隐私和联网

常规运行不上传模型、队列内容或使用记录。下载安装时可以联网；安装完成后
不设置强制联网。详细的本地数据范围见 [PRIVACY.md](PRIVACY.md)。

未来中国大陆官方安装渠道的登记表单属于独立服务，将在收集数据前单独说明
字段、用途、保存期限和联系方式。登记不用于验证 SketchUp 是否为正版。

## 开源与贡献

核心代码使用 [Apache License 2.0](LICENSE)。第三方组件见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。贡献采用 DCO 1.1，请阅读
[CONTRIBUTING.md](CONTRIBUTING.md)。

安全问题请勿公开披露，按 [SECURITY.md](SECURITY.md) 联系
<dtzhlq@126.com>。

## 独立项目声明

本项目不是 Trimble Inc. 或 SketchUp 的官方产品，也未获其赞助、认可或合作
伙伴授权。“SketchUp”仅用于描述兼容对象。详见
[TRADEMARKS.md](TRADEMARKS.md)。
