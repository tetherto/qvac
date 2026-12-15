param(
    [string]$EnvironmentFile = $env:GITHUB_ENV,
    [string]$PolicyFile = (Join-Path $PSScriptRoot 'windows.json')
)
$ErrorActionPreference = 'Stop'

# Select installed Microsoft binaries; never install or silently upgrade them.
# Locally: powershell -File windows.ps1 -EnvironmentFile pinned.env, then run
# commands through scripts/ci/msvc-env.mjs with QVAC_MSVC_ENV_FILE=pinned.env.
$policy = Get-Content -LiteralPath $PolicyFile -Raw | ConvertFrom-Json
$toolset = [version]$policy.toolset
$crt = [version]$policy.crt
if ($toolset.Major -ne 14 -or $toolset.Minor -ge 50) {
    throw 'The Windows toolset pin must remain compatible with CUDA 13.0 (MSVC 14.x below 14.50).'
}
if ([string]::IsNullOrWhiteSpace($EnvironmentFile)) {
    throw 'Pass -EnvironmentFile when running outside GitHub Actions; load that file with scripts/ci/msvc-env.mjs.'
}
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$installations = & $vswhere -all -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0) { throw 'vswhere failed to enumerate Visual Studio installations.' }

$selected = $null
foreach ($installation in ($installations | Sort-Object)) {
    $compiler = Join-Path $installation "VC/Tools/MSVC/$toolset/bin/Hostx64/x64/cl.exe"
    if (-not (Test-Path -LiteralPath $compiler)) { continue }
    $redistRoot = Join-Path $installation 'VC/Redist/MSVC'
    if (-not (Test-Path -LiteralPath $redistRoot)) { continue }
    foreach ($redist in (Get-ChildItem $redistRoot -Directory | Sort-Object FullName)) {
        $stl = Join-Path $redist.FullName 'x64/Microsoft.VC143.CRT/msvcp140.dll'
        if (-not (Test-Path -LiteralPath $stl)) { continue }
        $info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($stl)
        $version = [version]::new($info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart)
        if ($version -eq $crt) {
            $selected = @{ Installation = $installation; Redist = $redist.FullName }
            break
        }
    }
    if ($selected) { break }
}
if (-not $selected) {
    throw "Install the pinned MSVC toolset $toolset and VC143 CRT $crt on this runner, or update windows.json in a coordinated toolchain PR. No fallback to another installed version is allowed."
}

$vcvars = Join-Path $selected.Installation 'VC/Auxiliary/Build/vcvars64.bat'
$environment = & cmd.exe /s /c "`"$vcvars`" -vcvars_ver=$toolset >nul && set"
if ($LASTEXITCODE -ne 0) { throw "Could not activate MSVC $toolset." }
$values = @{}
foreach ($line in $environment) {
    $at = $line.IndexOf('=')
    if ($at -gt 0) { $values[$line.Substring(0, $at)] = $line.Substring($at + 1) }
}
if (-not $values['VCToolsVersion'] -or $values['VCToolsVersion'].TrimEnd('\') -ne $policy.toolset) {
    throw "vcvars selected $($values['VCToolsVersion']) instead of the pinned $toolset."
}
$names = @('INCLUDE', 'LIB', 'LIBPATH', 'PATH', 'UCRTVersion', 'UniversalCRTSdkDir',
    'VCINSTALLDIR', 'VCToolsInstallDir', 'VCToolsVersion', 'VSINSTALLDIR',
    'VisualStudioVersion', 'WindowsSdkDir', 'WindowsSDKVersion')
$output = @()
foreach ($name in $names) {
    if (-not $values[$name]) { throw "vcvars did not provide $name." }
    $output += "$name=$($values[$name])"
}
$output += "QVAC_MSVC_INSTALLATION=$($selected.Installation)"
$output += "QVAC_MSVC_VERSION=$toolset"
$output += "QVAC_MSVC_REDIST_DIR=$($selected.Redist)"
$output += "QVAC_MSVC_CRT_VERSION=$crt"
$keep = @($env:VCPKG_KEEP_ENV_VARS -split ';') + $names + @(
    'QVAC_MSVC_INSTALLATION', 'QVAC_MSVC_VERSION', 'QVAC_MSVC_REDIST_DIR', 'QVAC_MSVC_CRT_VERSION')
$output += "VCPKG_KEEP_ENV_VARS=$(($keep | Where-Object { $_ } | Select-Object -Unique) -join ';')"
# Write only after the complete selection succeeds. UTF-8 without BOM also works with GitHub's environment reader.
[System.IO.File]::AppendAllText($EnvironmentFile, ($output -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
Write-Host "Pinned Windows toolchain: MSVC $toolset; CRT $crt from $($selected.Redist)"
