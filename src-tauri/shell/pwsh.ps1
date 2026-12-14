# Twominal Code (SRS EXT-6). PowerShell runs this after the user's profile. It
# tells the terminal where commands start and end, with the marks of VS Code's
# documentation: A and B around the prompt, E with the command line, C when it
# starts, D when it has ended, P for what else there is to know.

if (Test-Path variable:global:__twominal) { return }

# The changes that extensions make to the environment; env.sh says how.
foreach ($line in "$env:TWOMINAL_SHELL_ENV" -split "`n") {
  $op, $name, $value = $line -split ' ', 3
  if ($name -notmatch '^[A-Za-z_]\w*$') { continue }
  $value = [regex]::Replace("$value", '\\(.)', { param($m) if ($m.Groups[1].Value -eq 'n') { "`n" } else { $m.Groups[1].Value } })
  $now = [Environment]::GetEnvironmentVariable($name)
  switch -CaseSensitive ($op) {
    '=' { $now = $value }
    '+' { $now = "$now$value" }
    '^' { $now = "$value$now" }
    '~' { if (-not "$now".StartsWith($value)) { $now = "$value$now" } }
  }
  [Environment]::SetEnvironmentVariable($name, $now)
}

$global:__twominal = @{
  Nonce = $env:TWOMINAL_SHELL_NONCE
  Prompt = $function:prompt
  ReadLine = $function:PSConsoleHostReadLine
  Running = $false
  History = -1
}
$env:TWOMINAL_SHELL_ENV = $null
$env:TWOMINAL_SHELL_NONCE = $null

function global:__twominal_mark([string]$text) { "$([char]27)]633;$text$([char]7)" }
function global:__twominal_escape([string]$text) {
  [regex]::Replace($text, '[\\;\x00-\x1f]', { param($m) if ($m.Value -eq '\') { '\\' } else { '\x{0:x2}' -f [int][char]$m.Value } })
}

function global:prompt {
  $ok = $?
  $code = $global:LASTEXITCODE
  Set-StrictMode -Off
  $text = ''
  $last = Get-History -Count 1
  # Without PSReadLine the command line is known only now.
  if (-not $global:__twominal.ReadLine -and $last -and $last.Id -ne $global:__twominal.History) {
    $text += __twominal_mark "E;$(__twominal_escape $last.CommandLine);$($global:__twominal.Nonce)"
    $text += __twominal_mark 'C'
    $global:__twominal.Running = $true
  }
  if ($last) { $global:__twominal.History = $last.Id }
  if ($global:__twominal.Running) {
    $text += __twominal_mark "D;$(if ($ok) { 0 } elseif ($code) { $code } else { 1 })"
    $global:__twominal.Running = $false
  }
  if ($PWD.Provider.Name -eq 'FileSystem') { $text += __twominal_mark "P;Cwd=$(__twominal_escape $PWD.ProviderPath)" }
  $text += __twominal_mark 'A'
  # The user's prompt may look at how the last command went.
  $global:LASTEXITCODE = $code
  if (-not $ok) { Write-Error 'failed' -ErrorAction Ignore }
  $text += & $global:__twominal.Prompt
  $text + (__twominal_mark 'B')
}

if ($global:__twominal.ReadLine) {
  function global:PSConsoleHostReadLine {
    $line = & $global:__twominal.ReadLine
    if ("$line".Trim()) {
      $global:__twominal.Running = $true
      [Console]::Write((__twominal_mark "E;$(__twominal_escape $line);$($global:__twominal.Nonce)") + (__twominal_mark 'C'))
    }
    $line
  }
}
