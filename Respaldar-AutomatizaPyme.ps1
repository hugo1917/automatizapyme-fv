# Respaldo de la base local. Si AutomatizaPyme está encendido, avisa y no respalda a medias.
# Para programarlo cada noche: Programador de tareas de Windows > acción: powershell -File "ruta\Respaldar-AutomatizaPyme.ps1"
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
npm run backup
if ($LASTEXITCODE -ne 0) { Write-Host 'No se pudo respaldar. Lee el mensaje de arriba.' -ForegroundColor Red; exit 1 }
