# Installs Circuit on Windows with `irm https://circuit.tako.id/install.ps1 | iex`.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Stop-Install($message) {
    Write-Host "The installer stopped. $message" -ForegroundColor Red
    throw $message
}

$repo = "takodotid/circuit"
$asset = "circuit-windows-x64.exe"
$folder = Join-Path $env:LOCALAPPDATA "Programs\Circuit"
$target = Join-Path $folder "circuit.exe"
$signers = 'circuit-release namespaces="circuit-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBFYvLbjJKwTIciNuNZgVLU0Du53aFUYxuywTEG5zshM'

if (-not [Environment]::Is64BitOperatingSystem) { Stop-Install "Circuit runs only on 64-bit Windows." }

$sshKeygen = (Get-Command ssh-keygen -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $sshKeygen -and (Test-Path "$env:WINDIR\System32\OpenSSH\ssh-keygen.exe")) { $sshKeygen = "$env:WINDIR\System32\OpenSSH\ssh-keygen.exe" }
if (-not $sshKeygen) { Stop-Install "The installer uses ssh-keygen to verify the signature of the release. In Settings > System > Optional features, add OpenSSH Client. Then run the installer again." }

$version = $env:CIRCUIT_VERSION
if (-not $version) {
    try { $tags = Invoke-RestMethod -UseBasicParsing "https://registry.npmjs.org/-/package/@takodotid/circuit/dist-tags" }
    catch { Stop-Install "The installer cannot get the newest version from the npm registry. Make sure that you have an internet connection." }
    $version = $tags.latest
    if (-not $version -or $version.StartsWith("0.")) { $version = $tags.rc }
    if (-not $version) { Stop-Install "The npm registry has no version of Circuit 1." }
}

$installed = ""
if (Test-Path $target) { try { $installed = (& $target --version 2>$null | Where-Object { $_ -match '^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$' } | Select-Object -Last 1) } catch {} }

$interactive = [Environment]::UserInteractive -and -not [Console]::IsInputRedirected

function Ask($question, [bool]$default) {
    if (-not $interactive) { return $default }
    $hint = if ($default) { "Y/n" } else { "y/N" }
    $answer = Read-Host "$question [$hint]"
    if ($answer -match '^(y|yes)$') { return $true }
    if ($answer -match '^(n|no)$') { return $false }
    return $default
}

function Get-Circuit($destination) {
    $work = Join-Path ([IO.Path]::GetTempPath()) ("circuit-" + [Guid]::NewGuid())
    New-Item -ItemType Directory -Force $work | Out-Null
    try {
        $base = "https://github.com/$repo/releases/download/v$version"
        try {
            Invoke-WebRequest -UseBasicParsing "$base/$asset" -OutFile (Join-Path $work $asset)
            Invoke-WebRequest -UseBasicParsing "$base/SHA256SUMS" -OutFile (Join-Path $work "SHA256SUMS")
            Invoke-WebRequest -UseBasicParsing "$base/SHA256SUMS.sshsig" -OutFile (Join-Path $work "SHA256SUMS.sshsig")
        }
        catch { Stop-Install "The installer cannot download Circuit $version." }

        [IO.File]::WriteAllText((Join-Path $work "allowed_signers"), "$signers`n")
        $verify = @("-Y", "verify", "-f", "`"$work\allowed_signers`"", "-I", "circuit-release", "-n", "circuit-release", "-s", "`"$work\SHA256SUMS.sshsig`"")
        $check = Start-Process -FilePath $sshKeygen -ArgumentList $verify -RedirectStandardInput (Join-Path $work "SHA256SUMS") -RedirectStandardOutput (Join-Path $work "verify.out") -RedirectStandardError (Join-Path $work "verify.err") -NoNewWindow -Wait -PassThru
        if ($check.ExitCode -ne 0) { Stop-Install "The release key of Circuit did not sign the SHA256SUMS file of this release." }

        $line = Get-Content (Join-Path $work "SHA256SUMS") | Where-Object { $_ -match " $([regex]::Escape($asset))$" } | Select-Object -First 1
        $expected = if ($line) { ($line -split "\s+")[0] } else { "" }
        $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $work $asset)).Hash.ToLower()
        if (-not $expected -or $expected -ne $actual) { Stop-Install "The checksum of $asset does not agree with the SHA256SUMS file of this release." }

        New-Item -ItemType Directory -Force (Split-Path $destination) | Out-Null
        if (Test-Path $destination) {
            Remove-Item -Force "$destination.old" -ErrorAction SilentlyContinue
            Rename-Item $destination ((Split-Path $destination -Leaf) + ".old")
        }
        Move-Item (Join-Path $work $asset) $destination
    }
    finally {
        Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
    }
}

if (-not $installed -and -not (Test-Path "circuit.ts") -and $env:CIRCUIT_NO_SETUP -ne "1" -and $interactive) {
    if (-not (Ask "Do you want to install Circuit as an app? If you select no, the installer puts it in one new project, and Bun runs it." $true)) {
        $once = Join-Path ([IO.Path]::GetTempPath()) ("circuit-once-" + [Guid]::NewGuid() + "\circuit.exe")
        Get-Circuit $once
        & $once new --full
        Remove-Item -Recurse -Force (Split-Path $once) -ErrorAction SilentlyContinue
        return
    }
}

if ($installed -eq $version) {
    Write-Host "Circuit $version is the installed version. The installer did not change it."
}
elseif ($installed) {
    if (Ask "Circuit $installed is installed. Do you want to update the app to $version? Each project keeps its pinned version." $false) {
        Get-Circuit $target
        Write-Host "Circuit $version is installed."
    }
    else {
        Write-Host "The installer did not change Circuit $installed."
        $version = $installed
    }
}
else {
    Write-Host "The installer downloads Circuit $version."
    Get-Circuit $target
}

$key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Circuit"
New-Item -Force $key | Out-Null
Set-ItemProperty $key DisplayName "Circuit"
Set-ItemProperty $key DisplayVersion $version
Set-ItemProperty $key Publisher "Tako"
Set-ItemProperty $key InstallLocation $folder
Set-ItemProperty $key DisplayIcon $target
Set-ItemProperty $key UninstallString "`"$target`" uninstall"
Set-ItemProperty $key NoModify 1 -Type DWord
Set-ItemProperty $key NoRepair 1 -Type DWord

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not (($userPath -split ";") -contains $folder)) {
    [Environment]::SetEnvironmentVariable("Path", (@($userPath, $folder) | Where-Object { $_ }) -join ";", "User")
    Write-Host "The installer added Circuit to your PATH. To run circuit, open a new terminal, and restart VS Code."
}
if (-not (($env:Path -split ";") -contains $folder)) { $env:Path = "$env:Path;$folder" }

if ($env:CIRCUIT_NO_SETUP -eq "1") { return }

if (Test-Path "circuit.ts") { & $target setup }
elseif (Ask "Do you want to make a new project in this folder?" $false) { & $target new }
