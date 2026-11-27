$ErrorActionPreference = "Stop"

# 1. Store all downloaded Ollama models on E:\ drive (120+ GB free!) instead of C:\
# 2. Tune LLAMA_ARG_FIT_TARGET=128 + Flash Attention + Q8_0 KV Cache so qwen2.5vl:3b runs 100% on the 4 GB Quadro T2000 GPU!
$ModelsDir = "E:\AI_ML\ollama-models"
New-Item -ItemType Directory -Force -Path $ModelsDir | Out-Null

[Environment]::SetEnvironmentVariable("OLLAMA_MODELS", $ModelsDir, "User")
[Environment]::SetEnvironmentVariable("OLLAMA_HOST", "0.0.0.0:11434", "User")
[Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", "*", "User")
[Environment]::SetEnvironmentVariable("LLAMA_ARG_FIT_TARGET", "128", "User")
[Environment]::SetEnvironmentVariable("OLLAMA_FLASH_ATTENTION", "1", "User")
[Environment]::SetEnvironmentVariable("OLLAMA_KV_CACHE_TYPE", "q8_0", "User")

$env:OLLAMA_MODELS = $ModelsDir
$env:OLLAMA_HOST = "0.0.0.0:11434"
$env:OLLAMA_ORIGINS = "*"
$env:LLAMA_ARG_FIT_TARGET = "128"
$env:OLLAMA_FLASH_ATTENTION = "1"
$env:OLLAMA_KV_CACHE_TYPE = "q8_0"

Write-Host "Configured Ollama (100% GPU mode on E: drive) -> $ModelsDir" -ForegroundColor Green
Write-Host "Local Wi-Fi endpoint for your Samsung Tab -> http://192.168.1.92:11434" -ForegroundColor Cyan

$OllamaExe = "E:\Programs\Ollama\ollama.exe"
if (-not (Test-Path $OllamaExe)) {
    Write-Host "Ollama not found at $OllamaExe" -ForegroundColor Red
    exit 1
}

Write-Host "`nStarting Ollama server exposed to home Wi-Fi (0.0.0.0:11434)..." -ForegroundColor Cyan
& $OllamaExe serve
