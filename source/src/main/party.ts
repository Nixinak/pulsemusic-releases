// Party mode: friends open a link on their phone, search for songs and add them to the queue.
// Nothing to install: this computer serves the page, and a Cloudflare quick tunnel makes it
// reachable from anywhere (not just the same Wi-Fi). Each party has a random code in its
// address, so only people who got the link can join.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { cleanText } from '@shared/text'
import type { WebContents } from 'electron'
import { getAccessToken } from './auth'
import type { PartyControl, PartyQueueItem, PartyState, PartyTrack, PlaybackSnapshot } from '@shared/types'
import { partyPage } from './partyPage'
import { startTunnel, stopTunnel } from './tunnel'
import { spotifyWebApi } from './spotifyAccount'
import type { PartyInfo } from '@shared/types'

const PORTS = [43900, 43901, 43902, 43903, 43904]
/** Songs one guest may have waiting in the queue at the same time. */
const PER_GUEST = 3

let server: Server | null = null
let code = ''
let url = ''
let port = 0
let publicUrl: string | null = null
let linkStatus: PartyInfo['status'] = 'starting'
let linkMessage = ''
let host: WebContents | null = null
let nowPlaying: PlaybackSnapshot | null = null
let queue: PartyQueueItem[] = []
/** When the host ended the party: the page stays up a little while to tell the guests. */
let endedAt = 0
let closeTimer: ReturnType<typeof setTimeout> | null = null
/** Songs that came from a search here: only these can be added (by uri). */
const known = new Map<string, PartyTrack>()
const searchCache = new Map<string, { at: number; tracks: PartyTrack[] }>()
const lastSearch = new Map<string, number>()
const lastControl = new Map<string, number>()
const partySearches: number[] = []
/** Party searches sent with Pulse's own key in the last day (they count toward its allowance). */
const keySearches: number[] = []
/** Party votes: song → voter → +1 or -1. A voter is a phone (its address) plus the name used. */
const votes = new Map<string, Map<string, number>>()
const lastVote = new Map<string, number>()

const scoreOf = (uri: string): number => {
  let n = 0
  for (const v of votes.get(uri)?.values() ?? []) n += v
  return n
}
/** The queue as guests see it: with scores, the best voted first (the app does the same). */
const scored = (q: PartyQueueItem[]): PartyQueueItem[] =>
  q
    .map((x, i) => ({ x: { ...x, score: scoreOf(x.uri) }, i }))
    .sort((a, b) => b.x.score - a.x.score || a.i - b.i)
    .map((y) => y.x)

/** A thumb up (1), down (-1) or taken back (0); tells the app the new scores. */
export function partyVote(voter: string, uri: string, v: number): void {
  if (!uri || !queue.some((q) => q.uri === uri)) return
  const m = votes.get(uri) ?? new Map<string, number>()
  if (v > 0) m.set(voter, 1)
  else if (v < 0) m.set(voter, -1)
  else m.delete(voter)
  votes.set(uri, m)
  queue = scored(queue)
  const scores: Record<string, number> = {}
  for (const q of queue) scores[q.uri] = q.score ?? 0
  if (host && !host.isDestroyed())
    host.send('party:control', {
      control: { action: 'votes', scores },
      guest: ''
    })
}
/** Spotify refused a search: no more searches until then (knocking keeps a block going). */
let partyBlockedUntil = 0

function lanAddress(): string {
  const all = Object.values(networkInterfaces()).flat()
  const ok = all.filter((i) => i && i.family === 'IPv4' && !i.internal)
  // Prefer home-network ranges (192.168.x, 10.x, 172.16–31.x) over VPNs and virtual adapters.
  const priv =
    ok.find((i) => /^192\.168\./.test(i!.address)) ?? ok.find((i) => /^10\./.test(i!.address)) ?? ok.find((i) => /^172\.(1[6-9]|2\d|3[01])\./.test(i!.address))
  return (priv ?? ok[0])?.address ?? '127.0.0.1'
}

// The party page may only load its own script and styles, Google's fonts and Spotify's covers,
// and talk to this party; nothing can show it inside another page.
const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  'img-src https://i.scdn.co https://*.scdn.co https://*.spotifycdn.com data:',
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json'): void {
  const data = type === 'application/json' ? JSON.stringify(body) : String(body)
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': type === 'text/html' ? PAGE_POLICY : "default-src 'none'; frame-ancestors 'none'"
  })
  res.end(data)
}

/** Who a request comes from. Through the tunnel every visit arrives from this computer, and
 *  Cloudflare says who it really is; on the home network that header could be made up, so it
 *  only counts for visits through the tunnel. */
function visitor(req: IncomingMessage): string {
  const from = req.socket.remoteAddress ?? ''
  const viaTunnel = from === '127.0.0.1' || from === '::1' || from === '::ffff:127.0.0.1'
  const cf = req.headers['cf-connecting-ip']
  return viaTunnel && typeof cf === 'string' && cf ? cf : from
}

/** Is this the party's code? (compared in constant time, so timing can't give it away) */
function rightCode(given: string | undefined): boolean {
  if (!code || !given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(code)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The rate limit maps only need the last few seconds; drop the rest now and then. */
function prune(map: Map<string, number>): void {
  if (map.size < 500) return
  const cut = Date.now() - 60_000
  for (const [k, t] of map) if (t < cut) map.delete(k)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = ''
    req.on('data', (c: Buffer) => {
      data += c.toString('utf8')
      if (data.length > 4000) req.destroy()
    })
    req.on('end', () => resolve(data))
    req.on('error', () => resolve(''))
  })
}

async function search(q: string): Promise<PartyTrack[]> {
  const key = q.toLowerCase().trim()
  const hit = searchCache.get(key)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.tracks
  // All guests together get at most 6 Spotify searches per 30 s (the app's allowance is shared
  // with the host's own Pulse); beyond that guests see "busy" and try again in a moment.
  const cutoff = Date.now() - 30_000
  while (partySearches.length && partySearches[0] < cutoff) partySearches.shift()
  if (partySearches.length >= 6 || Date.now() < partyBlockedUntil) throw new Error('busy')
  partySearches.push(Date.now())
  const token = await getAccessToken()
  if (!token) return []
  const ask = async (query: string, type: string, limit: number): Promise<SearchAnswer> => {
    const u = new URL('https://api.spotify.com/v1/search')
    u.searchParams.set('q', query)
    u.searchParams.set('type', type)
    u.searchParams.set('limit', String(limit))
    // through the host's Spotify web sign-in first: those searches don't count toward Pulse's
    // own daily allowance (a party with a dozen guests searching used to eat most of it)
    const web = await spotifyWebApi('GET', u.toString()).catch(() => null)
    if (web && web.status === 200) {
      try {
        return JSON.parse(web.body) as SearchAnswer
      } catch {
        /* fall through to Pulse's own key */
      }
    }
    // Pulse's own key: an hour and a day of party searches have their own ceiling
    const hourAgo = Date.now() - 3_600_000
    while (keySearches.length && keySearches[0] < Date.now() - 86_400_000) keySearches.shift()
    if (keySearches.filter((t) => t > hourAgo).length >= 90 || keySearches.length >= 400) throw new Error('busy')
    keySearches.push(Date.now())
    const res = await fetch(u, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000)
    })
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after') ?? '') || 60
      partyBlockedUntil = Date.now() + after * 1000
      throw new Error('busy')
    }
    if (!res.ok) throw new Error(`search ${res.status}`)
    return (await res.json()) as SearchAnswer
  }
  // Spotify's song search matches words anywhere ("riad" finds "Road Trips"), so artists are
  // looked up with it: when the words are an artist's name, that artist's songs come first.
  const first = await ask(q, 'track,artist', 10)
  const norm = (x: string): string =>
    x
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
  const artist = (first.artists?.items ?? []).find((a) => a && norm(a.name) === norm(q))
  let byArtist: SearchAnswer['tracks'] = undefined
  if (artist && partySearches.length < 5) {
    partySearches.push(Date.now())
    byArtist = (await ask(`artist:"${artist.name}"`, 'track', 10).catch(() => null))?.tracks
  }
  const j = { tracks: { items: [...(byArtist?.items ?? []), ...(first.tracks?.items ?? [])] } }
  return finish(key, j)
}

interface SearchAnswer {
  artists?: { items?: ({ id: string; name: string } | null)[] }
  tracks?: {
    items?: ({
      id: string
      uri: string
      name: string
      duration_ms: number
      explicit: boolean
      artists: { name: string }[]
      album?: { images?: { url: string; width: number | null }[] }
    } | null)[]
  }
}

function finish(key: string, j: SearchAnswer): PartyTrack[] {
  const seen = new Set<string>()
  const tracks: PartyTrack[] = (j.tracks?.items ?? [])
    .filter((t): t is NonNullable<typeof t> => !!t?.id && !seen.has(t.id) && !!seen.add(t.id))
    .slice(0, 16)
    .map((t) => {
      const imgs = [...(t.album?.images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0))
      return {
        id: t.id,
        uri: t.uri,
        name: t.name,
        artists: t.artists.map((a) => a.name).join(', '),
        image: (imgs.find((i) => (i.width ?? 0) >= 120) ?? imgs[imgs.length - 1])?.url ?? null,
        durationMs: t.duration_ms,
        explicit: t.explicit
      }
    })
  for (const t of tracks) known.set(t.uri, t)
  searchCache.set(key, { at: Date.now(), tracks })
  return tracks
}

const livePos = (s: PlaybackSnapshot): number => Math.min(s.durationMs, s.positionMs + (s.paused ? 0 : Date.now() - s.sampledAt))

/** Accepts only well-formed controls (anything from the internet is untrusted). */
function toControl(b: Record<string, unknown>): PartyControl | null {
  switch (b.action) {
    case 'toggle':
    case 'next':
    case 'previous':
      return { action: b.action }
    case 'seek': {
      const ms = Number(b.positionMs)
      if (!Number.isFinite(ms) || !nowPlaying?.hasTrack) return null
      return {
        action: 'seek',
        positionMs: Math.round(Math.min(Math.max(0, ms), nowPlaying.durationMs))
      }
    }
    case 'remove':
      return typeof b.uri === 'string' && /^spotify:track:[A-Za-z0-9]{10,40}$/.test(b.uri) ? { action: 'remove', uri: b.uri } : null
    default:
      return null
  }
}

const cleanName = (s: unknown): string => cleanText(String(s ?? '').replace(/[<>]/g, ''), 24) || 'Guest'

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const u = new URL(req.url ?? '/', 'http://x')
  const parts = u.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'p' || !rightCode(parts[1])) return send(res, 404, 'Not found', 'text/plain')
  const route = parts.slice(2).join('/')
  if (route === '' && req.method === 'GET') return send(res, 200, partyPage(), 'text/html')
  if (endedAt) {
    if (route === 'api/state') return send(res, 200, { nowPlaying: null, queue: [], ended: true } satisfies PartyState)
    return send(res, 410, { error: 'The party has ended.' })
  }
  if (route === 'api/state' && req.method === 'GET') {
    const state: PartyState = {
      nowPlaying: nowPlaying?.hasTrack
        ? {
            name: nowPlaying.title,
            artists: nowPlaying.artists,
            image: nowPlaying.artUrl,
            paused: nowPlaying.paused,
            uri: nowPlaying.uri,
            durationMs: nowPlaying.durationMs,
            positionMs: livePos(nowPlaying)
          }
        : null,
      queue: scored(queue)
    }
    return send(res, 200, state)
  }
  if (route === 'api/search' && req.method === 'GET') {
    const q = (u.searchParams.get('q') ?? '').slice(0, 80).trim()
    if (q.length < 2) return send(res, 200, { tracks: [] })
    // One search per second per phone is plenty and keeps Spotify happy.
    // behind the tunnel every visit comes from 127.0.0.1; Cloudflare passes the real address
    const who = visitor(req)
    if (Date.now() - (lastSearch.get(who) ?? 0) < 900) return send(res, 429, { error: 'slow down' })
    lastSearch.set(who, Date.now())
    prune(lastSearch)
    try {
      return send(res, 200, { tracks: await search(q) })
    } catch (e) {
      return send(res, 503, {
        error: e instanceof Error && e.message === 'busy' ? 'Spotify is busy, try again in a moment.' : 'Search failed.'
      })
    }
  }
  if (route === 'api/add' && req.method === 'POST') {
    let body: { uri?: string; guest?: string } = {}
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return send(res, 400, { error: 'Bad request' })
    }
    const track = body.uri ? known.get(body.uri) : undefined
    if (!track) return send(res, 400, { error: 'Search for the song first.' })
    const guest = cleanName(body.guest)
    if (queue.filter((q) => q.addedBy === guest).length >= PER_GUEST)
      return send(res, 429, {
        error: `You already have ${PER_GUEST} songs waiting. Wait until one plays.`
      })
    if (queue.some((q) => q.uri === track.uri)) return send(res, 409, { error: 'That song is already in the queue.' })
    if (!host || host.isDestroyed()) return send(res, 503, { error: 'The party host is offline.' })
    host.send('party:add', { track, guest })
    // Show it right away; the app sends the real queue a moment later.
    queue = [
      ...queue,
      {
        uri: track.uri,
        name: track.name,
        artists: track.artists,
        image: track.image,
        addedBy: guest
      }
    ]
    return send(res, 200, { ok: true })
  }
  if (route === 'api/vote' && req.method === 'POST') {
    let body: { uri?: string; v?: number; guest?: string } = {}
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return send(res, 400, { error: 'Bad request' })
    }
    const who = visitor(req)
    if (Date.now() - (lastVote.get(who) ?? 0) < 250) return send(res, 429, { error: 'Slow down a little.' })
    lastVote.set(who, Date.now())
    prune(lastVote)
    if (!body.uri || !queue.some((q) => q.uri === body.uri))
      return send(res, 404, {
        error: 'That song isn’t in the queue any more.'
      })
    partyVote(`${who}|${cleanName(body.guest)}`, body.uri, Number(body.v) || 0)
    return send(res, 200, { ok: true, score: scoreOf(body.uri) })
  }
  if (route === 'api/control' && req.method === 'POST') {
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return send(res, 400, { error: 'Bad request' })
    }
    // a few presses a second per phone, so a stuck finger can't skip through the whole queue
    const who = visitor(req)
    if (Date.now() - (lastControl.get(who) ?? 0) < 350) return send(res, 429, { error: 'Slow down a little.' })
    lastControl.set(who, Date.now())
    prune(lastControl)
    const control = toControl(body)
    if (!control) return send(res, 400, { error: 'Bad request' })
    if (!host || host.isDestroyed()) return send(res, 503, { error: 'The party host is offline.' })
    host.send('party:control', { control, guest: cleanName(body.guest) })
    // Show the change right away; the app sends the real state a moment later.
    if (nowPlaying?.hasTrack && control.action === 'toggle')
      nowPlaying = {
        ...nowPlaying,
        positionMs: livePos(nowPlaying),
        sampledAt: Date.now(),
        paused: !nowPlaying.paused
      }
    if (nowPlaying?.hasTrack && control.action === 'seek')
      nowPlaying = {
        ...nowPlaying,
        positionMs: control.positionMs,
        sampledAt: Date.now()
      }
    if (control.action === 'remove') queue = queue.filter((q) => q.uri !== control.uri)
    return send(res, 200, { ok: true })
  }
  return send(res, 404, { error: 'Not found' })
}

export const partyInfo = (): PartyInfo | null =>
  server && !endedAt
    ? {
        url: publicUrl ?? url,
        lanUrl: url,
        publicUrl,
        code,
        status: linkStatus,
        message: linkMessage
      }
    : null

function announce(): void {
  const info = partyInfo()
  if (info && host && !host.isDestroyed()) host.send('party:link', info)
}

async function goOnline(): Promise<void> {
  linkStatus = 'starting'
  linkMessage = 'Putting your party online…'
  announce()
  try {
    const base = await startTunnel(port, (m) => {
      linkMessage = m
      announce()
    })
    if (!server) return stopTunnel()
    publicUrl = `${base}/p/${code}`
    linkStatus = 'online'
    linkMessage = ''
  } catch (e) {
    console.warn('[party] tunnel failed', e)
    linkStatus = 'offline'
    linkMessage = 'Could not put the party online. Friends on the same Wi-Fi can still use the link below.'
  }
  announce()
}

export async function startParty(sender: WebContents): Promise<PartyInfo> {
  // a party that just ended is still saying goodbye: close it for good first
  if (endedAt) closeParty()
  host = sender
  if (server) return partyInfo()!
  // 16 random hex characters: nobody finds a party by trying addresses
  code = randomBytes(8).toString('hex')
  const srv = createServer((req, res) => {
    handle(req, res).catch(() => send(res, 500, { error: 'Something went wrong.' }))
  })
  for (const p of PORTS) {
    const ok = await new Promise<boolean>((resolve) => {
      srv.once('error', () => resolve(false))
      srv.listen(p, '0.0.0.0', () => resolve(true))
    })
    if (ok) {
      server = srv
      port = p
      url = `http://${lanAddress()}:${p}/p/${code}`
      publicUrl = null
      void goOnline()
      return partyInfo()!
    }
  }
  throw new Error('Could not start the party: all ports are busy.')
}

/** Ends the party: guests are told it's over (the page and its link stay up for a minute and a
 *  half to say so), then everything closes. */
export function stopParty(now = false): void {
  if (now) return closeParty()
  if (!server || endedAt) return
  endedAt = Date.now()
  queue = []
  nowPlaying = null
  votes.clear()
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = setTimeout(closeParty, 90_000)
}

function closeParty(): void {
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = null
  endedAt = 0
  stopTunnel()
  publicUrl = null
  server?.close()
  server = null
  queue = []
  nowPlaying = null
  known.clear()
  lastSearch.clear()
  lastControl.clear()
  votes.clear()
  lastVote.clear()
  code = ''
  url = ''
}

export function setPartyNowPlaying(s: PlaybackSnapshot): void {
  nowPlaying = s
}

export function setPartyQueue(q: PartyQueueItem[]): void {
  queue = q.slice(0, 50)
  // votes for songs that have played (or left) are forgotten
  for (const uri of [...votes.keys()]) if (!queue.some((x) => x.uri === uri)) votes.delete(uri)
}

/** For the Discord status: is a party on, and how many friends have added songs. */
export function partySummary(): { on: boolean; guests: number } {
  // songs autoplay lined up aren't from a guest
  return {
    on: !!server && !endedAt,
    guests: new Set(queue.map((q) => q.addedBy).filter((g) => g && g !== 'Autoplay')).size
  }
}
