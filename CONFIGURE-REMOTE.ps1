param([Parameter(Mandatory=$true)][string]$ApiUrl)
$ErrorActionPreference = "Stop"
if ($ApiUrl -notmatch '^https://[^/]+/?$') { throw 'Provide the HTTPS backend URL.' }
$configDir = Join-Path $env:LOCALAPPDATA 'FindIt'
$configPath = Join-Path $configDir 'api.json'
if (!(Test-Path -LiteralPath $configDir)) { New-Item -ItemType Directory -Path $configDir | Out-Null }
$token = Read-Host 'Enter VPS FindIt API token (hidden)' -AsSecureString
if ($token.Length -eq 0) { throw 'Empty API token.' }
@{url=$ApiUrl.TrimEnd('/');token=[System.Net.NetworkCredential]::new('', $token).Password} | ConvertTo-Json | Set-Content -LiteralPath $configPath
Write-Output 'UiPath is configured for the remote API.'
