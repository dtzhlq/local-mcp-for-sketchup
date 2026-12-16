# Install or upgrade the formal release

The current source iteration is [0.5.1 parameter-first modeling](PARAMETER_FIRST_0.5.1.md); it has not been published or installed by this task. The [0.5.0 host record](CANDIDATE_0.5.0.md) retains its historical candidate terminology. Ordinary installation resolves published packages as described below.

The [development and host test record](CANDIDATE_0.5.0.md) describes the Procedures, PBR and HDRI workflows.

Use the stable [Agent entrypoint](../INSTALL_FOR_AGENTS.md). It resolves the latest non-draft, non-prerelease release, pins its manifest and verifies the exact service/RBZ pair. Do not install main source or use development source-preview helpers for a formal release.

[Release 0.5.0](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.0) provides 48 tools, bundled Node and an officially signed RBZ. Apple Silicon Mac supports SketchUp 2026 and 2027. The signed 0.5.0 extension and bundled service were verified on 26.2.242 and 27.0.267. Windows x64 with SketchUp 2026 has a separate [v0.5.0-windows-preview.1 installation preview](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.0-windows-preview.1). Windows 2027 native acceptance is pending. [Signed-package acceptance](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/download/v0.5.0/RELEASE_ACCEPTANCE.md).

Install into a separate versioned directory; preserve the old server/plugin and configuration backup. Upgrade only the confirmed MCP entry's executable and server paths, preserving unrelated settings. Avoid duplicate legacy/new Ruby loaders, then restart around saved user documents and choose Extensions → Alma SketchUp MCP → Start Bridge, then check tools/list and the live plugin handshake. A plugin-only or stdio-only result is not complete live installation.

Rollback restores the previous confirmed server/plugin pair and client configuration. Preserve user models and task state. If latest discovery is unavailable, report the missing metadata; do not silently downgrade to an old unsigned preview or guess a mirror URL.

## Source development

The service supports separate client entries for SketchUp 2026 and 2027. For a
development checkout, run `node scripts/package-sketchup-plugin.mjs --check --install --sketchup-year 2027`
to target only the 2027 Plugins directory. Configure a dual-year service bundle with
`node src/installer/configure-client.mjs --bundle-root /absolute/path/to/bundle --client codex --sketchup-year 2027`.
Use `--dry-run` to inspect the client configuration. Cursor supports the same options.
The 2026 entry uses `local-mcp-for-sketchup` and the original queue directory.
The 2027 entry uses `local-mcp-for-sketchup-2027` and `~/.sketchup-mcp-replica/hosts/2027`.
An older release bundle without a 2027 target continues to configure the 2026 entry.
For a published install, follow the selected release's own instructions. Where its
bundled helper offers `--release-manifest`, supply the verified release manifest
with the selected host year. The Mac stable and Windows preview manifests for
0.4.2 each select 2026. Their historical configuration helper rejects the
0.4.2 bundle version. Configure that release using the verified stdio paths
in the Agent entrypoint.

For explicitly requested source development, see [candidate setup](DEVELOPMENT_CANDIDATE.md), [changes](../CHANGELOG.md) and [CAD acceptance](cad-surface-kernel/acceptance-report.json). The published 0.5.0 Windows preview carries installed-server and offline CI evidence. Its release manifest sets the scope of installation and acceptance for that package. The November 30 development candidate was installed in Alma Desktop 0.4.32 with GLM-5.4 and tested on Windows SketchUp 26.2.243, including the legacy timber creation and parameter-edit workflow. The December 1 candidate passed a core compatibility recheck on the same host, including legacy modeling and pre-write checks for 2027-only operations. [Windows candidate acceptance](desktop-2027-modeling.md#windows-2026-日常-agent-验收)
