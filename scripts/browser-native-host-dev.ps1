[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("Install", "Remove")]
    [string]$Action,
    [string]$DesktopExe = (Join-Path $PSScriptRoot "..\src-tauri\target\debug\snoop.exe")
)
$ErrorActionPreference = "Stop"

$hostName = "org.feedra.snoop.dev.browser"
$origin = "chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/"
$desktopPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DesktopExe)
if ([IO.Path]::GetFileName($desktopPath) -ine "snoop.exe") {
    throw "DesktopExe must be the development snoop.exe."
}
$desktopDir = [IO.Path]::GetDirectoryName($desktopPath)
$hostPath = Join-Path $desktopDir "snoop-browser-native-host-dev.exe"
$manifestPath = Join-Path $desktopDir "snoop-browser-native-host-dev.json"
$registryPaths = @(
    "Software\Google\Chrome\NativeMessagingHosts\$hostName",
    "Software\Microsoft\Edge\NativeMessagingHosts\$hostName"
)
$registryViews = @([Microsoft.Win32.RegistryView]::Registry32)
if ([Environment]::Is64BitOperatingSystem) {
    $registryViews += [Microsoft.Win32.RegistryView]::Registry64
}

function Test-OwnedDevManifest {
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        return $false
    }
    try {
        $current = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        return ($current.name -ceq $hostName -and
            $current.path -ieq $hostPath -and
            $current.type -ceq "stdio" -and
            @($current.allowed_origins).Count -eq 1 -and
            $current.allowed_origins[0] -ceq $origin)
    } catch {
        return $false
    }
}

if ($Action -eq "Install") {
    if (-not (Test-Path -LiteralPath $desktopPath -PathType Leaf)) {
        throw "Build the development desktop first, or pass its absolute path with -DesktopExe."
    }
    if ((Get-Item -LiteralPath $desktopPath).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Pass the actual desktop executable path instead of a symlink."
    }
    foreach ($path in @($hostPath, $manifestPath)) {
        $existing = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if ($null -ne $existing -and ($existing.PSIsContainer -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw "Expected a regular file or an unused development host path: $path"
        }
    }
    if ((Test-Path -LiteralPath $manifestPath) -and -not (Test-OwnedDevManifest)) {
        throw "An unexpected file already occupies the development host manifest path."
    }
    $crate = Join-Path $PSScriptRoot "..\src-tauri\native-host"
    $target = Join-Path $crate "target"
    $hostMatch = & rustc -vV | Select-String '^host:\s+(\S+)$'
    if ($LASTEXITCODE -ne 0 -or $null -eq $hostMatch) {
        throw "Could not determine the native Rust target."
    }
    $hostTarget = $hostMatch.Matches[0].Groups[1].Value
    & cargo build --locked --manifest-path (Join-Path $crate "Cargo.toml") --target-dir $target --target $hostTarget
    if ($LASTEXITCODE -ne 0) {
        throw "Native host compilation failed."
    }
    Copy-Item -LiteralPath (Join-Path $target "$hostTarget\debug\snoop-browser-native-host.exe") -Destination $hostPath -Force
    $manifest = @{
        name = $hostName
        description = "Snoop development browser bridge"
        path = $hostPath
        type = "stdio"
        allowed_origins = @($origin)
    } | ConvertTo-Json
    [IO.File]::WriteAllText($manifestPath, $manifest, [Text.UTF8Encoding]::new($false))
}

foreach ($view in $registryViews) {
    $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    try {
        foreach ($registryPath in $registryPaths) {
            if ($Action -eq "Install") {
                $key = $root.CreateSubKey($registryPath)
                try {
                    $key.SetValue("", $manifestPath, [Microsoft.Win32.RegistryValueKind]::String)
                } finally {
                    $key.Dispose()
                }
            } else {
                $key = $root.OpenSubKey($registryPath, $true)
                if ($null -eq $key) { continue }
                $empty = $false
                try {
                    if ($key.GetValue("") -ieq $manifestPath) {
                        $key.DeleteValue("", $false)
                        $empty = $key.ValueCount -eq 0 -and $key.SubKeyCount -eq 0
                    }
                } finally {
                    $key.Dispose()
                }
                if ($empty) {
                    $root.DeleteSubKey($registryPath, $false)
                }
            }
        }
    } finally {
        $root.Dispose()
    }
}

if ($Action -eq "Remove" -and (Test-OwnedDevManifest)) {
    if (Test-Path -LiteralPath $hostPath -PathType Leaf) {
        Remove-Item -LiteralPath $hostPath -Force
    }
    Remove-Item -LiteralPath $manifestPath -Force
}
Write-Output "Development native host registration $Action completed."
