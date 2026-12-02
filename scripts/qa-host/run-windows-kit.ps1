[CmdletBinding()]
param(
    [string]$SketchUpExe,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$attempt = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8)
$results = Join-Path $PSScriptRoot ('results-' + $attempt)
$local = Join-Path ([IO.Path]::GetTempPath()) ('skp26-qa-' + $attempt)
[void][IO.Directory]::CreateDirectory($results)
$arguments = @{KitDirectory=$PSScriptRoot; RunDirectory=$local; CheckOnly=$CheckOnly}
if ($SketchUpExe) { $arguments.SketchUpExe = $SketchUpExe }
$utf8 = New-Object Text.UTF8Encoding($false)
function Write-Result([string]$Name, $Data) {
    $dest = Join-Path $results $Name
    [IO.File]::WriteAllText("$dest.tmp", ($Data | ConvertTo-Json -Depth 6), $utf8)
    [IO.File]::Move("$dest.tmp", $dest)
}
function Failure-Code([string]$Message) {
    switch -Wildcard ($Message) {
        '*Close existing SketchUp processes*' { return 'CLOSE_EXISTING_SKETCHUP' }
        '*SketchUp 2026 was not found*'      { return 'SKETCHUP_2026_NOT_FOUND' }
        '*logged-in desktop*'               { return 'INTERACTIVE_DESKTOP_REQUIRED' }
        '*Package hash mismatch*'           { return 'PACKAGE_HASH_MISMATCH' }
        '*sample hash differs*'             { return 'FIXTURE_HASH_MISMATCH' }
        '*SKP changed on disk*'             { return 'FIXTURE_MODIFIED' }
        '*Normal close is pending*'         { return 'HOST_EXIT_PENDING' }
    }
    if (Test-Path -LiteralPath (Join-Path $local 'close-error.json')) { return 'HOST_CLOSE_FAILED' }
    if (Test-Path -LiteralPath (Join-Path $local 'ready.json')) { return 'MCP_OR_RECEIPT_FAILED' }
    if (Test-Path -LiteralPath (Join-Path $local 'launched.json')) { return 'HOST_NOT_READY' }
    return 'SETUP_FAILED'
}
Write-Host "Return folder: $results"
$failure = $null
try {
    & (Join-Path $PSScriptRoot 'windows-2026.ps1') @arguments
    if ($CheckOnly) {
        $source = [IO.File]::ReadAllText((Join-Path $local 'sources.json')) | ConvertFrom-Json
        Write-Result 'package-check.json' @{service_sha256=$source.service.sha256; rbz_sha256=$source.extension.sha256; live_test=$false}
    } elseif (!(Test-Path -LiteralPath (Join-Path $local 'closed.json')) -or
              !(Test-Path -LiteralPath (Join-Path $local 'return-verified.json'))) {
        throw 'Expected host acceptance receipts were not produced'
    }
} catch {
    $failure = Failure-Code $_.Exception.Message
    [void][IO.Directory]::CreateDirectory($local)
    [IO.File]::WriteAllText((Join-Path $local 'launcher-error.txt'), ($_ | Out-String), $utf8)
    $diagnostic = @{attempt=$attempt; code=$failure; at_utc=[DateTime]::UtcNow.ToString('o')}
    $sourceFile = Join-Path $local 'sources.json'
    if (Test-Path -LiteralPath $sourceFile) {
        $source = [IO.File]::ReadAllText($sourceFile) | ConvertFrom-Json
        $diagnostic.service_sha256 = $source.service.sha256
        $diagnostic.rbz_sha256 = $source.extension.sha256
    }
    Write-Result 'diagnostic.json' $diagnostic
    Write-Host $_.Exception.Message
    Write-Host "Full diagnostics on this PC: $local"
}
$verified = Join-Path $local 'return-verified.json'
if (Test-Path -LiteralPath $verified) { [IO.File]::Copy($verified, (Join-Path $results 'verified.json')) }
$closed = Join-Path $local 'closed.json'
if (Test-Path -LiteralPath $closed) {
    $c = [IO.File]::ReadAllText($closed) | ConvertFrom-Json
    Write-Result 'closed.json' @{pid=$c.pid; confirmed_exited=$c.confirmed_exited; scratch_sha256=$c.scratch_sha256; at_utc=$c.at_utc}
}
Write-Host "Return the files in: $results"
if ($failure) { exit 1 }
