$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDir = Join-Path $projectRoot "data"
$pidPath = Join-Path $dataDir "task-harbor.pid"
$logPath = Join-Path $dataDir "task-harbor.log"
$port = if ($env:TASK_HARBOR_PORT) { $env:TASK_HARBOR_PORT } else { "3000" }
$skipBrowser = $env:TASK_HARBOR_NO_BROWSER -eq "1"

function Test-TaskHarborPort {
  param(
    [string]$Port
  )

  try {
    $client = [System.Net.Sockets.TcpClient]::new("127.0.0.1", [int]$Port)
    $client.Close()
    return $true
  } catch {
    return $false
  }
}

function Get-TaskHarborServerPid {
  param(
    [string]$Port
  )

  $lines = netstat -ano -p TCP | Select-String ":$Port"

  foreach ($line in $lines) {
    if ($line.ToString() -match "LISTENING\s+(\d+)\s*$") {
      return $matches[1]
    }
  }

  return ""
}

function Stop-ExistingTaskHarbor {
  param(
    [string]$PidFile
  )

  if (-not (Test-Path $PidFile)) {
    return
  }

  $savedPidRaw = Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1
  $savedPid = if ($savedPidRaw) { $savedPidRaw.Trim() } else { "" }

  if (-not $savedPid) {
    Remove-Item -LiteralPath $PidFile -ErrorAction SilentlyContinue
    return
  }

  $existing = Get-Process -Id ([int]$savedPid) -ErrorAction SilentlyContinue

  if ($existing) {
    Stop-Process -Id $existing.Id -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 600
  }

  Remove-Item -LiteralPath $PidFile -ErrorAction SilentlyContinue
}

if (-not (Test-Path $dataDir)) {
  New-Item -ItemType Directory -Path $dataDir | Out-Null
}

Stop-ExistingTaskHarbor -PidFile $pidPath

if (Test-TaskHarborPort -Port $port) {
  throw "El puerto $port ya esta en uso por otro proceso. Cierra ese proceso y vuelve a intentar."
}

$nodePath = (Get-Command node -ErrorAction Stop).Source
$serverCommand = "`"$nodePath`" src\\server.js --port=$port > data\\task-harbor.log 2>&1"
$process = Start-Process `
  -FilePath $env:ComSpec `
  -ArgumentList "/c", $serverCommand `
  -WorkingDirectory $projectRoot `
  -WindowStyle Hidden `
  -PassThru

Start-Sleep -Milliseconds 1800
$serverPid = ""

for ($attempt = 0; $attempt -lt 20; $attempt++) {
  $serverPid = Get-TaskHarborServerPid -Port $port

  if ($serverPid) {
    break
  }

  Start-Sleep -Milliseconds 300
}

if (-not $serverPid) {
  throw "No pude detectar el proceso del servidor en el puerto $port."
}

Set-Content -LiteralPath $pidPath -Value $serverPid

if (-not $skipBrowser) {
  Start-Process "http://localhost:$port"
}
