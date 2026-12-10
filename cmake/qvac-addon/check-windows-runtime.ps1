param(
    [Parameter(Mandatory = $true)][string]$Directory,
    [Parameter(Mandatory = $true)][string]$References,
    [Parameter(Mandatory = $true)][int]$MsvcVersion
)

$ErrorActionPreference = 'Stop'

function Get-RuntimeVersion([string]$Path) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Missing MSVC runtime DLL: $Path"
    }
    $info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    if ($info.FileMajorPart -eq 0) {
        throw "Missing MSVC runtime file version: $Path"
    }
    return [version]::new($info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart)
}

try {
    # clang-cl reports the emulated MSVC version to CMake (e.g. 1944), not
    # LLVM's version. VC14's corresponding runtime/toolset version is 14.44.
    if ($MsvcVersion -lt 1900 -or $MsvcVersion -ge 2000) {
        throw "Unsupported MSVC version for CRT validation: $MsvcVersion"
    }
    $minimum = [version]::new(14, $MsvcVersion - 1900, 0, 0)
    $foundStl = $false
    foreach ($reference in Get-Content -LiteralPath $References) {
        $name = Split-Path -Leaf $reference
        if ($name -notmatch '^(msvcp|vcruntime|concrt)140\w*\.dll$') {
            continue
        }
        $required = Get-RuntimeVersion $reference
        if ($name -ieq 'msvcp140.dll') {
            $foundStl = $true
            if ($required -lt $minimum) {
                throw "Selected MSVC redistributable $required is older than compiler toolset $minimum. Update MSVC_REDIST_DIR."
            }
        }
        $packaged = Join-Path $Directory $name
        $actual = Get-RuntimeVersion $packaged
        if ($actual -lt $required) {
            throw "Packaged $name $actual is older than the build toolset's redistributable $required. Rebuild/release the runtime owner with updated CRT DLLs and raise the consumer's Fabric dependency floor, or use a compatible toolset."
        }
    }
    if (!$foundStl) {
        throw 'Selected redistributables do not include msvcp140.dll.'
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
