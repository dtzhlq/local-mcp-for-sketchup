# SketchUp host acceptance

## Windows x64 with SketchUp 2026

From the development checkout, prepare one transport ZIP from the candidate's verification manifest, matching original RBZ and Windows ZIP, and a dedicated empty 2026-compatible SKP.

```sh
python3 scripts/qa-host/prepare-windows-kit.py CANDIDATE_DIR EMPTY_2026.skp windows-2026-test.zip
```

On the logged-in Windows desktop, close any open SketchUp windows, extract the ZIP with **Extract All**, then double-click **RUN-WINDOWS-2026.cmd**. If SketchUp requests sign-in, complete it in the visible desktop window. Each attempt creates a `results-DATE-TIME-ID` folder next to the launcher. Return the files from that folder. A successful live test produces `verified.json` and `closed.json`; a failed attempt includes `diagnostic.json`. The full local evidence stays in the temporary directory printed by the driver.

For an alternate SketchUp installation, or for a package-only check, invoke the same launcher from PowerShell:

```powershell
Expand-Archive -LiteralPath .\windows-2026-test.zip -DestinationPath .\windows-2026-test
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\windows-2026-test\run-windows-kit.ps1
```

The execution setting applies to this PowerShell process. An alternate installation path can be passed with `-SketchUpExe`. Use `-CheckOnly` for an archive and entry-point check. Each invocation creates a fresh test directory. The live driver starts the Windows service's bundled Node executable, the original RBZ in an isolated host process, and the public MCP stdio client.

The driver checks the box's three dimensions, six faces and persistent ID across a rename. The two rejected mixed requests must both report the required 2027 capability and current host version. It checks that the model revision, native root-addition observer and groups stay stable. After testing, the host closes its own scratch model, discards those changes and exits. The original `windows-2026.ps1` entry point still exposes the full local receipts. A startup or login prompt remains visible to the desktop operator. A test timeout leaves diagnostic files in that directory.

## macOS SketchUp 2027 third-party panel

For an isolated empty model, copy `native-panel.rb` into the fixture directory as `start.rb` and supply `setup.json` with absolute `plugin` and `square` paths to the chosen RBZ entry point and shipped external square example. Start that dedicated fixture with `-RubyStartup` and read `ready.json`. In Entity Info, change the selected external square’s Side (cm) from 20 to 35 and commit it. The native face observer writes `panel-change.json` on the first 350 × 350 mm face.

```sh
ALMA_SKETCHUP_STATE_DIR="$fixture/state" node scripts/qa-host/native-panel.mjs "$fixture"
```

The driver checks the known square, the unregistered plate's raw parameters and control edges, and a refused update against the unchanged model revision. Close the dedicated application process after the result.

## Reviewed built-ins and document closure on macOS

Use a new dedicated directory per scenario and a blank `fixture.skp`. When the fixture bridge has started, load `desktop-observers.rb` and call `DesktopModelingHostQA.watch(fixture_directory)` from the startup script. Write `ready.json` with the active file path, queue state directory and SketchUp version. Use `ALMA_SKETCHUP_STATE_DIR="$fixture/state"` for the matching service. Set `SKETCHUP_QA_AUTHORIZATION_REF` to the authorization for these dedicated models.

For the built-in procedures, run `node scripts/qa-native-procedure-creation.mjs "$fixture" STAGE` in order with `create`, `unwrap`, `array`, `roadlike`, `stairlike`, `corners`, `smooth`, `sweep` and `solid`. The driver starts the MCP server next to the script with the same Node executable and calls its public tools over stdio. To check service discovery without starting SketchUp, run the same command with stage `discovery` and an isolated `ALMA_SKETCHUP_STATE_DIR="$fixture/state"`. The public creation task makes every input, the reviewed edits prepare loose geometry inside the new definitions, and the native observer reads the actual output transforms. For the separate close test, supply an additional unmodified `second.skp` and run `node scripts/qa-desktop-documents.mjs "$fixture" fixture.skp close`. Exit the host between scenarios.

For a straight-path retention and spacing check, open a fresh candidate fixture using the same package provenance and shutdown listener. Run the repository's `scripts/qa-host/verify-built-in-lifecycle.mjs HOST_DIRECTORY --create-straight` using the packaged Node and the same isolated authorization environment. Run the packaged procedure driver stages `unwrap`, `array`, `sweep` and `solid`, then run `verify-built-in-lifecycle.mjs HOST_DIRECTORY` with the packaged Node. It reads actual output vertices through stdio and records each reviewed operation in `procedure-lifecycle/`. The 600 mm straight path measures clear gaps between physical faces. A bend with a fixed template orientation can yield a different face gap on individual legs. The standalone `--offline` mode checks the measurement assertions using synthetic geometry.
