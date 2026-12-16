# Changelog

## 0.5.1

- Add parameter-first modeling to the existing Agent creation entry: inspect the connected host, choose native parametric or ordinary geometry before creation on capable 2027 hosts, and validate editable fields, invariants and affected scope before generating inputs. Known older hosts keep their existing creation flow; Mock and unknown hosts remain explicitly identified.
- Reuse the reviewed Copy Along, Follow Me and Solid Tools adapters for a new task-owned root. Input creation and native attachment retain separate receipts, session/revision bindings and local review. A pending or failed attachment does not imply native output or replay the input creation.
- Guard managed built-in output against unnoticed manual edits before Agent regeneration. Missing or changed output baselines reject without replacing geometry; explicit detach remains available. Native UI edits remain available and can require the Agent to stop on a changed baseline.
- Keep the generic and expert allowlists unchanged, including ordinary creation of `native_timber_bay` and rejection of generic `native_procedure_attach` through ordinary creation. No new Skill, panel, Ruby execution surface or general rule interpreter.
- Keep server-proven, undispatched parameter-design field errors correctable in the same Agent task, with field-specific guidance, a bound correction token and distinct operation/idempotency identity. Dispatched, partial or unknown writes retain their receipt/reconciliation path; corrected plans cannot reuse an earlier approval.
- Make numeric and source-geometry controls discoverable through the ordinary entry, including Follow Me path/profile editing, the required input DSL, and the boundary between declared intent and actual geometry bindings. Existing mirror-copy restrictions and parameter-lineage limits remain explicit.
- Verify one blind ordinary-Agent design-intent fixture on SketchUp 2027: after save/close and Agent/MCP shutdown, a user source-path extension updates the shared mirrored native wall from 6 m to 8 m while retaining a centered 1.2 m opening, 3 m height and an unchanged unrelated object. Input correction and the in-memory final-result boundary are recorded; automatic Agent save/delivery remains unverified.
- Keep committed attachments intact when readback is interrupted. The delivery card separates verified controls, declared intent and save status.
- [Usage and verification boundaries](docs/PARAMETER_FIRST_0.5.1.md) · [Signed release](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.1) · [Mac acceptance](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/download/v0.5.1/RELEASE_ACCEPTANCE.md).

## 0.5.0 — 2026-12-03

- Support SketchUp 2027 desktop features and editable native Procedures, including Copy Along. Keep the existing 2026 routes and host-year capability checks.
- Update one existing textured material in place with local PBR maps, preserving references, scale and UV. Apply a staged package to a single isolated instance through the reviewed appearance task.
- Match a design photograph with a licensed HDRI and bind its environment and native photoreal style to a review scene. The service includes local material preparation and an optional HDRI example.
- [Signed release and platform downloads](https://github.com/dtzhlq/local-mcp-for-sketchup/releases/tag/v0.5.0).
- [Development scope and per-host verification](docs/CANDIDATE_0.5.0.md).

## 0.4.2 — 2026-10-16

- Adds reviewed root layout helpers through the existing Gateway: arrays and native world-bounds alignment for groups/components, plus mirror copies for supported root components. Original objects, fresh revision checks, host review and idempotent recovery remain required.
- Adds explicit single-bay insertion/removal for supported straight-path and rectangular-grid traditional assemblies, including stable attachment-ID migration and source-bound follow-up edits. Unsupported topology or attached content returns a specific boundary before execution.
- Verifies modified roots from their current retained source while preserving original creation evidence and unchanged shared instances. Parameter-review budgets now reach the internal edit; root-count overflow and incomplete recursive readback reject before staging.
- Adds native sampled column/beam, beam/purlin and purlin/rafter surface-gap evidence and compact joint summaries. Compiler expectations stay distinct; no penetration, full-collision or structural-capacity certification is implied.
- Expands discovery with callable templates for every creation kind and independent-root scenes. Adds bounded queue/task timing diagnostics and the `regression:check` extended offline gate in CI; timing is not a speedup claim.
- Fixes mirror rejection caused by SketchUp's empty built-in `SU_InstanceSet` attributes and strengthens native QA continuation without replaying completed edits.
- Retains 48 public tools. The final signed package and bundled service passed six native layout cases, three bay edits with scope/replay protection, and four rounds of six native joint gaps on Apple Silicon Mac / SketchUp 2026. A post-removal GUID mismatch initially left six measurements unverified; read-only recovery of the original task passed them without changing geometry or frozen evidence. The earlier development regression passed 56 groups; release manifests additionally require successful CI for the exact final commit. See [release acceptance](docs/RELEASE_ACCEPTANCE.md). Windows remains an installation preview and cold-reopen work remains excluded.

## 0.4.1 — 2026-10-13

- Adds the general `traditional_assembly` compiler: grid/path layouts, semantic families, explicit parameter provenance, gable and square-pyramid roofs, equal-height/equal-width L corridors, real circular/rectangular openings, simplified doors/lattices and site pieces.
- Adds up to eight independent roots per scene, signed aggregate verification and saved-source continuation with bounded public artifact paging. Unsupported topology returns an explicit gap instead of starting execution.
- Adds opt-in server policy for explicitly authorized development models. Client inputs cannot grant this authority; document/revision/source/scope/budget and recovery checks remain required.
- Fixes zero-width roof tiles, roof-board clipping, delivery identity after exact camera restoration and unstable camera-facing capture sources.
- Handles Windows directory-sync EPERM after durable receipt-file writes, restoring signed parameter-source discovery without ignoring file-write errors.
- Pins sharp 0.35.5 and synchronized platform binaries/libvips 1.3.4 to address [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w).
- Retains 48 public tools and the existing fixed hall. A/B/C development creation, selected-root edits, bounded native geometry/view checks and SKP delivery passed on Apple Silicon Mac / SketchUp 2026; D composition/gap checks are offline. Final package evidence and limits are recorded in [0.4.1 release acceptance](docs/RELEASE_ACCEPTANCE_0.4.1.md).
- Synchronizes the Windows x64 installation preview with the same runtime and signed RBZ. Windows installed-server/offline CI is separate from pending Windows SketchUp native acceptance.

## 0.4.0 — 2026-09-23

- Adds a source-bound Yingzao Fashi five-bay, ten-rafter hipped hall with surrounding gallery through the existing task Gateway; explicit chi scale, frozen rules and single-root parameter updates. See [rules](docs/traditional-timber/RULES.md) and [usage](docs/traditional-timber/USAGE.md).
- Adds compact native assembly summaries, dependency-based definition reuse, atomic queue publication and committed-operation recovery without mutation replay.
- Adds `light` exposed tile skins and optional `surface` continuous flutes; softens internal coplanar edges while preserving visible roof boundaries. `surface` omits transverse laps for distant display.
- Retains 48 public tools and the original research preset identity. Apple Silicon macOS / SketchUp 2026 is the release target. One native whole-hall create, 27-to-28-chi central-bay edit, view, and delivery passed; no save/reopen acceptance was performed. See the [bounded acceptance record](docs/traditional-timber/implementation-status.md).

## 0.3.0 — 2026-09-19

Based on `v0.2.0` (`1d27e9c8`), developed on `codex/modeling-api-uplift` and continued on `codex/cad-surface-kernel`. The signed release and native acceptance are bounded to the documented Apple Silicon / SketchUp 2026 scenarios. Windows 0.3.0 native acceptance is not claimed.

### Added

- Four public tools: `query_model_geometry`, `measure_model_geometry`, `edit_model_geometry`, `run_model_program` (44 → 48).
- Revision-bound real topology, frozen snapshot paging, native measurement, atomic local/root edits, shared-instance isolation and up to three program stages with fresh native readback.
- General single-ring `sweep_profile` and `loft_profiles_v2`, including 3D paths, scale/twist, unequal profile sampling and concave caps.
- Data-only OpenCascade WASM recipes through `cad_shape`: rational NURBS patches, surface sewing, closed solids, booleans and selected constant-radius curved-edge fillets.
- `replace_cad` parameter regeneration, persistent source association, native CAD face provenance and stale-source protection. Python SDK exposes `model.cad_shape`.
- Shared tool registry, aligned public input/output contracts and protocol routing; usage examples and machine-readable acceptance reports.

### Fixed

- CI dependency audit: upgrade `fast-uri` override to 3.1.8 and `sharp` to 0.35.4 (libvips platform packages 1.3.3), synchronized across source and service-bundle locks.
- Correct the existing-model preparation output schema to validate its plan/approval wrapper; retain nested plan validation and approval gates. Restore platform plugin path resolution and align draft manifest/legacy checks with the current 0.3.0 contracts and 48-tool registry.

- Python facade rotation centers, axes, inversion and transform representation; full matrices and correct point/vector/normal handling.
- Nested group-ending instance path resolution and actual-result entity mapping.
- Unrelated unchanged pre-existing warnings blocking new creation and later program stages. New issues and incomplete evidence still block; approval rules are unchanged.
- Missing bounded read-only `String.indexOf` in the program interpreter, exposed during GLM testing.
- False CAD source invalidation after saving/reopening due to face-normal floating-point drift. Versioned fingerprints normalize normals; actual geometry changes still invalidate the source.

### Validation

Focused offline checks and combined native scenes cover generation, editing, readback, isolation, rollback, stale references and persistence. CAD full-application restart/reopen passed on 2026-09-19. Candidate archives were compared against 142 service modules and 32 Ruby files; the bundled Node loaded the CAD WASM kernel. Previously passing unrelated checks were reused.

GLM's staged example required one model correction and an interpreter fix, then resumed with its remaining stages; creation was not replayed. The proxy's exact served model version was not independently verified. This is not an autonomous benchmark or a general success-rate claim.

### Known limits

NURBS support is rectangular, clamped and nonperiodic. SketchUp geometry is tessellated; recipes remain available for parameter edits. No arbitrary old-mesh reconstruction, STEP import/export, variable-radius fillets or guarantee for all corner/radius combinations. A four-edge NURBS roof fillet fails validity and is rejected. Windows and cross-model CAD tests were not run. Public release/signing and redistribution qualification remain separate.

Evidence: [modeling](docs/modeling-uplift/implementation-status.md), [GLM diagnosis](docs/modeling-uplift/qa-resolution-report.json), [CAD](docs/cad-surface-kernel/acceptance-report.json).

## 0.2.0 — historical release

Reviewed single-image reconstruction for Apple Silicon Mac and SketchUp 2026, with 44 tools and signed-plugin acceptance. See the [historical release record](docs/RELEASE_ACCEPTANCE_0.2.0.md).
