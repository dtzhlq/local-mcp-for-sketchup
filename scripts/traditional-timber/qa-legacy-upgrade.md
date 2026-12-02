# 2026 古建参数修改与 2027 选区升级实机验收

脚本使用两个由调度方启动的独立 SketchUp 进程和同一份本机验收目录。每个进程由现有 QA 启动器写入 `ready.json`（`version`、`path`、`state`）和 `startup.json`（`version`、`pid`）。队列目录是各进程目录的 `state/`。下文命令在仓库根目录执行。

1. 将 `SKETCHUP_QA_AUTHORIZATION_REF` 设为此次专用模型已取得的开发授权引用。以独立的 2026 进程打开其目录内空白的 `fixture.skp`。执行下列命令，最后一行给出带签名的交付文件绝对路径。直廊测试使用两跨，两个实例共用同一定义，第二个实例旋转 90°。2026 通过正式参数修改入口同时修改两个实例的柱高至 3100 mm，并进行质量核验和交付。

   ```sh
   node scripts/traditional-timber/qa-legacy-upgrade.mjs 2026 "$HOST_2026" "$HANDOFF_DIR" generic
   ```

2. 关闭已完成的 2026 专用进程。以独立的 2027 进程打开 `$HANDOFF_DIR/generic/handoff.json` 中 `file_path` 指向的原始交付文件。让 2027 启动器在对应 Ruby 桥就绪后加载验收观察器。调用参数依次是当前 host 目录、交付目录及构件族。观察器只接收这份交付文件的两条根路径，可设置两份实例的原生选区并只读统计材质。

   ```ruby
   load File.join(repo, 'scripts/traditional-timber/qa-legacy-upgrade-observer.rb')
   AlmaLegacyUpgradeObserver.start(host_2027, handoff_dir, 'generic')
   ```

3. 执行 2027 阶段。脚本先验证交付收据、文件字节和来源签名，再通过选区预览取得审核输入，仅升级第一份实例。执行后比对两份实例的位置、图层、材质和几何，复核原始文件字节。随后选中仍未转换的第二份实例，验证正式预览会拒绝这个已经在内存中改动的文档。关闭 2027 专用进程时放弃内存内的测试修改。

   ```sh
   node scripts/traditional-timber/qa-legacy-upgrade.mjs 2027 "$HOST_2027" "$HANDOFF_DIR" generic
   ```

测试营造法式殿堂时，使用另一对空白专用进程目录，两端命令及 Ruby 观察器都传入 `yf`。该方案创建两座五间十架椽殿堂，屋面采用整面表达，2026 将尺长由 300 mm 改为 312 mm。

`HANDOFF_DIR` 是两端共享的私有任务存储。请保持整个目录及其绝对路径，尤其是 `<family>/tasks/model-deliveries-v1/<task_id>/model.skp`。参数来源索引、保存收据和本地签名材料也位于这个私有目录。路径绑定会拒绝改名或搬动的孤立 SKP 文件。两端可以切换插件运行状态目录，但应复用交付存储。跨机器迁移和导出签名密钥不在此脚本的验收范围。

`2026-before.json`、`2026-after.json` 记录实际两实例的根路径、定义、几何摘要、位置和材质。`2027-preview-report.json` 记录每个选中目标的转换决定。`2027-result.json` 仅在整屋转换、共享副本、材质和文件保护均通过后写入。预览若报告模型修订不同，脚本在执行前输出两端修订和正式网关返回的原因，保留原始交付文件。


单件转换使用同一份签名交付文件，单独启动干净的 2027 测试进程，命令末尾加 `member`。通用直廊选择檐部，殿堂选择大木构架。驱动检查选中构件的原生参数和世界位置、根实例以及原来共享定义的副本，并单独写入 `2027-member-result.json`。每个样件完成后关闭对应进程。


历史正式交付的殿堂只有一个根实例。将 `source.json` 放在该次验收的 host 目录，记录签名交付任务 ID（`delivery`）、私有任务存储绝对路径（`store`）、交付目录中原始 `model.skp` 路径（`fixture`）、文件 SHA-256（`source_sha256`）、根的 PID 路径（`root`）及场景（`case`）。可选场景为 `historical-hall`、`historical-frame` 和 `historical-column`，依次核验整殿、大木构架和单根柱。让 2027 启动器选中旧殿根实例，写入本进程的 `ready.json`，并加载同一观察器后调用 `AlmaLegacyUpgradeObserver.start_historical(host_directory)`。在每个独立进程中执行以下命令。

```sh
node scripts/traditional-timber/qa-historical-hall-upgrade.mjs "$HOST_2027"
```

驱动从原交付收据核实文件和规则来源，通过日常 Agent 接口预览、审核和执行，随后直接读取当前模型的原生族、参数、各材质的正反面数量与面积、位置及邻近构件。通过后 `verified.json` 记录所用任务、场景与结果。源 SKP 在退出前后均校验哈希。

提交超时后，如果同一 SketchUp 进程仍在处理原队列请求，实机驱动会在当前文档中继续观察该请求，最多再等 30 分钟。拿到原回执后会继续核验。驱动已中断而原进程仍在运行时，可在原 host 目录续接。

```sh
node scripts/traditional-timber/qa-historical-hall-upgrade.mjs "$HOST_2027" --resume-committed
```

这条命令采用原审核任务、原队列请求和签名回执。它先恢复该任务的最终核验，再由原观察器实测构件，最后核对同一文档、会话、提交修订和源文件哈希。整殿要求七个指定装配、原规则参数、根实例位置及各材质正反面数量与面积吻合。看到 `verified.json` 后关闭该专用进程。

原测试进程已退出时，可以用 `--capture-late-commit` 单独核对并登记已返回的提交。历史 V2 的原文档已关闭，其最终几何验收仍留空。下一次实机验收可沿用原签名交付文件，在新的专用进程和独立验收目录中，从升级前测量一直做到同一进程写出 `verified.json`。

### 五间殿堂的低内存双副本样件

在全新的交付目录，两端驱动和 2027 观察器都可以传入 `yf-compact`。该场景使用旧发布版已经接受的尺寸，明间 18 尺、其余开间 13 尺、步架 4 尺、副阶宽 6 尺、窗宽 10 尺。它保留五间、七个装配、两份共享实例、第二份旋转 90°、2026 端改尺长和 2027 端按选区独立升级的全部检查。两台宿主依次运行，每个样件完成后关闭对应专用进程。两端命令如下。

```sh
node scripts/traditional-timber/qa-legacy-upgrade.mjs --check yf-compact
node scripts/traditional-timber/qa-legacy-upgrade.mjs 2026 "$HOST_2026" "$HANDOFF_DIR" yf-compact
# 关闭 2026 后以 2027 打开该次签名交付。Ruby 观察器的第三个参数也用 yf-compact。
node scripts/traditional-timber/qa-legacy-upgrade.mjs 2027 "$HOST_2027" "$HANDOFF_DIR" yf-compact
```

规则编译得出每座 4,774 个定义、10,339 个展开后的基本造型。2027 端会检查转换后的原始设计参数、两份实例的位置和材质，并校验未转换副本的几何摘要。物理峰值内存及通过状态须从该次实际宿主取得。独立样件与历史交付分别记录。

### 历史正式模型的现有凭据

同一份已签名的 2026 模型展开后有 2,383,339 个可寻址对象。首次运行的宿主观察器在原进程 87411 中，分别于转换前后读到了根 PID 886281，七个装配成为原生族。五组材质覆盖 852,348 个正面，对应正反面的计数与颜色一致，分组面积最大差约为 9.32 × 10⁻¹⁰ 平方英寸。复核还覆盖了根包围盒、位置、标签和显隐。首次完整响应约 977 MB。相关记录位于 `output/desktop-2027-live/old-model-historical-hall-v1/`。

第二次运行的响应约 22 MB，从宿主开始派发到结束仍耗时 1,821 秒。附着流程用时 794 秒，快照 80 秒，提交后的完整修订计算 497 秒。该原生事务有提交收据，Agent 任务停在 `verifying`，原绑定文档已经关闭。回执、第一次运行的几何复核和另一个文档的结果各自独立。相关记录位于 `output/desktop-2027-live/old-model-historical-hall-v2/`。

离线复核用原模型的规则参数复建 8,494 个定义和 17,781 条放置关系。将同一根内跨装配使用的定义保留共享后，按定义归属判断所需的复制从 214 个定义降至 0。有外部所有者的分支仍独立复制。另一组含 49,248 个唯一实体的三角面与边数据，修订和几何摘要逐字节一致。修订过程的 Ruby 分配从 1,010.8 万个对象降至 646.4 万个，几何计数遍历的条目从 589,920 降至 49,248。复核使用 Ruby 几何接口替身，实际宿主内存和速度需在新签名样件上测量。明细位于 `output/desktop-2027-live/hall-cost-offline/`。
