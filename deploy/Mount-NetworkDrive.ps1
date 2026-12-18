# Optional Windows host helper: mount a team member's SMB-shared external drive
# into <ArchiveRoot>\network-drives\<Name> so it can be indexed from the browser.
#
# SAFETY:
#   - Share the external drive READ-ONLY on the remote laptop whenever possible.
#   - Always unmount with deploy\Unmount-NetworkDrive.ps1 before disconnecting the drive.
#   - NEVER delete <ArchiveRoot>\network-drives\<Name> with Remove-Item -Recurse or File Explorer.
param(
    [Parameter(Mandatory = $true)]
    [string]$SharePath,

    [Parameter(Mandatory = $true)]
    [string]$Name,

    [Parameter(Mandatory = $true)]
    [string]$ArchiveRoot,

    [string]$Username = ""
)

$ErrorActionPreference = "Stop"

$NormalizedShare = $SharePath.Trim().TrimEnd('\')
if ($NormalizedShare -notmatch '^\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._ ()-]+(\\[A-Za-z0-9._ ()-]+)*$') {
    Write-Error "Invalid SMB UNC path '$SharePath'. Expected format: \\<laptop-ip-or-tailscale>\<share>"
    exit 1
}
if (($NormalizedShare -split '\\') -contains '..') {
    Write-Error "SMB path must not contain '..' segments."
    exit 1
}

if ($Name -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$') {
    Write-Error "Invalid -Name '$Name'. Use 1-64 letters, digits, dots, hyphens, or underscores."
    exit 1
}

if ($Username) {
    if ($Username -notmatch '^[A-Za-z0-9._\\@ -]{1,128}$') {
        Write-Error "Invalid -Username '$Username'. Use 1-128 letters, digits, dots, underscores, backslashes, @, spaces, or hyphens."
        exit 1
    }
}

if (-not (Test-Path -LiteralPath $ArchiveRoot -PathType Container)) {
    Write-Error "ArchiveRoot directory does not exist: $ArchiveRoot"
    exit 1
}

$ResolvedRoot = (Resolve-Path -LiteralPath $ArchiveRoot).Path.TrimEnd('\')
$MountBase = Join-Path $ResolvedRoot "network-drives"
$LinkPath = Join-Path $MountBase $Name

$AlreadyLinkedToShare = $false
$Existing = Get-Item -LiteralPath $LinkPath -Force -ErrorAction SilentlyContinue
if ($null -ne $Existing) {
    $IsSymlink = (($Existing.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) -and ($Existing.LinkType -eq "SymbolicLink")
    if (-not $IsSymlink) {
        Write-Error "Refusing to overwrite existing non-symlink path: $LinkPath. Choose a different -Name."
        exit 1
    }
    $ExistingTarget = $Existing.Target
    if ($ExistingTarget -is [System.Array]) {
        $ExistingTarget = $ExistingTarget[0]
    }
    $NormalizedExisting = [string]$ExistingTarget
    $NormalizedExisting = $NormalizedExisting.Trim().TrimEnd('\')
    if ($NormalizedExisting -ieq $NormalizedShare) {
        $AlreadyLinkedToShare = $true
    } else {
        Write-Error "Link '$LinkPath' already points to '$NormalizedExisting'. Run deploy\Unmount-NetworkDrive.ps1 -Name $Name -ArchiveRoot `"$ResolvedRoot`" first."
        exit 1
    }
}

Write-Host "[1/3] Connecting non-persistent SMB session to $NormalizedShare ..."
if ($Username) {
    Write-Host "      Prompting securely for SMB password for user '$Username'..."
    & net.exe use $NormalizedShare "/user:$Username" "*" "/persistent:no"
} else {
    & net.exe use $NormalizedShare "/persistent:no"
}
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to connect to SMB share '$NormalizedShare' (net use exit code $LASTEXITCODE)."
    exit 1
}

Write-Host "[2/3] Verifying remote share is readable..."
if (-not (Test-Path -LiteralPath $NormalizedShare -PathType Container)) {
    Write-Error "Connected to SMB share, but path is not accessible as a directory: $NormalizedShare"
    exit 1
}

if (-not (Test-Path -LiteralPath $MountBase -PathType Container)) {
    New-Item -ItemType Directory -Path $MountBase -Force | Out-Null
}

if ($AlreadyLinkedToShare) {
    Write-Host "[3/3] Symbolic link already points to $NormalizedShare."
} else {
    Write-Host "[3/3] Creating directory symbolic link at $LinkPath ..."
    try {
        New-Item -ItemType SymbolicLink -Path $LinkPath -Target $NormalizedShare | Out-Null
    } catch {
        Write-Error (
            "Could not create directory symbolic link at '$LinkPath'. " +
            "Run PowerShell as Administrator or enable Windows Developer Mode " +
            "(Settings -> System -> For developers -> Developer Mode), and ensure " +
            "Local-to-Remote symlinks are enabled ('fsutil behavior query SymlinkEvaluation'). " +
            "Details: $($_.Exception.Message)"
        )
        exit 1
    }
}

Write-Host ""
Write-Host "Mounted successfully!"
Write-Host "  Remote share : $NormalizedShare"
Write-Host "  Archive link : $LinkPath"
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Open the IIHS Media Archive web app -> Settings -> Indexing (or wait for auto-index) to index network-drives\$Name."
Write-Host "  2. Before unplugging the external drive or sleeping the remote laptop, ALWAYS unmount safely with:"
Write-Host "     powershell -ExecutionPolicy Bypass -File deploy\Unmount-NetworkDrive.ps1 -Name $Name -ArchiveRoot `"$ResolvedRoot`""
Write-Host ""
Write-Host "WARNING: Never run Remove-Item -Recurse or delete network-drives\$Name in File Explorer while mounted."
