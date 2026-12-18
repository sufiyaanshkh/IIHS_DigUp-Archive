# Optional Windows host helper: safely unlink <ArchiveRoot>\network-drives\<Name>
# and disconnect its SMB session WITHOUT modifying or deleting any files on the remote drive.
param(
    [Parameter(Mandatory = $true)]
    [string]$Name,

    [Parameter(Mandatory = $true)]
    [string]$ArchiveRoot,

    [string]$SharePath = ""
)

$ErrorActionPreference = "Stop"

if ($Name -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$') {
    Write-Error "Invalid -Name '$Name'. Use 1-64 letters, digits, dots, hyphens, or underscores."
    exit 1
}

if (-not (Test-Path -LiteralPath $ArchiveRoot -PathType Container)) {
    Write-Error "ArchiveRoot directory does not exist: $ArchiveRoot"
    exit 1
}

$NormalizedShare = ""
if ($SharePath) {
    $NormalizedShare = $SharePath.Trim().TrimEnd('\')
    if ($NormalizedShare -notmatch '^\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._ ()-]+(\\[A-Za-z0-9._ ()-]+)*$') {
        Write-Error "Invalid SMB UNC path '$SharePath'. Expected format: \\<laptop-ip-or-tailscale>\<share>"
        exit 1
    }
    if (($NormalizedShare -split '\\') -contains '..') {
        Write-Error "SMB path must not contain '..' segments."
        exit 1
    }
}

$ResolvedRoot = (Resolve-Path -LiteralPath $ArchiveRoot).Path.TrimEnd('\')
$MountBase = Join-Path $ResolvedRoot "network-drives"
$LinkPath = Join-Path $MountBase $Name

# Use Get-Item -Force so dangling symlinks (e.g. after a laptop already disconnected) are still detected.
$Item = Get-Item -LiteralPath $LinkPath -Force -ErrorAction SilentlyContinue
$TargetShare = $NormalizedShare

if ($null -ne $Item) {
    $IsSymlink = (($Item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) -and ($Item.LinkType -eq "SymbolicLink")
    if (-not $IsSymlink) {
        Write-Error "Refusing to remove '$LinkPath': it is NOT a symbolic link. No files were modified."
        exit 1
    }

    if (-not $TargetShare -and $Item.Target) {
        $RawTarget = $Item.Target
        if ($RawTarget -is [System.Array]) {
            $RawTarget = $RawTarget[0]
        }
        $Candidate = ([string]$RawTarget).Trim().TrimEnd('\')
        if ($Candidate -match '^\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._ ()-]+(\\[A-Za-z0-9._ ()-]+)*$') {
            $TargetShare = $Candidate
        }
    }

    Write-Host "[1/2] Removing symbolic link '$LinkPath' (non-recursive; remote files are untouched)..."
    # Directory::Delete with recursive=$false removes ONLY the symlink reparse point itself.
    [System.IO.Directory]::Delete($LinkPath, $false)
} else {
    Write-Host "[1/2] Symbolic link '$LinkPath' is already absent."
}

if ($TargetShare) {
    Write-Host "[2/2] Disconnecting SMB session '$TargetShare'..."
    $PreviousPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $NetOutput = (& net.exe use $TargetShare /delete /y 2>&1 | Out-String).Trim()
    $NetCode = $LASTEXITCODE
    $ErrorActionPreference = $PreviousPref

    if ($NetCode -eq 0) {
        Write-Host "      Disconnected SMB session cleanly."
    } else {
        Write-Host "      SMB session may already be closed (net use exit code $NetCode): $NetOutput"
    }
} else {
    Write-Host "[2/2] No SMB share path found to disconnect (pass -SharePath \\<host>\<share> if an SMB session remains open)."
}

Write-Host ""
Write-Host "Unmount complete. No files on the remote drive were modified or deleted."
