# Puts what the GitHub release build needs into pulsemusic-releases' Actions secrets, once:
# the settings from .env.local (only those that have a value) and the castLabs EVS sign-in.
# Values go straight from this computer to GitHub (encrypted by the GitHub CLI); nothing is
# printed. Needs $env:GH_TOKEN (the same token as for npm run release).
$ErrorActionPreference = 'Stop'
$repo = 'Nixinak/pulsemusic-releases'
if (-not $env:GH_TOKEN) { throw 'Set GH_TOKEN first (the same token as for npm run release).' }

# The GitHub CLI: installed once with winget when it's missing
$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = Join-Path $env:ProgramFiles 'GitHub CLI\gh.exe' }
if (-not (Test-Path $gh)) {
  Write-Output 'Installing the GitHub CLI...'
  winget install --id GitHub.cli -e --silent --accept-source-agreements --accept-package-agreements | Out-Null
  if (-not (Test-Path $gh)) { throw 'The GitHub CLI did not install. Run: winget install GitHub.cli' }
}

function Set-Secret([string]$name, [string]$value) {
  $value | & $gh secret set $name --repo $repo | Out-Null
  if ($LASTEXITCODE) { throw "Could not save $name." }
  Write-Output "  saved $name"
}

# 1. Settings from .env.local
if (-not (Test-Path .env.local)) { throw 'No .env.local here: run this in the pulsemusic folder.' }
$found = 0
foreach ($line in Get-Content .env.local) {
  if ($line -match '^\s*(MAIN_VITE_[A-Z_]+)\s*=\s*(.+?)\s*$') {
    Set-Secret $Matches[1] $Matches[2].Trim('"', "'")
    $found++
  }
}
if (-not $found) { throw '.env.local has no MAIN_VITE_ settings with a value.' }

# 2. castLabs EVS (the account from npm run evs:setup); typed here, never shown
$account = Read-Host 'castLabs EVS account name'
$secure = Read-Host 'castLabs EVS password' -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
Set-Secret 'EVS_ACCOUNT_NAME' $account
Set-Secret 'EVS_PASSWD' $plain
$plain = $null

Write-Output "Done. Releases can now be built at GitHub too: https://github.com/$repo/actions"
