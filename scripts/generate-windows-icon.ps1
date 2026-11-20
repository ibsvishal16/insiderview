Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$outputDirectory = Join-Path $projectRoot 'build'
$outputPath = Join-Path $outputDirectory 'icon.ico'
[System.IO.Directory]::CreateDirectory($outputDirectory) | Out-Null

$size = 256
$source = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics = [System.Drawing.Graphics]::FromImage($source)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.Clear([System.Drawing.Color]::FromArgb(255, 12, 16, 24))

$gridPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(55, 92, 110, 132), 2)
foreach ($position in @(64, 128, 192)) {
    $graphics.DrawLine($gridPen, 30, $position, 226, $position)
}

$upBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 41, 214, 164))
$downBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 100, 112))
$wickPenUp = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 41, 214, 164), 5)
$wickPenDown = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 255, 100, 112), 5)
$candles = @(
    @{ X = 58; High = 92; Low = 202; Open = 151; Close = 118; Up = $true },
    @{ X = 104; High = 72; Low = 184; Open = 116; Close = 151; Up = $false },
    @{ X = 150; High = 80; Low = 210; Open = 164; Close = 112; Up = $true },
    @{ X = 196; High = 42; Low = 164; Open = 118; Close = 76; Up = $true }
)
foreach ($candle in $candles) {
    $brush = if ($candle.Up) { $upBrush } else { $downBrush }
    $wickPen = if ($candle.Up) { $wickPenUp } else { $wickPenDown }
    $graphics.DrawLine($wickPen, $candle.X, $candle.High, $candle.X, $candle.Low)
    $top = [Math]::Min($candle.Open, $candle.Close)
    $height = [Math]::Max(12, [Math]::Abs($candle.Close - $candle.Open))
    $graphics.FillRectangle($brush, $candle.X - 12, $top, 24, $height)
}

$signalPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 104, 190, 255), 8)
$signalPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$signalPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$signalPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
$signalPoints = @(
    (New-Object System.Drawing.Point(34, 154)),
    (New-Object System.Drawing.Point(74, 154)),
    (New-Object System.Drawing.Point(94, 125)),
    (New-Object System.Drawing.Point(116, 180)),
    (New-Object System.Drawing.Point(142, 98)),
    (New-Object System.Drawing.Point(164, 148)),
    (New-Object System.Drawing.Point(188, 112)),
    (New-Object System.Drawing.Point(222, 112))
)
$graphics.DrawLines($signalPen, $signalPoints)

$images = New-Object System.Collections.Generic.List[byte[]]
$sizes = @(256, 48, 32, 16)
foreach ($iconSize in $sizes) {
    $bitmap = New-Object System.Drawing.Bitmap($iconSize, $iconSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $resampler = [System.Drawing.Graphics]::FromImage($bitmap)
    $resampler.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $resampler.DrawImage($source, 0, 0, $iconSize, $iconSize)
    $resampler.Dispose()

    $pixelBytes = New-Object byte[] ($iconSize * $iconSize * 4)
    $offset = 0
    for ($y = $iconSize - 1; $y -ge 0; $y--) {
        for ($x = 0; $x -lt $iconSize; $x++) {
            $pixel = $bitmap.GetPixel($x, $y)
            $pixelBytes[$offset++] = $pixel.B
            $pixelBytes[$offset++] = $pixel.G
            $pixelBytes[$offset++] = $pixel.R
            $pixelBytes[$offset++] = $pixel.A
        }
    }

    $dibHeader = New-Object byte[] 40
    [BitConverter]::GetBytes([int]40).CopyTo($dibHeader, 0)
    [BitConverter]::GetBytes([int]$iconSize).CopyTo($dibHeader, 4)
    [BitConverter]::GetBytes([int]($iconSize * 2)).CopyTo($dibHeader, 8)
    [BitConverter]::GetBytes([Int16]1).CopyTo($dibHeader, 12)
    [BitConverter]::GetBytes([Int16]32).CopyTo($dibHeader, 14)
    [BitConverter]::GetBytes([int]0).CopyTo($dibHeader, 16)
    [BitConverter]::GetBytes([int]$pixelBytes.Length).CopyTo($dibHeader, 20)

    $maskStride = [int]([Math]::Ceiling($iconSize / 32.0) * 4)
    $andMask = New-Object byte[] ($maskStride * $iconSize)
    $payload = New-Object byte[] ($dibHeader.Length + $pixelBytes.Length + $andMask.Length)
    [Buffer]::BlockCopy($dibHeader, 0, $payload, 0, $dibHeader.Length)
    [Buffer]::BlockCopy($pixelBytes, 0, $payload, $dibHeader.Length, $pixelBytes.Length)
    [Buffer]::BlockCopy($andMask, 0, $payload, $dibHeader.Length + $pixelBytes.Length, $andMask.Length)
    $images.Add($payload)
    $bitmap.Dispose()
}

$stream = [System.IO.File]::Create($outputPath)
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

$signalPen.Dispose()
$wickPenUp.Dispose()
$wickPenDown.Dispose()
$upBrush.Dispose()
$downBrush.Dispose()
$gridPen.Dispose()
$graphics.Dispose()
$source.Dispose()
Write-Output "Generated $outputPath"
