# Publishes the Pulse Music website (npm run site):
#   - site\index.html and the two app icons  ->  docs\ in github.com/Nixinak/pulsemusic-releases,
#     served by GitHub Pages at https://nixinak.github.io/pulsemusic-releases/
#   - site\README.md                        ->  the README of Nixinak/pulsemusic-releases (its GitHub page)
# The Clipz and Pulse Music sites share one design and link to each other ("Other projects");
# both are made by site\build.py in the clipz folder. Only changed files are uploaded.
# Needs $env:GH_TOKEN (the same token as the release).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path $PSScriptRoot -Parent
$repo = 'Nixinak/pulsemusic-releases'
$url = 'https://nixinak.github.io/pulsemusic-releases/'
if (-not $env:GH_TOKEN) { throw 'Set GH_TOKEN first (the GitHub token you use for releases), e.g.  set GH_TOKEN=ghp_...' }
$headers = @{ Authorization = "Bearer $($env:GH_TOKEN)"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }

$files = @(
  @{ from = 'site\index.html'; to = 'docs/index.html' },
  @{ from = 'site\clipz.png'; to = 'docs/clipz.png' },
  @{ from = 'site\pulse.png'; to = 'docs/pulse.png' },
  @{ from = 'site\README.md'; to = 'README.md' }
)

foreach ($f in $files) {
  $bytes = [IO.File]::ReadAllBytes((Join-Path $root $f.from))
  $b64 = [Convert]::ToBase64String($bytes)
  $sha = $null
  $same = $false
  try {
    $old = Invoke-RestMethod -Headers $headers -Uri "https://api.github.com/repos/$repo/contents/$($f.to)"
    $sha = $old.sha
    $same = ($old.content -replace '\s', '') -eq $b64
  } catch {}
  if ($same) { Write-Host "$($f.to) is up to date"; continue }
  Write-Host "Uploading $($f.to)..."
  $body = @{ message = "Website: $($f.to)"; content = $b64 }
  if ($sha) { $body.sha = $sha }
  Invoke-RestMethod -Method Put -Headers $headers -Uri "https://api.github.com/repos/$repo/contents/$($f.to)" `
    -Body ([Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json))) -ContentType 'application/json; charset=utf-8' | Out-Null
}

# GitHub Pages (once): the main branch, docs folder.
$pages = $null
try { $pages = Invoke-RestMethod -Headers $headers -Uri "https://api.github.com/repos/$repo/pages" } catch {}
if (-not $pages) {
  Write-Host 'Turning on GitHub Pages...' -ForegroundColor Cyan
  try {
    $body = @{ build_type = 'legacy'; source = @{ branch = 'main'; path = '/docs' } } | ConvertTo-Json
    Invoke-RestMethod -Method Post -Headers $headers -Uri "https://api.github.com/repos/$repo/pages" -Body $body -ContentType 'application/json' | Out-Null
  } catch {
    Write-Host "The token can't turn Pages on. Do it once by hand: https://github.com/$repo/settings/pages" -ForegroundColor Yellow
    Write-Host '  Source: Deploy from a branch, Branch: main, folder: /docs, Save.' -ForegroundColor Yellow
  }
}
try {
  Invoke-RestMethod -Method Patch -Headers $headers -Uri "https://api.github.com/repos/$repo" `
    -Body (@{ homepage = $url } | ConvertTo-Json) -ContentType 'application/json' | Out-Null
} catch {}
Write-Host "Website: $url (changes show up in about a minute)" -ForegroundColor Green
