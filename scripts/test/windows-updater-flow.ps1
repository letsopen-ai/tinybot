param(
  [string]$Installer = "",
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"

if (-not $Installer) {
  $found = Get-ChildItem target/release/bundle/nsis/*.exe -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $found) { throw "the Windows installer was not built" }
  $Installer = $found.FullName
}
if (-not (Test-Path $Installer)) { throw "installer not found: $Installer" }
if (-not $Version) {
  $Version = (node scripts/sync-version.mjs --print).Trim()
}

$app = Join-Path $env:LOCALAPPDATA "Programs\tinybots\tinybots.exe"

function Test-UpdateMode {
  param(
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter(Mandatory = $true)][string]$Label
  )

  $report = Join-Path $env:RUNNER_TEMP ("tinybots-updater-{0}.json" -f $Label)
  Remove-Item $report -ErrorAction SilentlyContinue

  $flags = switch ($Mode) {
    "passive" { @("/P", "/UPDATE", "/R", "/ARGS", "--self-check-out=$report") }
    "silent" { @("/S", "/UPDATE", "/R", "/ARGS", "--self-check-out=$report") }
    default { throw "unknown updater installer mode: $Mode" }
  }

  $process = Start-Process -FilePath $Installer -ArgumentList $flags -PassThru
  if (-not $process.WaitForExit(120000)) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    throw "the $Label updater installer did not exit within 120 seconds"
  }
  if ($process.ExitCode -ne 0) {
    throw "the $Label updater installer failed with exit code $($process.ExitCode)"
  }
  if (-not (Test-Path $app)) {
    throw "tinybots.exe is missing after the $Label update"
  }

  # The installer must relaunch tinybots with the forwarded /ARGS.
  $deadline = (Get-Date).AddSeconds(60)
  while (-not (Test-Path $report) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
  }
  if (-not (Test-Path $report)) {
    throw "the $Label updater install did not relaunch tinybots with the forwarded arguments"
  }
  $json = Get-Content $report -Raw | ConvertFrom-Json
  if (-not $json.ok) {
    throw "the relaunched app self-check after the $Label update reported ok=false"
  }
  if ($json.version -ne $Version) {
    throw "the relaunched app after the $Label update reported version $($json.version), expected $Version"
  }
  Write-Host "Windows $Label updater flow: installed, relaunched and self-check passed (version $($json.version))"
}

Test-UpdateMode -Mode "passive" -Label "passive"
Test-UpdateMode -Mode "silent" -Label "silent"
