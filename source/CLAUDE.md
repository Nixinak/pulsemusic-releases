# Pulse Music

Nix's Windows desktop client for Spotify (Electron + React). UI, code, comments and docs in English; talk to Nix in Czech.

## Repositories

- `Nixinak/pulsemusic` (private): the source. Work here.
- `Nixinak/pulsemusic-releases` (public): `source/` is an exact copy of this repo, `docs/` + `README.md` are the website, and its GitHub Releases are what installed apps update from.
- Nix's PC: `C:\Users\nixqc\pulsemusic` (not a git clone). When the PC is reachable, copy changed files there too. `.env.local` lives only there: never read, print or commit it.

## Every app change

1. Bump the patch version in `package.json` and the first two `"version"` lines of `package-lock.json`.
2. `release-notes.md` and `build/release-notes.md` (identical) hold the notes of every version since the last published release, newest first. Drop older sections once a version is out.
3. Format: `npx prettier --single-quote --no-semi --print-width 160 --trailing-comma none --write <files>`
4. Check: `npx tsc --noEmit -p tsconfig.web.json && npx tsc --noEmit -p tsconfig.node.json && npx electron-vite build`
5. Commit here, copy the same files into `pulsemusic-releases/source/`, commit there, push both. Author/committer: the same as `git log -1`. No co-author or session lines.

## Releasing (from the PC or from anywhere)

On the PC Nix runs `npm.cmd run release`. Without the PC (e.g. from the phone), a GitHub Actions workflow in `pulsemusic-releases` (`.github/workflows/release.yml`) does the same on a Windows machine:

```sh
cd pulsemusic-releases            # after pushing the version bump
git tag v<version> && git push origin v<version>
```

- The tag must match `source/package.json`, or the run stops.
- If that version is already released (e.g. from the PC), the run does nothing.
- It takes about 15-25 minutes. This session can't read Actions (the proxy blocks it), so check the outcome through releases and issues:
  - done: `gh api repos/Nixinak/pulsemusic-releases/releases/tags/v<version> --jq '.assets[].name'` lists `PulseMusic-Setup.exe`, `.blockmap` and `latest.yml`
  - failed: an issue "Release v<version> failed" with the end of the log (`gh api repos/Nixinak/pulsemusic-releases/issues --jq '.[] | .number, .title'`)
- Only release when Nix asks for it.

## Limits

Never exceed Spotify's request limits, never print tokens, never send the Spotify client secret.
