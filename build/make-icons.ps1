# Regenerates build/assets/icon.ico and the PNG tiles from code (no design tools needed).
# Run once after changing colors:  powershell -ExecutionPolicy Bypass -File build/make-icons.ps1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assets = Join-Path $PSScriptRoot 'assets'
New-Item -ItemType Directory -Force $assets | Out-Null

function New-IconBitmap([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::Transparent)

    $r = [single]($size * 0.22)
    $s = [single]($size - 1)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $r, $r, 180, 90)
    $path.AddArc($s - $r, 0, $r, $r, 270, 90)
    $path.AddArc($s - $r, $s - $r, $r, $r, 0, 90)
    $path.AddArc(0, $s - $r, $r, $r, 90, 90)
    $path.CloseFigure()

    # Graphite tile, two off-white pane outlines, amber where they overlap (the "glass")
    $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 28, 27, 25))
    $g.FillPath($bg, $path)
    $amber = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 165, 133, 242))
    $ink = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 232, 228, 220)), ([single][Math]::Max(1.2, $size * 0.055))
    $ink.LineJoin = 'Miter'
    $a = New-Object System.Drawing.RectangleF ($size * 0.21), ($size * 0.21), ($size * 0.38), ($size * 0.46)
    $b = New-Object System.Drawing.RectangleF ($size * 0.41), ($size * 0.33), ($size * 0.38), ($size * 0.46)
    $ov = [System.Drawing.RectangleF]::Intersect($a, $b)
    $g.FillRectangle($amber, $ov)
    $g.DrawRectangle($ink, $a.X, $a.Y, $a.Width, $a.Height)
    $g.DrawRectangle($ink, $b.X, $b.Y, $b.Width, $b.Height)

    $g.Dispose()
    return $bmp
}

$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = @()
foreach ($sz in $sizes) {
    $bmp = New-IconBitmap $sz
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngs += , $ms.ToArray()
    $bmp.Dispose()
}

# Pack PNGs into a multi-resolution .ico (PNG-in-ICO, supported since Windows Vista)
$ico = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $ico
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]; $dim = if ($sz -ge 256) { 0 } else { $sz }
    $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([UInt16]1); $w.Write([UInt16]32)
    $w.Write([UInt32]$pngs[$i].Length); $w.Write([UInt32]$offset)
    $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $w.Write($p) }
$w.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $assets 'icon.ico'), $ico.ToArray())

foreach ($tile in 70, 150, 512) {
    $bmp = New-IconBitmap $tile
    $bmp.Save((Join-Path $assets "icon_$tile.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}
Write-Host "Icons written to $assets"
