[CmdletBinding()]
param(
    [string]$KitDirectory = $PSScriptRoot,
    [string]$SketchUpExe,
    [string]$RunDirectory = (Join-Path ([IO.Path]::GetTempPath()) ('skp26-qa-' + [Guid]::NewGuid().ToString('N').Substring(0,10))),
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$kit = (Resolve-Path -LiteralPath $KitDirectory).Path
$run = [IO.Path]::GetFullPath($RunDirectory)
$utf8 = New-Object Text.UTF8Encoding($false)
function Write-Json([string]$Name, $Value) {
    $dest = Join-Path $run $Name
    if (Test-Path -LiteralPath $dest) { throw "Refusing to reuse $dest" }
    [IO.File]::WriteAllText("$dest.tmp", ($Value | ConvertTo-Json -Depth 8), $utf8)
    [IO.File]::Move("$dest.tmp", $dest)
}
function Read-Json([string]$File) {
    return ([IO.File]::ReadAllText($File) | ConvertFrom-Json)
}
function Hash([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
function Archive($Manifest, [string]$Target) {
    $items = @($Manifest.artifacts | Where-Object { $_.target -eq $Target })
    if ($items.Count -ne 1) { throw "Expected one $Target candidate" }
    $a = $items[0]
    if ([IO.Path]::GetFileName($a.file) -ne $a.file) { throw "Invalid artifact filename" }
    $file = Join-Path $kit $a.file
    if ((Get-Item -LiteralPath $file).Length -ne $a.bytes -or (Hash $file) -ne $a.sha256) { throw "Package hash mismatch for $file" }
    return [PSCustomObject]@{file=$file; sha256=$a.sha256; bytes=$a.bytes}
}
function Quoted([string]$Arg) {
    if ($Arg.Contains('"')) { throw 'A test path contains a quotation mark' }
    return ('"' + $Arg + '"')
}
$manifest = Read-Json (Join-Path $kit 'verification.json')
$zip = Archive $manifest 'win32-x64'
$rbz = Archive $manifest 'rbz'
$fixture = Join-Path $kit 'fixture.skp'
$fixtureHash = Hash $fixture
$fixtureExpected = ([IO.File]::ReadAllText((Join-Path $kit 'fixture.sha256'))).Trim()
if ($fixtureHash -ne $fixtureExpected) { throw 'The blank 2026 sample hash differs from the delivered test kit' }
if (Test-Path -LiteralPath $run) { throw "Select a new directory; $run already exists" }
if (!$CheckOnly) {
    if ($env:OS -ne 'Windows_NT') { throw 'The live test requires Windows' }
    if (!$SketchUpExe) {
        $installRoot = Join-Path $env:ProgramFiles 'SketchUp\SketchUp 2026'
        $SketchUpExe = Join-Path $installRoot 'SketchUp\SketchUp.exe'
        if (!(Test-Path -LiteralPath $SketchUpExe -PathType Leaf)) {
            $SketchUpExe = Join-Path $installRoot 'SketchUp.exe'
        }
    }
    if (!(Test-Path -LiteralPath $SketchUpExe -PathType Leaf)) { throw "SketchUp 2026 was not found at $SketchUpExe" }
    if ((Get-Process -Id $PID).SessionId -eq 0) { throw 'Run from the logged-in desktop session' }
    if (Get-Process -Name SketchUp -ErrorAction SilentlyContinue) { throw 'Close existing SketchUp processes before starting the dedicated test' }
}
[void][IO.Directory]::CreateDirectory($run)
Write-Host "QA directory: $run"
$service = Join-Path $run 'service'
$plugin = Join-Path $run 'rbz'
$state = Join-Path $run 'state'
[void][IO.Directory]::CreateDirectory($state)
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($zip.file, $service)
[IO.Compression.ZipFile]::ExtractToDirectory($rbz.file, $plugin)
$bundle = Join-Path $service 'local-mcp-for-sketchup'
$node = Join-Path $bundle 'node/node.exe'
foreach ($needed in @($node,(Join-Path $bundle 'app/src/mcp-server.mjs'),(Join-Path $plugin 'alma_sketchup_mcp.rb'))) {
    if (!(Test-Path -LiteralPath $needed -PathType Leaf)) { throw "Missing packaged runtime file $needed" }
}
$scratch = Join-Path $run 'fixture.skp'
Copy-Item -LiteralPath $fixture -Destination $scratch
$startup = Join-Path $run 'start.rb'
Copy-Item -LiteralPath (Join-Path $kit 'legacy-2026.rb') -Destination $startup
$driver = Join-Path $run 'probe.mjs'
Copy-Item -LiteralPath (Join-Path $kit 'legacy-2026.mjs') -Destination $driver
Write-Json 'sources.json' @{ service=$zip; extension=$rbz; fixture_sha256=$fixtureHash; node_sha256=(Hash $node) }
if ($CheckOnly) {
    Write-Host 'Package hashes, unpacking, source fixture and required entry points passed.'
    return
}
$nonce = [Guid]::NewGuid().ToString('N')
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = (Resolve-Path -LiteralPath $SketchUpExe).Path
$start.WorkingDirectory = $run
$start.UseShellExecute = $false
$start.Arguments = (Quoted $scratch) + ' -RubyStartup ' + (Quoted $startup)
$start.EnvironmentVariables['ALMA_SKETCHUP_STATE_DIR'] = $state
$start.EnvironmentVariables['ALMA_SKETCHUP_HOST_YEAR'] = '2026'
$start.EnvironmentVariables['SKETCHUP_QA_NONCE'] = $nonce
# The initial check precedes archive extraction. Serialize the final check and
# launch so two independent double-clicks cannot open two SketchUp processes.
$startGate = [Threading.Mutex]::new($false, 'Local\SketchUpMCP2026AcceptanceLaunch')
$ownsGate = $false
try {
    try { $ownsGate = $startGate.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $ownsGate = $true }
    if (!$ownsGate -or (Get-Process -Name SketchUp -ErrorAction SilentlyContinue)) {
        throw 'Close existing SketchUp processes before starting the dedicated test'
    }
    $hostProcess = [Diagnostics.Process]::Start($start)
} finally {
    if ($ownsGate) { $startGate.ReleaseMutex() }
    $startGate.Dispose()
}
try {
    Write-Json 'launched.json' @{ pid=$hostProcess.Id; nonce=$nonce; executable=$start.FileName }
    $readyFile = Join-Path $run 'ready.json'
    $limit = [DateTime]::UtcNow.AddMinutes(3)
    while (!(Test-Path -LiteralPath $readyFile)) {
        $errorFile = Join-Path $run 'error.json'
        if (Test-Path -LiteralPath $errorFile) { throw ([IO.File]::ReadAllText($errorFile)) }
        if ($hostProcess.HasExited -or [DateTime]::UtcNow -gt $limit) { throw "SketchUp did not reach the dedicated native test window; see $run" }
        Start-Sleep -Milliseconds 250
    }
    $ready = Read-Json $readyFile
    if ($ready.pid -ne $hostProcess.Id -or $ready.nonce -ne $nonce) { throw 'The ready receipt belongs to a different process' }
    & $node $driver $run
    if ($LASTEXITCODE -ne 0) { throw "The public MCP test failed with status $LASTEXITCODE" }
    if (!(Test-Path -LiteralPath (Join-Path $run 'verified.json'))) { throw 'The MCP test did not produce a successful receipt' }
} finally {
    if (!$hostProcess.HasExited) {
        Write-Json 'quit.json' @{pid=$hostProcess.Id; nonce=$nonce}
        if (!$hostProcess.WaitForExit(45000)) {
            $startupReceipt = Join-Path $run 'startup.json'
            if (!(Test-Path -LiteralPath $startupReceipt) -and !$hostProcess.HasExited) {
                # No Ruby callback and thus no fixture mutation. Normal close preserves any save prompts.
                [void]$hostProcess.CloseMainWindow()
                [void]$hostProcess.WaitForExit(8000)
            }
            if (!$hostProcess.HasExited) { throw "Inspect the SketchUp window for test PID $($hostProcess.Id). Normal close is pending. Evidence: $run" }
        }
    }
    if ((Hash $scratch) -ne $fixtureHash -or (Hash $fixture) -ne $fixtureHash) { throw 'The original or scratch SKP changed on disk' }
    Write-Json 'closed.json' @{pid=$hostProcess.Id; confirmed_exited=$hostProcess.HasExited; scratch_sha256=$fixtureHash; at_utc=[DateTime]::UtcNow.ToString('o')}
}
Write-Host "Completed. Read $run\verified.json and $run\closed.json."
