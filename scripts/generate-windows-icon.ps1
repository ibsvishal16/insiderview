Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$outputDirectory = Join-Path $projectRoot 'build'
$icoOutputPath = Join-Path $outputDirectory 'icon.ico'
$pngOutputPath = Join-Path $outputDirectory 'icon.png'
[System.IO.Directory]::CreateDirectory($outputDirectory) | Out-Null

function New-RoundedRectPath {
    param(
        [float]$X,
        [float]$Y,
        [float]$Width,
        [float]$Height,
        [float]$Radius
    )
    $d = $Radius * 2.0
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($X, $Y, $d, $d, 180, 90)
    $path.AddArc($X + $Width - $d, $Y, $d, $d, 270, 90)
    $path.AddArc($X + $Width - $d, $Y + $Height - $d, $d, $d, 0, 90)
    $path.AddArc($X, $Y + $Height - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function Render-InsiderviewIconBitmap {
    param(
        [int]$TargetSize
    )

    # Render at 4x supersampled resolution (min 512px) for ultra-clean anti-aliased edges and strokes
    $renderSize = [Math]::Max(512, $TargetSize * 4)
    $scale = $renderSize / 512.0

    $hiRes = New-Object System.Drawing.Bitmap($renderSize, $renderSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($hiRes)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.Clear([System.Drawing.Color]::FromArgb(0, 0, 0, 0))

    # Slight inset margin so anti-aliased squircle corners never clip at tile boundaries
    $pad = 12.0 * $scale
    $boxSize = $renderSize - ($pad * 2.0)
    $radius = 112.0 * $scale

    $bgPath = New-RoundedRectPath -X $pad -Y $pad -Width $boxSize -Height $boxSize -Radius $radius

    # Official Insiderview royal-blue diagonal gradient (matches public/icon.svg: #2962FF -> #1D4ED8)
    $gradStart = New-Object System.Drawing.PointF([float]$pad, [float]$pad)
    $gradEnd = New-Object System.Drawing.PointF([float]($pad + $boxSize), [float]($pad + $boxSize))
    $gradColor1 = [System.Drawing.Color]::FromArgb(255, 41, 98, 255)
    $gradColor2 = [System.Drawing.Color]::FromArgb(255, 29, 78, 216)
    $gradBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($gradStart, $gradEnd, $gradColor1, $gradColor2)
    $g.FillPath($gradBrush, $bgPath)

    # Subtle top-left specular highlight & crisp rim for dark/light Windows desktops
    $rimInset = $pad + (2.5 * $scale)
    $rimSize = $boxSize - (5.0 * $scale)
    $rimRadius = [Math]::Max(2.0, $radius - (2.5 * $scale))
    $rimPath = New-RoundedRectPath -X $rimInset -Y $rimInset -Width $rimSize -Height $rimSize -Radius $rimRadius
    $rimStart = New-Object System.Drawing.PointF([float]$rimInset, [float]$rimInset)
    $rimEnd = New-Object System.Drawing.PointF([float]($rimInset + $rimSize), [float]($rimInset + $rimSize))
    $rimColor1 = [System.Drawing.Color]::FromArgb(65, 255, 255, 255)
    $rimColor2 = [System.Drawing.Color]::FromArgb(18, 255, 255, 255)
    $rimBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rimStart, $rimEnd, $rimColor1, $rimColor2)
    $rimPen = New-Object System.Drawing.Pen($rimBrush, [float](5.0 * $scale))
    $g.DrawPath($rimPen, $rimPath)

    # Official Insiderview pulse waveform matching public/icon.svg:
    # M92 276 h74 l48-136 l82 232 l54-142 l36 46 h34
    $rawPoints = @(
        @(92.0, 276.0),
        @(166.0, 276.0),
        @(214.0, 140.0),
        @(296.0, 372.0),
        @(350.0, 230.0),
        @(386.0, 276.0),
        @(420.0, 276.0)
    )

    # Slightly thicken stroke on very small icons (16px/24px/32px) so pulse line stays razor-sharp in Taskbar/Explorer
    $baseStroke = if ($TargetSize -le 16) { 52.0 } elseif ($TargetSize -le 24) { 46.0 } elseif ($TargetSize -le 32) { 42.0 } else { 38.0 }
    $strokeWidth = [float]($baseStroke * $scale)

    $shadowPoints = New-Object 'System.Drawing.PointF[]' $rawPoints.Count
    $pulsePoints = New-Object 'System.Drawing.PointF[]' $rawPoints.Count
    for ($i = 0; $i -lt $rawPoints.Count; $i++) {
        $px = [float]($rawPoints[$i][0] * $scale)
        $py = [float]($rawPoints[$i][1] * $scale)
        $pulsePoints[$i] = New-Object System.Drawing.PointF($px, $py)
        $shadowPoints[$i] = New-Object System.Drawing.PointF($px, [float]($py + (6.0 * $scale)))
    }

    if ($TargetSize -ge 32) {
        $shadowPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(42, 10, 24, 72), $strokeWidth)
        $shadowPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $shadowPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $shadowPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
        $g.DrawLines($shadowPen, $shadowPoints)
        $shadowPen.Dispose()
    }

    $pulsePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 255, 255, 255), $strokeWidth)
    $pulsePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pulsePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pulsePen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawLines($pulsePen, $pulsePoints)

    $pulsePen.Dispose()
    $rimPen.Dispose()
    $rimBrush.Dispose()
    $rimPath.Dispose()
    $gradBrush.Dispose()
    $bgPath.Dispose()
    $g.Dispose()

    if ($renderSize -eq $TargetSize) {
        return $hiRes
    }

    $final = New-Object System.Drawing.Bitmap($TargetSize, $TargetSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $resampler = [System.Drawing.Graphics]::FromImage($final)
    $resampler.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $resampler.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $resampler.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $resampler.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $resampler.Clear([System.Drawing.Color]::FromArgb(0, 0, 0, 0))
    $resampler.DrawImage($hiRes, 0, 0, $TargetSize, $TargetSize)
    $resampler.Dispose()
    $hiRes.Dispose()
    return $final
}

# 1. Save high-res 512x512 PNG for Electron / tooling
$png512 = Render-InsiderviewIconBitmap -TargetSize 512
$png512.Save($pngOutputPath, [System.Drawing.Imaging.ImageFormat]::Png)
$png512.Dispose()

# 2. Pack multi-resolution 32bpp ARGB ICO (100% compatible with NSIS, rcedit, Electron & Windows 10/11)
$images = New-Object System.Collections.Generic.List[byte[]]
$sizes = @(256, 128, 64, 48, 32, 24, 16)
foreach ($iconSize in $sizes) {
    $bitmap = Render-InsiderviewIconBitmap -TargetSize $iconSize

    $pixelBytes = New-Object byte[] ($iconSize * $iconSize * 4)
    $maskStride = [int]([Math]::Ceiling($iconSize / 32.0) * 4)
    $andMask = New-Object byte[] ($maskStride * $iconSize)

    $offset = 0
    for ($y = $iconSize - 1; $y -ge 0; $y--) {
        $maskRow = ($iconSize - 1 - $y) * $maskStride
        for ($x = 0; $x -lt $iconSize; $x++) {
            $pixel = $bitmap.GetPixel($x, $y)
            $pixelBytes[$offset++] = $pixel.B
            $pixelBytes[$offset++] = $pixel.G
            $pixelBytes[$offset++] = $pixel.R
            $pixelBytes[$offset++] = $pixel.A
            if ($pixel.A -lt 128) {
                $byteIdx = $maskRow + [int][Math]::Floor($x / 8)
                $bitIdx = 7 - ($x % 8)
                $andMask[$byteIdx] = $andMask[$byteIdx] -bor (1 -shl $bitIdx)
            }
        }
    }

    $dibHeader = New-Object byte[] 40
    [BitConverter]::GetBytes([int]40).CopyTo($dibHeader, 0)
    [BitConverter]::GetBytes([int]$iconSize).CopyTo($dibHeader, 4)
    [BitConverter]::GetBytes([int]($iconSize * 2)).CopyTo($dibHeader, 8)
    [BitConverter]::GetBytes([Int16]1).CopyTo($dibHeader, 12)
    [BitConverter]::GetBytes([Int16]32).CopyTo($dibHeader, 14)
    [BitConverter]::GetBytes([int]0).CopyTo($dibHeader, 16)
    [BitConverter]::GetBytes([int]($pixelBytes.Length + $andMask.Length)).CopyTo($dibHeader, 20)

    $payload = New-Object byte[] ($dibHeader.Length + $pixelBytes.Length + $andMask.Length)
    [Buffer]::BlockCopy($dibHeader, 0, $payload, 0, $dibHeader.Length)
    [Buffer]::BlockCopy($pixelBytes, 0, $payload, $dibHeader.Length, $pixelBytes.Length)
    [Buffer]::BlockCopy($andMask, 0, $payload, $dibHeader.Length + $pixelBytes.Length, $andMask.Length)
    $images.Add($payload)
    $bitmap.Dispose()
}

$stream = [System.IO.File]::Create($icoOutputPath)
$writer = New-Object System.IO.BinaryWriter($stream)
$writer.Write([UInt16]0)
$writer.Write([UInt16]1)
$writer.Write([UInt16]$sizes.Count)
$imageOffset = 6 + (16 * $sizes.Count)
for ($index = 0; $index -lt $sizes.Count; $index++) {
    $iconSize = $sizes[$index]
    $payload = $images[$index]
    $dimensionByte = if ($iconSize -eq 256) { [byte]0 } else { [byte]$iconSize }
    $writer.Write($dimensionByte)
    $writer.Write($dimensionByte)
    $writer.Write([byte]0)
    $writer.Write([byte]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]32)
    $writer.Write([UInt32]$payload.Length)
    $writer.Write([UInt32]$imageOffset)
    $imageOffset += $payload.Length
}
foreach ($payload in $images) {
    $writer.Write($payload)
}
$writer.Dispose()
$stream.Dispose()

Write-Output "Generated $icoOutputPath and $pngOutputPath"
