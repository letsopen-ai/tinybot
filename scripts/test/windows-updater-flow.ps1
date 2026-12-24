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
$reportDir = Join-Path $env:RUNNER_TEMP "tinybots updater reports with spaces"
New-Item -ItemType Directory -Force -Path $reportDir | Out-Null

function Wait-NoTinybots {
  param([string]$Label = "test")
  $deadline = (Get-Date).AddSeconds(45)
  while ((Get-Process -Name tinybots -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
  }
  if (Get-Process -Name tinybots -ErrorAction SilentlyContinue) {
    throw "tinybots was still running after the $Label updater test"
  }
}

function Invoke-Installer {
  param(
    [Parameter(Mandatory = $true)][string[]]$Arguments,
    [Parameter(Mandatory = $true)][string]$Label
  )
  $process = Start-Process -FilePath $Installer -ArgumentList $Arguments -PassThru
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
}

function Assert-SelfCheckReport {
  param(
    [Parameter(Mandatory = $true)][string]$Report,
    [Parameter(Mandatory = $true)][string]$Label
  )
  $deadline = (Get-Date).AddSeconds(60)
  while (-not (Test-Path $Report) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
  }
  if (-not (Test-Path $Report)) {
    throw "the $Label updater install did not relaunch tinybots with the forwarded argument $Report"
  }
  $json = Get-Content $Report -Raw | ConvertFrom-Json
  if (-not $json.ok) {
    throw "the relaunched app self-check after the $Label update reported ok=false"
  }
  if ($json.version -ne $Version) {
    throw "the relaunched app after the $Label update reported version $($json.version), expected $Version"
  }
}

function Test-UpdateMode {
  param(
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter(Mandatory = $true)][string]$Label
  )

  Wait-NoTinybots -Label "before $Label"
  $report = Join-Path $reportDir ("tinybots-updater-{0}.json" -f $Label)
  Remove-Item $report -ErrorAction SilentlyContinue
  # This is one argument containing spaces, quoted exactly as Tauri does.
  $quotedReport = '"--self-check-out={0}"' -f $report

  $flags = switch ($Mode) {
    "passive" { @("/P", "/UPDATE", "/R", "/ARGS", $quotedReport) }
    "silent" { @("/S", "/UPDATE", "/R", "/ARGS", $quotedReport) }
    "update-only" { @("/UPDATE", "/R", "/ARGS", $quotedReport) }
    default { throw "unknown updater installer mode: $Mode" }
  }

  Invoke-Installer -Arguments $flags -Label $Label
  Assert-SelfCheckReport -Report $report -Label $Label
  Wait-NoTinybots -Label $Label
  Write-Host "Windows $Label updater flow: installed, relaunched and self-check passed (version $Version)"
}

function Test-QuotedArguments {
  Wait-NoTinybots -Label "before quoted arguments"
  $markerDir = Join-Path $env:RUNNER_TEMP "tinybots updater args with spaces"
  New-Item -ItemType Directory -Force -Path $markerDir | Out-Null
  $marker = Join-Path $markerDir "window ready.json"
  Remove-Item $marker -ErrorAction SilentlyContinue

  $quotedMarker = '"--window-check-out={0}"' -f $marker
  $quotedExtra = '"--extra=two words"'
  $quotedNote = '"--note=three more words"'

  Invoke-Installer -Label "quoted arguments" -Arguments @(
    "/P",
    "/UPDATE",
    "/R",
    "/ARGS",
    $quotedMarker,
    $quotedExtra,
    $quotedNote,
    "--window-check-quit-after=10"
  )

  $deadline = (Get-Date).AddSeconds(30)
  $commandLine = $null
  while ((Get-Date) -lt $deadline) {
    $processes = @(Get-CimInstance Win32_Process -Filter "Name='tinybots.exe'" -ErrorAction SilentlyContinue)
    if ($processes.Count -gt 0) {
      $commandLine = $processes[0].CommandLine
      break
    }
    Start-Sleep -Milliseconds 250
  }
  if (-not $commandLine) {
    throw "the quoted-arguments updater install did not relaunch tinybots"
  }
  if (-not (Test-Path $marker)) {
    $deadline = (Get-Date).AddSeconds(30)
    while (-not (Test-Path $marker) -and (Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds 250
    }
  }
  if (-not (Test-Path $marker)) {
    throw "the relaunched app did not receive the quoted --window-check-out path containing spaces"
  }
  foreach ($expected in @($quotedMarker, $quotedExtra, $quotedNote)) {
    if (-not $commandLine.Contains($expected)) {
      throw "the relaunched command line did not preserve the quoted argument $expected`nActual: $commandLine"
    }
  }
  Wait-NoTinybots -Label "quoted arguments"
  Write-Host "Windows quoted-arguments updater flow: all three quoted arguments reached tinybots exactly"
}

function Test-NoRelaunchWithoutRestartFlag {
  Wait-NoTinybots -Label "before no-/R"
  $report = Join-Path $reportDir "tinybots-updater-no-r.json"
  Remove-Item $report -ErrorAction SilentlyContinue
  $quotedReport = '"--self-check-out={0}"' -f $report

  Invoke-Installer -Label "no /R" -Arguments @("/P", "/UPDATE", "/ARGS", $quotedReport)
  Start-Sleep -Seconds 3
  if (Test-Path $report) {
    throw "the installer relaunched tinybots even though /R was not passed"
  }
  if (Get-Process -Name tinybots -ErrorAction SilentlyContinue) {
    throw "tinybots was running after an update without /R"
  }
  Write-Host "Windows updater flow without /R: installed without relaunching tinybots"
}

Test-UpdateMode -Mode "passive" -Label "passive"
Test-UpdateMode -Mode "silent" -Label "silent"
Test-UpdateMode -Mode "update-only" -Label "update-only"
Test-QuotedArguments
Test-NoRelaunchWithoutRestartFlag
