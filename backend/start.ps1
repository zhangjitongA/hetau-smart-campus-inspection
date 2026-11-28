param([int]$Port = 8000)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$pythonExecutable = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $pythonExecutable)) {
    throw '请先建立 .venv 并使用其中的 python 安装 requirements.txt。'
}
if (-not $env:PATROL_API_TOKEN -or $env:PATROL_API_TOKEN.Length -lt 24) {
    throw '请先设置至少 24 字符的 PATROL_API_TOKEN。'
}
& $pythonExecutable -m uvicorn patrol.api:create_app --factory --host 127.0.0.1 --port $Port
