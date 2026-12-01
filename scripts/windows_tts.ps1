# Text-to-speech with the built-in Windows voices.
# Runs in Windows PowerShell 5.1 (powershell.exe), which can access WinRT.
# NOTE: keep this file pure ASCII - PowerShell 5.1 reads BOM-less files as ANSI.
#
# Mode "speak": reads UTF-8 text from -TextFile and writes WAV to -OutFile.
# Mode "list":  prints the installed voices as JSON.
#
# Tries the modern OneCore voices first (Windows.Media.SpeechSynthesis, the same
# voices as Settings > Time & language > Speech) and falls back to the older
# SAPI voices (System.Speech).
param(
  [string]$Mode = "speak",
  [string]$TextFile,
  [string]$OutFile,
  [string]$Language = "sv-SE",
  [string]$Voice = "",
  [double]$Rate = 1.0
)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Get-OneCore {
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
    return $true
  } catch { return $false }
}

$script:AsTask = $null
function Await($op, [Type]$type) {
  if (-not $script:AsTask) {
    $script:AsTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
      })[0]
  }
  $task = $script:AsTask.MakeGenericMethod($type).Invoke($null, @($op))
  $null = $task.Wait(-1)
  return $task.Result
}

function Find-OneCoreVoice {
  $all = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
  $cands = @($all | Where-Object { $_.Language -like "$Language*" })
  if ($Voice) { $cands = @($cands | Where-Object { $_.DisplayName -like "*$Voice*" }) }
  if ($cands.Count -gt 0) { return $cands[0] } else { return $null }
}

function Find-SapiVoice($synth) {
  $cands = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like "$Language*" })
  if ($Voice) { $cands = @($cands | Where-Object { $_.VoiceInfo.Name -like "*$Voice*" }) }
  if ($cands.Count -gt 0) { return $cands[0].VoiceInfo } else { return $null }
}

if ($Mode -eq "list") {
  $out = @()
  if (Get-OneCore) {
    foreach ($v in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices) {
      $out += [pscustomobject]@{ id = $v.DisplayName; language = $v.Language; engine = "onecore"; gender = "$($v.Gender)" }
    }
  }
  try {
    Add-Type -AssemblyName System.Speech
    $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
    foreach ($v in $s.GetInstalledVoices()) {
      $out += [pscustomobject]@{ id = $v.VoiceInfo.Name; language = $v.VoiceInfo.Culture.Name; engine = "sapi"; gender = "$($v.VoiceInfo.Gender)" }
    }
    $s.Dispose()
  } catch {}
  ConvertTo-Json -InputObject @($out) -Compress
  exit 0
}

$text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)

if (Get-OneCore) {
  $v = Find-OneCoreVoice
  if ($v) {
    $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
    $synth.Voice = $v
    try { $synth.Options.SpeakingRate = [Math]::Max(0.5, [Math]::Min(6.0, $Rate)) } catch {}
    $stream = Await ($synth.SynthesizeTextToStreamAsync($text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
    $size = [uint32]$stream.Size
    $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
    $null = Await ($reader.LoadAsync($size)) ([uint32])
    $bytes = New-Object byte[] $size
    $reader.ReadBytes($bytes)
    [System.IO.File]::WriteAllBytes($OutFile, $bytes)
    $reader.Dispose(); $stream.Dispose(); $synth.Dispose()
    exit 0
  }
}

Add-Type -AssemblyName System.Speech
$sapi = New-Object System.Speech.Synthesis.SpeechSynthesizer
$sv = Find-SapiVoice $sapi
if (-not $sv) {
  [Console]::Error.WriteLine("NO_VOICE $Language")
  exit 3
}
$sapi.SelectVoice($sv.Name)
# SAPI rate is -10..10; 1.0 => 0.
$sapi.Rate = [int][Math]::Max(-10, [Math]::Min(10, [Math]::Round(($Rate - 1.0) * 10)))
$sapi.SetOutputToWaveFile($OutFile)
$sapi.Speak($text)
$sapi.Dispose()
exit 0
