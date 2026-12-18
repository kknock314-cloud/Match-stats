$ErrorActionPreference = "Stop"
$OutDir = Join-Path (Split-Path $PSScriptRoot -Parent) "vendor\tesseract"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$TessVer = "5.1.1"
$CoreVer = "5.1.0"
$Files = @(
    @{ Url = "https://cdn.jsdelivr.net/npm/tesseract.js@$TessVer/dist/tesseract.min.js"; Out = "tesseract.min.js" },
    @{ Url = "https://cdn.jsdelivr.net/npm/tesseract.js@$TessVer/dist/worker.min.js"; Out = "worker.min.js" },
    @{ Url = "https://cdn.jsdelivr.net/npm/tesseract.js-core@$CoreVer/tesseract-core.wasm.js"; Out = "tesseract-core.wasm.js" },
    @{ Url = "https://cdn.jsdelivr.net/npm/tesseract.js-core@$CoreVer/tesseract-core-simd.wasm.js"; Out = "tesseract-core-simd.wasm.js" },
    @{ Url = "https://cdn.jsdelivr.net/npm/tesseract.js-core@$CoreVer/tesseract-core-lstm.wasm.js"; Out = "tesseract-core-lstm.wasm.js" },
    @{ Url = "https://cdn.jsdelivr.net/npm/tesseract.js-core@$CoreVer/tesseract-core-simd-lstm.wasm.js"; Out = "tesseract-core-simd-lstm.wasm.js" },
    @{ Url = "https://tessdata.projectnaptha.com/4.0.0_fast/eng.traineddata.gz"; Out = "eng.traineddata.gz" }
)

foreach ($f in $Files) {
    Write-Host "Downloading $($f.Out)..."
    Invoke-WebRequest -Uri $f.Url -OutFile (Join-Path $OutDir $f.Out)
}
Write-Host "All 100% offline OCR assets downloaded to $OutDir"
