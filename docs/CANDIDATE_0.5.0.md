# 0.5.0 本地候选

服务和插件成对使用，产品版本为 `0.5.0`，运行时能力版本为 `0.5.0-desktop.1`，MCP 工具数为 48。公开安装入口继续发现已发布版本。仓库中的 `release/agent-install.v1.template.json` 是草案，其中的占位值供打包流程填充。

## 交付范围和宿主证据

| 项目 | 有记录的实测 | 边界 |
|---|---|---|
| SketchUp 2027 与 Procedures | macOS 27.0.267 开发构建的 Copy Along、Follow Me 和 Solid Tools 可以通过结构化入口编辑、重算与分离。较早的曲面幕墙用例经过宿主退出、磁盘重开后继续调参，立柱由 21 改为 17。 | 2026 主机保留既有建模路径并拦截仅 2027 支持的操作。详见[桌面兼容](desktop-2027-modeling.md)、[原生 Procedure](native-procedures-2027.md)和[保存重开记录](native-procedures-validation-2026-11-02.md)。 |
| 单个既有材质原地升级 | macOS 26.2.242 和 27.0.267 开发桥接读回材质引用、纹理尺度和 UV。2026 新图形引擎另有真实感视口对照。 | 需精确内部材质名和已有底色贴图。省略底图延用原图；替换时保留原有毫米尺幅。找不到材质即失败。2027 经典图形引擎的通道读回只证明数据。 |
| 单个构件换材 | macOS 26.2.242 工作副本先单独隔离共享实例，再通过结构化 MCP 贴图包任务为目标写入专用材质。保存并在独立进程重开后，386 个面的 772 个正反面、2720 个 UV 采样点和对侧 1069 条记录均通过比对。 | 目标以唯一根实例指定，新材质使用局部 UV；同名共享材质的全局升级有单独入口。资产 ID、目标、内容摘要、模型版本和本地审批均受主机约束。[贴图包格式](staged-pbr-package.md) |
| 照片意向、PBR 与原生 HDR | 同一 2026 工作副本使用获授权的实拍 HDRI，场景绑定天空盒、反射和专用真实感样式。重开并切回验收场景恢复 40° 镜头和独立太阳，同机位四组对照固定 70 项渲染设置。 | 照片提供材质和光感线索。粗糙度、法线是估计值；样件的浅色石纹仍偏弱，檐下偏暗。HDRI 来自独立实拍资源。普通 LDR 合成 360° HDR 留待另行选择。[项目示例](examples/photo-pbr-hdri.md) |
| Windows | 既有 Windows x64 SketchUp 26.2.243 候选配对包有 stdio、原有建模和不支持操作的写入前拒绝记录。 | 本次 0.5.0 包在 Windows 2026/2027 上的装载、PBR 与 HDR 视觉验收待做。Mac 上生成 Windows 包只核验归档。 |

## 0.5.0 候选包在 macOS SketchUp 2027 的实测

2026 年 12 月 2 日，在 Apple Silicon Mac 的 SketchUp 27.0.267 中，从临时目录加载候选 RBZ 的公开注册入口，使用同批 macOS 服务包内的 Node 和 stdio MCP 连接宿主。新版图形引擎的真实感模式读数为 6。

- 两个构件共用 460 × 310 mm 材质，纹理分别旋转 17° 和 33°。通过 `build_model` 原地更新粗糙度和法线后，材质引用、尺幅和 96 个 UV 采样均保持一致。
- 在车站测试副本中，`native_pbr` 任务为单侧门墩应用暂存贴图包。冷启动重开后，目标 386 个面的 2720 个 UV 采样和对侧 1069 条范围记录均一致。
- `native_hdr` 任务从授权目录读取实拍 HDRI，在小样中创建并绑定新场景。车站副本通过结构化环境操作分别设置天空盒曝光 0.80 和反射曝光 0.65，保留独立太阳。四张原生截图共用 40° 机位及 70 项渲染设置。
- 车站副本重开时为 35°。用原生场景标签切回验收场景后，恢复 40°、真实感样式、天空盒、反射和太阳。与保存前相比，160 万像素中有 4 个像素出现差异。该模型的 `capture_detail_views(scene_ref)` 组合抓图返回 `MUTATION_EXECUTION_FAILED`，上述截图使用 `capture_view`。

本次验证的 RBZ 为未签名候选包。最终签名 RBZ 的扩展管理器安装、加载和配对宿主验收仍需绑定正式发布字节。Windows 预览使用独立发布渠道。

## 本地复查入口

从候选源码使用 Node 24 和仓库锁文件运行：

```sh
npm ci
npm run core:check
npm run regression:check
npm run agent-install:check
npm run plugin:check
node scripts/package-image-release-plugin.mjs out/unsigned
node scripts/package-service-bundle.mjs --target darwin-arm64 --candidate --output-dir out/service-macos
node scripts/package-service-bundle.mjs --target win32-x64 --candidate --output-dir out/service-windows
```

公共扩展入口由该脚本生成 `local-mcp-for-sketchup-0.5.0-unsigned.rbz`，扩展管理器加载 `local_mcp_for_sketchup.rb`。开发用的 `npm run plugin:package` 另有自己的加载器。正式安装使用经签名并与清单绑定的文件。

将服务包解到独立目录，以包根为当前目录。macOS 的 stdio 启动命令为 `node/bin/node app/src/mcp-server.mjs`，Windows 为 `node\node.exe app\src\mcp-server.mjs`。用随包的配置助手查看所选客户端和 SketchUp 年份的配置预览，保留已有客户端条目。[安装说明](INSTALL.md)

原地升级时，可用随包 Node 执行 `app/scripts/prepare-single-image-pbr.mjs IMAGE MATERIAL_NAME NEW_OUTPUT_DIRECTORY`，从选定材质的纹理样片生成底色、粗糙度、法线和结构化 DSL。检查请求后走已有授权的 `build_model` 入口。完整设计照片应先辨识构件、取样和选材，另一种定向换材入口通过 `start_agent_task` 提交主机暂存包 ID。两个入口均可搭配同机位原生视口复核。
