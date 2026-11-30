# Doble clic derecho > "Ejecutar con PowerShell", o desde la terminal:  .\Iniciar-AutomatizaPyme.ps1
# Prepara todo la primera vez y deja AutomatizaPyme encendido. Cierra con Ctrl+C.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Falta Node.js. Instala la versión LTS desde https://nodejs.org y vuelve a abrir esta ventana.' -ForegroundColor Red; Read-Host 'Enter para salir'; exit 1 }
if (-not (Test-Path node_modules)) { Write-Host 'Instalando dependencias (solo la primera vez)...'; npm install --no-audit --no-fund }
if (-not (Test-Path .env)) { npm run setup }
$port = 3000
Select-String -Path .env -Pattern '^PORT=(\d+)' -ErrorAction SilentlyContinue | ForEach-Object { $port = $_.Matches[0].Groups[1].Value }
$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.*' } | Select-Object -First 1).IPAddress
Write-Host "En esta computadora: http://localhost:$port" -ForegroundColor Green
if ($ip) { Write-Host "Desde otros dispositivos de tu red: http://${ip}:$port" -ForegroundColor Green }
npm start
