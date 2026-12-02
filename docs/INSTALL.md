# Install or upgrade the formal release

For the unpublished 0.5.0 candidate, use the [local package instructions and platform matrix](CANDIDATE_0.5.0.md).

Use the stable [Agent entrypoint](../INSTALL_FOR_AGENTS.md). It resolves the latest non-draft, non-prerelease release, pins its manifest and verifies the exact service/RBZ pair. Do not install main source or use development source-preview helpers for a formal release.

Release: [0.4.2](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.4.2), Apple Silicon Mac and SketchUp 2026, 48 tools, bundled Node and a final signed RBZ. The [release record](RELEASE_ACCEPTANCE.md) documents the exact packages, bounded native evidence and manifest publication gates. The update adds reviewed layout helpers, explicit bay insertion/removal, native sampled joint gaps and execution timing. Windows x64 / SketchUp 2026 uses the matching `v0.4.2-windows-preview.1` package; offer it with its Windows-CI-versus-live-SketchUp evidence boundary and obtain the user's preview choice. Do not reject Windows merely because the latest stable release is Mac-only. Intel Mac has no matching package. Download INSTALL.md and agent-install.v1.json from the selected release for exact version-specific instructions.

Install into a separate versioned directory; preserve the old server/plugin and configuration backup. Upgrade only the confirmed MCP entry's executable and server paths, preserving unrelated settings. Avoid duplicate legacy/new Ruby loaders, then restart around saved user documents and choose Extensions → Alma SketchUp MCP → Start Bridge, then check tools/list and the live plugin handshake. A plugin-only or stdio-only result is not complete live installation.

Rollback restores the previous confirmed server/plugin pair and client configuration. Preserve user models and task state. If latest discovery is unavailable, report the missing metadata; do not silently downgrade to an old unsigned preview or guess a mirror URL.

## Source development

This candidate supports separate client entries for SketchUp 2026 and 2027. For a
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

For explicitly requested source development, see [candidate setup](DEVELOPMENT_CANDIDATE.md), [changes](../CHANGELOG.md) and [CAD acceptance](cad-surface-kernel/acceptance-report.json). The published 0.4.2 Windows preview carries installed-server and offline CI evidence. Its release manifest sets the scope of installation and acceptance for that package. The November 30 development candidate was installed in Alma Desktop 0.4.32 with GLM-5.4 and tested on Windows SketchUp 26.2.243, including the legacy timber creation and parameter-edit workflow. The December 1 candidate passed a core compatibility recheck on the same host, including legacy modeling and pre-write checks for 2027-only operations. [Windows candidate acceptance](desktop-2027-modeling.md#windows-2026-日常-agent-验收)
