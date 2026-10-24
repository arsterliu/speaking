param(
    [Parameter(Mandatory = $true)]
    [string]$ManifestPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Speech

$manifestFile = Get-Item -LiteralPath $ManifestPath
if ($manifestFile.PSIsContainer -or ($manifestFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The synthesis manifest must be a regular local file.'
}
$root = $manifestFile.Directory.FullName
$manifest = [IO.File]::ReadAllText($manifestFile.FullName, [Text.Encoding]::UTF8) | ConvertFrom-Json
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = @{}

try {
    $installed = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })
    foreach ($item in $manifest.items) {
        if ($item.text -isnot [string] -or [string]::IsNullOrWhiteSpace($item.text)) {
            throw 'Each synthesis item must have nonempty text.'
        }
        if ($item.language -notin @('zh-CN', 'en-US')) {
            throw 'Unsupported synthesis language.'
        }
        if ($item.file -isnot [string] -or $item.file -cnotmatch '^[a-f0-9]{64}\.wav$') {
            throw 'Invalid synthesis output path.'
        }
        $outputFile = Join-Path -Path $root -ChildPath $item.file
        if (Test-Path -LiteralPath $outputFile) {
            throw 'Synthesis output already exists.'
        }
        if (-not $voices.ContainsKey($item.language)) {
            $preferred = if ($item.language -eq 'zh-CN') { 'Microsoft Huihui Desktop' } else { 'Microsoft Zira Desktop' }
            $available = @($installed | Where-Object { $_.Culture.Name -eq $item.language })
            $selected = $available | Where-Object { $_.Name -eq $preferred } | Select-Object -First 1
            if ($null -eq $selected) { $selected = $available | Select-Object -First 1 }
            if ($null -eq $selected) { throw "No installed System.Speech voice for $($item.language)." }
            $voices[$item.language] = $selected.Name
        }
        $speaker.SelectVoice($voices[$item.language])
        $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
            24000,
            [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
            [System.Speech.AudioFormat.AudioChannel]::Mono
        )
        try {
            $speaker.SetOutputToWaveFile($outputFile, $format)
            $speaker.Speak($item.text)
        } finally {
            $speaker.SetOutputToNull()
        }
    }
    @{ generated = @($manifest.items).Count; voices = $voices } | ConvertTo-Json -Compress
} finally {
    $speaker.Dispose()
}
