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
        [Array]::Sort($names, [StringComparer]::Ordinal)
        foreach ($name in $names) {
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

$files = @(
    '.gitattributes','.gitignore','.github\workflows\verify.yml','manifest.json','package.json','package-lock.json',
    'tsconfig.json','README.md','LICENSE','install.cmd','build.cmd','test.cmd','release.cmd'
)
$include = [ordered]@{
    'src' = 'audio.ts authorization.ts catalog.ts domain.ts filters.ts protocol.ts workflow.ts github.svg icon.svg icon16.png icon32.png icon48.png icon128.png'
    'src\background' = 'browser.ts email.ts index.ts notify.ts updates.ts'
    'src\content' = 'actions.ts catalog.ts confirmation.ts dom.ts index.ts mini.ts watch.ts'
    'src\panel' = 'index.ts panel.css panel.html sync.ts'
    'tests' = 'catalog.test.ts confirmation.test.ts fixture.ts navigation.test.ts panel.test.ts safety.test.ts watch.test.ts worker.test.ts workflow.test.ts'
    'scripts' = 'build.mjs edge-check.mjs edge-email.mjs edge-mini.mjs edge-order.mjs edge-ui.mjs edge-upgrade.mjs edge-updates.mjs edge-lab.mjs edge-smoke.mjs measure.mjs release.ps1 report.mjs sample.py trace.py verify.mjs'
    'docs' = 'architecture.md audit.md maintenance.md metrics.md preview.png preview-dark.png preview-order.png preview-narrow.png preview-update.png preview-mini.png preview-folded.png research.md samples.json.gz test-report.md user-guide.md'
}
foreach ($dir in $include.Keys) {
    $expected = $include[$dir].Split(' ')
    if ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link $dir" }
    foreach ($item in Get-ChildItem -LiteralPath $dir -Force) {
        $name = Join-Path $dir $item.Name
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link $name" }
        if ($item.PSIsContainer -and $include.Contains($name)) { continue }
        if ($item.PSIsContainer -or $expected -cnotcontains $item.Name) { throw "Review unexpected source file $name" }
    }
    foreach ($name in $expected) { $files += Join-Path $dir $name }
}
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = Join-Path $temp ('autodl-release-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    Write-VerifiedArchive (Join-Path $root 'dist') @(Get-ChildItem -LiteralPath 'dist' -File -Name) 'edge'
    Write-VerifiedArchive $root $files 'source'
    node.exe scripts/edge-smoke.mjs $stage
    if ($LASTEXITCODE -ne 0) { throw 'Edge smoke test failed' }
    node.exe --import tsx scripts/edge-check.mjs (Join-Path $stage 'edge') --refresh
    if ($LASTEXITCODE -ne 0) { throw 'Edge refresh test failed' }
    node.exe --import tsx scripts/edge-check.mjs (Join-Path $stage 'edge') 4 --inventory 10 0.1
    if ($LASTEXITCODE -ne 0) { throw 'Edge stock refresh failed' }
    node.exe --import tsx scripts/edge-check.mjs (Join-Path $stage 'edge') 3 --order 10 --tail
    if ($LASTEXITCODE -ne 0) { throw 'Edge workflow test failed' }
    node.exe --import tsx scripts/edge-check.mjs (Join-Path $stage 'edge') 3 --watch 10 --race
    if ($LASTEXITCODE -ne 0) { throw 'Edge stock loss test failed' }
    node.exe --import tsx scripts/edge-check.mjs (Join-Path $stage 'edge') 4 --lifecycle 50 --discard-now
    if ($LASTEXITCODE -ne 0) { throw 'Edge discarded list recovery failed' }
    foreach ($scenario in @('latefee','latehour')) {
        node.exe --import tsx scripts/measure.mjs (Join-Path $stage 'edge') 10 1 $scenario
        if ($LASTEXITCODE -ne 0) { throw "Edge $scenario test failed" }
    }
    node.exe --import tsx scripts/measure.mjs (Join-Path $stage 'edge') 10 1 latehour --bill
    if ($LASTEXITCODE -ne 0) { throw 'Edge replaced bill with delayed charge failed' }
    node.exe --import tsx scripts/edge-mini.mjs (Join-Path $stage 'edge')
    if ($LASTEXITCODE -ne 0) { throw 'Edge mini window test failed' }
    node.exe --import tsx scripts/edge-order.mjs (Join-Path $stage 'edge') --restore
    if ($LASTEXITCODE -ne 0) { throw 'Edge recovery or dispatch boundary failed' }
    node.exe --import tsx scripts/edge-order.mjs (Join-Path $stage 'edge') --alerts
    if ($LASTEXITCODE -ne 0) { throw 'Edge simulation and stock alert test failed' }
    node.exe --import tsx scripts/edge-order.mjs (Join-Path $stage 'edge')
    if ($LASTEXITCODE -ne 0) { throw 'Edge locked order stock loss test failed' }
    node.exe scripts/edge-updates.mjs (Join-Path $stage 'edge') (Join-Path $stage 'AutoDL-Watch-edge.zip')
    if ($LASTEXITCODE -ne 0) { throw 'Edge update workflow failed' }
    node.exe scripts/edge-email.mjs (Join-Path $stage 'edge')
    if ($LASTEXITCODE -ne 0) { throw 'Edge email validation failed' }
    node.exe --import tsx scripts/edge-ui.mjs (Join-Path $stage 'edge')
    if ($LASTEXITCODE -ne 0) { throw 'Edge panel layout and keyboard checks failed' }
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
