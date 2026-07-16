param(
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSCommandPath
$exampleConfig = Join-Path $projectRoot 'config\projects.example.json'
$localConfig = Join-Path $projectRoot 'config\projects.json'

if (-not (Test-Path -LiteralPath $localConfig)) {
    Copy-Item -LiteralPath $exampleConfig -Destination $localConfig
    Write-Host '已创建 config\projects.json，请先填写自己的微信 owner 和项目目录。'
}

if (-not $SkipInstall) {
    Push-Location $projectRoot
    try {
        npm ci
    } finally {
        Pop-Location
    }
}

Write-Host '准备完成。下一步运行 npm run install-hook，然后 npm start。'
