# Starts, stops and shows the whole stack on Windows, or single parts of it. Nothing here runs at logon.
#   sup up [parts] [-Local]        start what isn't running
#   sup down [parts] [-Local]      stop
#   sup restart [parts] [-Local]   stop, then start; also how para-raid switches model
#   sup status
# Parts: embed (search model), scrypt, para-raid, uxie, model (local chat model). Without any, all but
# model. -Local adds the model and starts para-raid with its [profiles.local] config.
# Expects the three repos side by side, and the model start scripts in $env:SUP_LLAMA_DIR.
param(
  [Parameter(Position = 0)][ValidateSet('up', 'down', 'restart', 'status')][string]$Command = 'status',
  [Parameter(Position = 1, ValueFromRemainingArguments)][string[]]$Parts,
  [switch]$Local
)
$ErrorActionPreference = 'Stop'
$repos = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$llama = if ($env:SUP_LLAMA_DIR) { $env:SUP_LLAMA_DIR } else { 'D:\ai\llama.cpp' }
$logs = Join-Path $env:LOCALAPPDATA 'sup'
New-Item -ItemType Directory -Force $logs | Out-Null

$order = 'embed', 'model', 'scrypt', 'para-raid', 'uxie'
$ports = @{ embed = 8081; model = 8080; scrypt = 3777; uxie = 18901 }
$ps = 'powershell -NoProfile -ExecutionPolicy Bypass -File'
$start = @{
  'embed'     = "$ps `"$llama\start-embed.ps1`""
  'model'     = "$ps `"$llama\start-qwen4.ps1`""
  'scrypt'    = 'bun run src/server/index.ts'
  'para-raid' = "bun run `"$repos\para-raid\src\daemon.ts`""
  'uxie'      = "$ps `"$repos\uxie\scripts\windows\run.ps1`""
}

function Get-Part($part) {
  # The process to stop: for uxie the loop that restarts the bot, otherwise the server itself.
  if ($part -eq 'uxie') {
    return Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
      Where-Object { $_.CommandLine -match '-File\s+"?[^"]*\\uxie\\scripts\\windows\\run\.ps1' }
  }
  if ($part -eq 'para-raid') {
    return Get-CimInstance Win32_Process -Filter "Name='bun.exe'" |
      Where-Object { $_.CommandLine -match '\\para-raid\\src\\daemon\.ts' }
  }
  $id = (Get-NetTCPConnection -LocalPort $ports[$part] -State Listen -ErrorAction SilentlyContinue |
      Select-Object -First 1).OwningProcess
  if (-not $id) { return }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
  if (-not $proc) { return } # just stopped: Windows lists the port a moment longer
  $expected = if ($part -eq 'scrypt') { 'bun.exe' } else { 'llama-server.exe' }
  if ($proc.Name -ne $expected) { throw "Port $($ports[$part]) is used by $($proc.Name), not by $part." }
  $proc
}

function Test-LocalMode($proc) {
  $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)"
  [bool]($parent.CommandLine -match 'PARARAID_PROFILE=local')
}

function Test-Ready($part) {
  switch ($part) {
    'uxie' { return [bool](Get-NetTCPConnection -LocalPort $ports.uxie -State Listen -ErrorAction SilentlyContinue) }
    'para-raid' {
      cmd /c "bun `"$repos\para-raid\src\bin\para-raid.ts`" status >nul 2>&1"
      return $LASTEXITCODE -eq 0
    }
  }
  try { (Invoke-WebRequest "http://127.0.0.1:$($ports[$part])/health" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 }
  catch { $false }
}

function Start-Part($part) {
  $running = Get-Part $part
  if ($running) {
    if ($part -eq 'para-raid' -and (Test-LocalMode $running) -ne [bool]$Local) {
      $flag = if ($Local) { ' -Local' } else { '' }
      Write-Host "para-raid: already running on the other model. To switch: sup restart para-raid$flag"
    }
    else { Write-Host "${part}: already running" }
    return
  }
  $line = $start[$part]
  if ($part -eq 'para-raid' -and $Local) { $line = "set PARARAID_PROFILE=local&& $line" }
  $cwd = if ($part -in 'embed', 'model') { $llama } else { Join-Path $repos $part }
  # Created through WMI so it outlives this window and doesn't inherit its environment.
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  $made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = "cmd /c `"$line >> `"$logs\$part.log`" 2>&1`""; CurrentDirectory = $cwd; ProcessStartupInformation = $startup
  }
  if ($made.ReturnValue -ne 0) { throw "${part}: could not start (code $($made.ReturnValue))" }
}

function Wait-Part($part) {
  $deadline = (Get-Date).AddSeconds($(if ($part -eq 'model') { 300 } else { 60 }))
  while (-not (Test-Ready $part)) {
    if ((Get-Date) -gt $deadline) { throw "${part}: not ready. Log: $logs\$part.log" }
    Start-Sleep -Seconds 1
  }
  Write-Host "${part}: ready"
}

function Stop-Part($part) {
  $procs = @(Get-Part $part)
  if (-not $procs) { Write-Host "${part}: not running"; return }
  # cmd hides taskkill's complaints about children that are already gone.
  foreach ($p in $procs) { cmd /c "taskkill /PID $($p.ProcessId) /T /F >nul 2>&1" }
  foreach ($i in 1..20) { if (-not (Get-Part $part)) { break }; Start-Sleep -Milliseconds 250 }
  if (Get-Part $part) { throw "${part}: could not be stopped" }
  Write-Host "${part}: stopped"
}

foreach ($p in $Parts) { if ($p -notin $order) { throw "Unknown part '$p'. Parts: $($order -join ', ')" } }
$chosen = if ($Parts) { $Parts } else { $order -ne 'model' }
$toStop = $order | Where-Object { $_ -in $chosen -or ($_ -eq 'model' -and $Local -and $Command -eq 'down') }
$toStart = $order | Where-Object { $_ -in $chosen -or ($_ -eq 'model' -and $Local) }

if ($Command -in 'down', 'restart') {
  for ($i = @($toStop).Count - 1; $i -ge 0; $i--) { Stop-Part @($toStop)[$i] }
  if ($Command -eq 'down' -and 'model' -notin $toStop -and -not $Parts -and (Get-Part 'model')) {
    Write-Host 'model: left running. To stop it: sup down model'
  }
}
if ($Command -in 'up', 'restart') {
  # Both models load at the same time; the rest start one after the other, each on top of the last.
  foreach ($p in $toStart | Where-Object { $_ -in 'embed', 'model' }) { Start-Part $p }
  foreach ($p in $toStart) {
    if ($p -notin 'embed', 'model') { Start-Part $p }
    Wait-Part $p
  }
}
if ($Command -eq 'status') {
  foreach ($p in $order) {
    $proc = Get-Part $p | Select-Object -First 1
    $state = if (-not $proc) { 'off' } elseif (Test-Ready $p) { 'on' } else { 'starting or stuck' }
    if ($proc -and $p -eq 'para-raid') { $state += if (Test-LocalMode $proc) { ', local model' } else { ', default model' } }
    Write-Host ('{0,-10} {1}' -f $p, $state)
  }
}
