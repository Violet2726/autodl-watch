$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression.FileSystem
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$root = (Get-Location).Path
$release = New-Item -ItemType Directory -Path 'release' -Force
if ($release.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected release link' }

function Get-ArchiveDigest([string]$path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($path)
        try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
        finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}

function Write-VerifiedArchive([string]$base, [string[]]$names, [string]$kind) {
    $file = Join-Path $stage "AutoDL-Watch-$kind.zip"
    $zip = [IO.Compression.ZipFile]::Open($file, 'Create')
    try {
        foreach ($name in ($names | Sort-Object)) {
            $src = Get-Item -Force -LiteralPath (Join-Path $base $name)
            if ($src.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link $name" }
            $entry = $zip.CreateEntry($name.Replace('\','/'))
            $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
            $output = $entry.Open()
            try {
                $inputStream = $src.OpenRead()
                try { $inputStream.CopyTo($output) } finally { $inputStream.Dispose() }
            } finally { $output.Dispose() }
        }
    } finally { $zip.Dispose() }

    $extracted = Join-Path $stage $kind
    [IO.Compression.ZipFile]::ExtractToDirectory($file, $extracted)
    if (@(Get-ChildItem -File -Recurse -Force -LiteralPath $extracted).Count -ne $names.Count) { throw 'Wrong ZIP file count' }
    foreach ($name in $names) {
        $original = Get-ArchiveDigest (Join-Path $base $name)
        $copy = Get-ArchiveDigest (Join-Path $extracted $name)
        if ($original -ne $copy) { throw "Archive mismatch $name" }
    }
    Write-Host "$kind - $($names.Count) files verified"
}

$files = @('.gitattributes','.gitignore','manifest.json','package.json','package-lock.json','tsconfig.json','README.md','LICENSE',
           'install.cmd','build.cmd','test.cmd','release.cmd')
foreach ($dir in @('src','tests','scripts','docs')) {
    foreach ($item in Get-ChildItem -LiteralPath $dir -File -Recurse -Force) {
        $name = $item.FullName.Substring($root.Length + 1)
        if ($name -notmatch '^(src\\(?:[\w\\-]+\.(?:ts|css|html)|(?:icon|github)\.svg|icon(?:16|32|48|128)\.png)|tests\\(fixture|[\w-]+\.test)\.ts|scripts\\[\w-]+\.(mjs|ps1)|docs\\(?:[\w-]+\.md|preview\.png))$') {
            throw "Review unexpected source file $name"
        }
        $files += $name
    }
}
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = Join-Path $temp ('autodl-release-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    Write-VerifiedArchive (Join-Path $root 'dist') @(Get-ChildItem -LiteralPath 'dist' -File -Name) 'edge'
    Write-VerifiedArchive $root $files 'source'
    node.exe scripts/edge-smoke.mjs $stage
    if ($LASTEXITCODE -ne 0) { throw 'Edge smoke test failed' }
    node.exe --import tsx scripts/edge-check.mjs (Join-Path $stage 'edge') 3 --order
    if ($LASTEXITCODE -ne 0) { throw 'Edge workflow test failed' }
    foreach ($file in Get-ChildItem -LiteralPath $stage -File -Filter '*.zip') {
        Copy-Item -LiteralPath $file.FullName -Destination $release.FullName -Force
        $dest = Join-Path $release.FullName $file.Name
        if ((Get-ArchiveDigest $file.FullName) -ne (Get-ArchiveDigest $dest)) { throw 'Published archive mismatch' }
        Write-Host $dest (Get-ArchiveDigest $dest)
    }
} finally {
    $target = Get-Item -LiteralPath $stage
    if ($target.Parent.FullName -eq $temp.TrimEnd('\') -and $target.Name -match '^autodl-release-[a-f0-9]{32}$' -and
        !($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $target.FullName -Recurse -Force
    }
}
