// Pulse server on Cloudflare Workers (free plan): keeps the Pulse profiles people publish, so
// other Pulse users can see them and every Pulse user gets the Pulse badge.
//
// Who you are is proven with your Spotify sign-in: the app sends its Spotify access token, the
// server asks Spotify whose it is and only lets you change your own profile. Tokens aren't stored.
//
// Storage: Workers KV (binding PULSE) holds the profiles ("p:<spotifyId>"). Everything that
// changes often or must never get lost lives in one Durable Object (binding PRESENCE): the list
// of Pulse users (for search and badges), who follows whom, and what people play right now.
// (Those used to be in KV too, but KV is only "eventually" up to date: a friend request could
// vanish and come back, and two people saving at once could knock each other off the list.)

const MAX_BODY = 8 * 1024 * 1024
/** Someone counts as a Pulse user until 30 days after Pulse last talked to the server for them. */
const ACTIVE_MS = 30 * 86_400_000
const active = (e) => !!e && Date.now() - Math.max(e.seenAt ?? 0, e.updatedAt ?? 0) < ACTIVE_MS
const ID = /^[A-Za-z0-9._-]{1,64}$/

// Every answer: never cached, never sniffed as something else, never shown inside another page.
const SAFE = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SAFE } })

/* ---------- Checking what people send ---------- */

// Control characters, invisible characters and direction overrides (they can make "gpj.exe"
// read as "exe.jpg"). Line breaks and tabs stay (bios have paragraphs); the zero-width joiner
// stays too, because emoji like 👨‍👩‍👧 are built with it.
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\ufff9-\ufffb]/g
const str = (v, max) => (typeof v === 'string' ? v.normalize('NFC').replace(HIDDEN, '').slice(0, max) : '')

// Pictures: an uploaded JPEG/PNG/WebP/GIF (data URL) or a picture on Spotify's image servers.
// An upload has to really be the kind of picture it says it is (its first bytes are checked).
const IMG = /^(data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+|https:\/\/([a-z0-9-]+\.)*(scdn\.co|spotifycdn\.com)\/[^\s"'<>\\]+)$/
function realPicture(v) {
  const m = /^data:image\/(jpeg|png|webp|gif);base64,/.exec(v)
  if (!m) return true
  let b
  try {
    b = atob(v.slice(m[0].length, m[0].length + 24))
  } catch {
    return false
  }
  const at = (i, text) => b.slice(i, i + text.length) === text
  if (m[1] === 'jpeg') return at(0, '\xff\xd8\xff')
  if (m[1] === 'png') return at(0, '\x89PNG\r\n\x1a\n')
  if (m[1] === 'gif') return at(0, 'GIF87a') || at(0, 'GIF89a')
  return at(0, 'RIFF') && at(8, 'WEBP')
}
const img = (v, max = 1_000_000) => (typeof v === 'string' && v.length <= max && IMG.test(v) && realPicture(v) ? v : null)

/** A link people can open: https only, a real host name, no "user:password@" and no backslashes. */
function webLink(v) {
  if (typeof v !== 'string' || v.length > 300 || /[\s"'<>\\]/.test(v)) return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !u.username && !u.password && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ? u.href : null
  } catch {
    return null
  }
}
/** Someone's party: only Pulse's own party pages (a Cloudflare quick tunnel and a random code). */
const partyLink = (v) => (typeof v === 'string' && /^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com\/p\/([0-9a-f]{8}|[0-9a-f]{16})$/.test(v) ? v : null)

/** A name as it looks: lower case, no accents or spaces, look-alike letters and digits made the
 *  same ("Nix", "nix", "Νix" with a Greek N and "N1X" all come out as "nlx"). */
const LOOK = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'l', ї: 'l', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'l', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w', ζ: 'z',
  0: 'o', 1: 'l', 2: 'z', 3: 'e', 4: 'a', 5: 's', 6: 'b', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'l', '|': 'l', i: 'l', ɡ: 'g', ı: 'l', ł: 'l', ø: 'o', đ: 'd', ß: 'ss'
}
// capitals first: a Greek "Ν" looks like N, though its small letter looks like v
const UPPER = { Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X', А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', І: 'I', Ј: 'J', Ѕ: 'S' }
const skeleton = (v) =>
  [...[...String(v ?? '').normalize('NFKD')].map((c) => UPPER[c] ?? c).join('').toLowerCase().replace(/[\u0300-\u036f]/g, '')]
    .map((c) => LOOK[c] ?? c)
    .join('')
    .replace(/[^a-z0-9]/g, '')

/** A few requests a minute per person (in this copy of the server; Cloudflare runs a few, so the
 *  real limit is a little higher, which is fine: it's against floods, not normal use). */
const hits = new Map()
function tooMany(key, limit, windowMs) {
  const now = Date.now()
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
  const over = list.length >= limit
  if (!over) list.push(now)
  hits.set(key, list)
  if (hits.size > 20_000) hits.clear()
  return over
}
const slowDown = () => json(429, { error: 'Too many requests. Try again in a minute.' })
const color = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null)
const spId = (v) => (typeof v === 'string' && /^[A-Za-z0-9]{10,40}$/.test(v) ? v : '')
const item = (x) => ({ id: spId(x?.id), uri: str(x?.uri, 80), name: str(x?.name, 200), subtitle: str(x?.subtitle, 200), image: img(x?.image, 200_000) })

function block(b) {
  const id = str(b?.id, 40) || 'b'
  switch (b?.type) {
    case 'text':
      return { id, type: 'text', title: str(b.title, 120), text: str(b.text, 4000) }
    case 'image':
      return img(b.src) ? { id, type: 'image', src: img(b.src), caption: str(b.caption, 300) } : null
    case 'wall': {
      // a wall of pictures: each with its size on the grid
      const sizes = ['auto', 'big', 'wide', 'tall', 'small']
      const images = (Array.isArray(b.images) ? b.images : [])
        .slice(0, 16)
        .map((x) => {
          const src = img(x?.src, 600_000)
          if (!src) return null
          const w = Number.isFinite(x?.w) ? Math.max(1, Math.min(10000, Math.round(x.w))) : 1
          const h = Number.isFinite(x?.h) ? Math.max(1, Math.min(10000, Math.round(x.h))) : 1
          return { src, w, h, size: sizes.includes(x?.size) ? x.size : 'auto' }
        })
        .filter(Boolean)
      return images.length ? { id, type: 'wall', title: str(b.title, 120), images } : null
    }
    case 'top-artists':
    case 'top-tracks':
    case 'stats':
      return { id, type: b.type }
    case 'game': {
      // the daily lyrics game's numbers
      const n = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0)
      return { id, type: 'game', played: n(b.played, 100000), streak: n(b.streak, 100000), bestStreak: n(b.bestStreak, 100000), best: n(b.best, 100000), avg: n(b.avg, 100), at: str(b.at, 10) }
    }
    case 'playlist':
      return spId(b.playlistId) ? { id, type: 'playlist', playlistId: spId(b.playlistId) } : null
    case 'favorites': {
      const kind = ['artist', 'album', 'track'].includes(b.kind) ? b.kind : 'track'
      return { id, type: 'favorites', title: str(b.title, 120), kind, items: (Array.isArray(b.items) ? b.items : []).slice(0, 24).map(item) }
    }
    default:
      return null
  }
}

function clean(id, body) {
  const p = body?.profile ?? {}
  const s = body?.snapshot ?? {}
  const colors = Array.isArray(p.customColors) ? p.customColors.slice(0, 4).map(color) : []
  return {
    id,
    displayName: str(p.displayName, 60).trim() || id,
    avatar: img(p.avatar),
    thumb: img(body?.thumb, 40_000),
    banner: img(p.banner, 1_500_000),
    bio: str(p.bio, 2000),
    tagline: str(p.tagline, 80),
    links: (Array.isArray(p.links) ? p.links : [])
      .slice(0, 6)
      .map((l) => (webLink(l?.url) ? { url: webLink(l.url) } : null))
      .filter(Boolean),
    anthem: p.anthem && spId(p.anthem.id) ? item(p.anthem) : null,
    bannerY: Number.isFinite(p.bannerY) ? Math.max(0, Math.min(100, Math.round(p.bannerY))) : 50,
    palette: str(p.palette, 40) || 'auto',
    customColors: colors.length === 4 && colors.every(Boolean) ? colors : null,
    blocks: (Array.isArray(p.blocks) ? p.blocks : []).slice(0, 30).map(block).filter(Boolean),
    snapshot: {
      topArtists: (Array.isArray(s.topArtists) ? s.topArtists : []).slice(0, 10).map(item),
      topTracks: (Array.isArray(s.topTracks) ? s.topTracks : []).slice(0, 10).map(item),
      minutes: Number.isFinite(s.minutes) ? Math.max(0, Math.round(s.minutes)) : null
    },
    updatedAt: Date.now()
  }
}

/* ---------- Spotify sign-in check ---------- */

const tokenCache = new Map()

/** Whose Spotify sign-in this is: { id, name } (their Spotify name), or null. */
async function who(req, env) {
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]{20,600})$/.exec(req.headers.get('authorization') || '')
  if (!m) return null
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(m[1]))
  const key = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  let hit = tokenCache.get(key)
  if (!hit || Date.now() - hit.at >= 10 * 60_000) {
    const res = await fetch('https://api.spotify.com/v1/me', { headers: { Authorization: `Bearer ${m[1]}` } })
    if (!res.ok) return null
    const me = await res.json()
    if (!ID.test(me?.id ?? '')) return null
    if (tokenCache.size > 2000) tokenCache.clear()
    hit = { id: me.id, name: str(me.display_name, 60).trim() || me.id, at: Date.now() }
    tokenCache.set(key, hit)
  }
  if (env) await markSeen(env, hit.id, hit.name)
  return hit
}
const whoIs = async (req, env) => (await who(req, env))?.id ?? null

/** Pulse just talked to the server for this person: they keep their Pulse badge for another
 *  30 days (written at most once an hour per person). */
const seenCache = new Map()
async function markSeen(env, id, name) {
  if (Date.now() - (seenCache.get(id) ?? 0) < 60 * 60_000) return
  seenCache.set(id, Date.now())
  if (seenCache.size > 5000) seenCache.clear()
  try {
    await hub(env, 'index.seen', { id, displayName: name })
  } catch (e) {
    console.warn('seen', e)
  }
}

/* ---------- Index (for search and badges) ---------- */

/** Everyone who published a Pulse profile: { id: { id, displayName, thumb, updatedAt } } */
const readIndex = (env) => hub(env, 'index.all')

const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()

/* ---------- Following and friends ---------- */
// You can follow anyone (a Spotify user id). Two people who follow each other are friends.
// "f:<id>" = { following: [ids], followers: [ids], meta: { id: { displayName, thumb } } }
// (meta: name and picture of people who don't use Pulse, as the follower's app saw them)

const MAX_FOLLOWING = 1000
const MAX_FOLLOWERS = 5000
const readFollows = (env, id) => hub(env, 'follows.get', { id })

/** Old KV records had friends / incoming / outgoing. */
function normFollows(f) {
  f = f ?? {}
  const following = new Set([...(f.following ?? []), ...(f.friends ?? []), ...(f.outgoing ?? [])])
  const followers = new Set([...(f.followers ?? []), ...(f.friends ?? []), ...(f.incoming ?? [])])
  return { following: [...following], followers: [...followers], meta: f.meta ?? {} }
}

/** Your lists, each person with name and picture, plus what the people you follow are playing. */
async function followsView(env, f, index) {
  const one = (id) => index[id] ?? { id, displayName: f.meta[id]?.displayName || id, thumb: f.meta[id]?.thumb ?? null, updatedAt: 0, pulse: false }
  const mark = (id) => ({ ...one(id), pulse: !!index[id] })
  const following = new Set(f.following)
  const followers = new Set(f.followers)
  return {
    friends: f.following.filter((x) => followers.has(x)).map(mark),
    incoming: f.followers.filter((x) => !following.has(x)).map(mark),
    outgoing: f.following.filter((x) => !followers.has(x)).map(mark),
    // everyone you follow who shares what they play (not only people already in the index)
    now: await hub(env, 'GET', { ids: f.following })
  }
}

async function friendsRoute(req, env, path) {
  const me = await whoIs(req, env)
  if (!me) return json(401, { error: 'Sign in with Spotify again.' })
  if (path === '/v1/friends' && req.method === 'GET') return json(200, await followsView(env, await readFollows(env, me), await readIndex(env)))

  const m = /^\/v1\/friends\/(follow|unfollow|dismiss)$/.exec(path)
  if (!m || req.method !== 'POST') return json(404, { error: 'Not found' })
  if (tooMany(`follow:${me}`, 30, 60_000)) return slowDown()
  const body = await req.json().catch(() => ({}))
  const other = typeof body?.id === 'string' ? body.id : ''
  if (!ID.test(other) || other === me) return json(400, { error: 'Bad request' })

  // done inside the Durable Object, so both people's lists change together
  const r = await hub(env, 'follows.act', {
    action: m[1],
    me,
    other,
    meta: { displayName: str(body.name, 60).trim() || other, thumb: img(body.image, 1000) }
  })
  if (r.error) return json(409, { error: r.error })
  return json(200, await followsView(env, r.mine, await readIndex(env)))
}

/* ---------- Live: what people are playing ---------- */
// Kept by one Durable Object (Workers KV allows too few writes a day for this).

async function hub(env, method, body = {}) {
  if (!env.PRESENCE) throw new Error('The PRESENCE Durable Object is missing (see wrangler.toml).')
  const stub = env.PRESENCE.get(env.PRESENCE.idFromName('everyone'))
  const res = await stub.fetch('https://presence/', { method: 'POST', body: JSON.stringify({ method, ...body }) })
  return res.json()
}

function cleanNow(b) {
  const t = b?.track
  const track =
    t && typeof t.uri === 'string' && /^spotify:(track|episode):[A-Za-z0-9]{10,40}$/.test(t.uri)
      ? {
          uri: t.uri,
          name: str(t.name, 200),
          artists: str(t.artists, 300),
          image: img(t.image, 1000),
          durationMs: Number.isFinite(t.durationMs) ? Math.max(0, Math.round(t.durationMs)) : 0
        }
      : null
  return {
    track,
    positionMs: Number.isFinite(b?.positionMs) ? Math.max(0, Math.round(b.positionMs)) : 0,
    paused: !!b?.paused,
    // their party link, when they have one on (others can join it)
    party: partyLink(b?.party),
    // who they're listening along with (that person sees it)
    with: typeof b?.with === 'string' && ID.test(b.with) ? b.with : null
  }
}

const URI = /^spotify:(track|episode|album|playlist|artist):[A-Za-z0-9]{10,40}$/
function cleanControl(a) {
  if (!a || typeof a !== 'object') return null
  if (a.action === 'toggle' || a.action === 'next' || a.action === 'previous') return { action: a.action }
  if (a.action === 'seek' && Number.isFinite(a.positionMs)) return { action: 'seek', positionMs: Math.max(0, Math.round(a.positionMs)) }
  if (a.action === 'play') {
    const uris = (Array.isArray(a.uris) ? a.uris : []).filter((u) => typeof u === 'string' && URI.test(u)).slice(0, 100)
    const contextUri = typeof a.contextUri === 'string' && URI.test(a.contextUri) ? a.contextUri : null
    const offsetUri = typeof a.offsetUri === 'string' && URI.test(a.offsetUri) ? a.offsetUri : null
    if (!uris.length && !contextUri) return null
    return { action: 'play', uris, contextUri, offsetUri }
  }
  return null
}

async function nowRoute(req, env, path) {
  const me = await whoIs(req, env)
  if (!me) return json(401, { error: 'Sign in with Spotify again.' })
  if (path === '/v1/now' && req.method === 'PUT') {
    if (tooMany(`now:${me}`, 40, 60_000)) return slowDown()
    await hub(env, 'PUT', { id: me, now: cleanNow(await req.json().catch(() => ({}))) })
    // the answer says who listens along with you right now
    return json(200, { ok: true, listeners: await hub(env, 'LISTENERS', { id: me }) })
  }
  if (path === '/v1/listeners' && req.method === 'GET') {
    return json(200, { listeners: await hub(env, 'LISTENERS', { id: me }) })
  }
  // Listening together: whoever listens along with someone can steer the music (play a song,
  // skip, pause, jump); the host's Pulse picks the requests up and plays them.
  if (path === '/v1/control' && req.method === 'POST') {
    if (tooMany(`ctrl:${me}`, 60, 60_000)) return slowDown()
    const b = await req.json().catch(() => ({}))
    const to = typeof b?.to === 'string' && ID.test(b.to) ? b.to : null
    const action = cleanControl(b?.action)
    if (!to || !action) return json(400, { error: 'Bad request' })
    const r = await hub(env, 'CTRL.PUSH', { from: me, to, action })
    return r.ok ? json(200, { ok: true }) : json(403, { error: 'You’re not listening with them.' })
  }
  if (path === '/v1/control' && req.method === 'GET') {
    return json(200, { controls: await hub(env, 'CTRL.TAKE', { id: me }) })
  }
  if (path === '/v1/now' && req.method === 'DELETE') {
    await hub(env, 'DELETE', { id: me })
    return json(200, { ok: true })
  }
  const m = /^\/v1\/now\/([^/]+)$/.exec(path)
  if (m && req.method === 'GET') {
    const id = decodeURIComponent(m[1])
    if (!ID.test(id)) return json(404, { error: 'Not found' })
    const mine = await readFollows(env, me)
    if (!mine.following.includes(id)) return json(403, { error: 'Follow them first.' })
    const now = await hub(env, 'GET', { ids: [id] })
    return json(200, { now: now[id] ?? null })
  }
  return json(404, { error: 'Not found' })
}

// One object for the whole server (idFromName('everyone')). Requests reach it one at a time,
// so read-change-write here can't be cut in half by someone else's request.
export class Presence {
  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
    this.mem = new Map()
    this.index = null
    // First start after the update: copy the user list and follows over from KV, once.
    ctx.blockConcurrencyWhile(() => this.migrate())
  }

  async migrate() {
    if (await this.ctx.storage.get('migrated:v2')) return
    const kv = this.env.PULSE
    if (kv) {
      const old = (await kv.get('index', 'json')) ?? {}
      const entries = Object.values(old).filter((e) => e && typeof e.id === 'string')
      for (let i = 0; i < entries.length; i += 128) {
        await this.ctx.storage.put(Object.fromEntries(entries.slice(i, i + 128).map((e) => [`i:${e.id}`, e])))
      }
      let cursor
      do {
        const page = await kv.list({ prefix: 'f:', cursor })
        for (const k of page.keys) {
          const f = await kv.get(k.name, 'json')
          if (f) await this.ctx.storage.put(k.name, normFollows(f))
        }
        cursor = page.list_complete ? undefined : page.cursor
      } while (cursor)
    }
    await this.ctx.storage.put('migrated:v2', Date.now())
  }

  async loadIndex() {
    if (!this.index) {
      this.index = new Map()
      for (const [k, v] of await this.ctx.storage.list({ prefix: 'i:' })) this.index.set(k.slice(2), v)
    }
    return this.index
  }

  async follows(id) {
    return normFollows(await this.ctx.storage.get(`f:${id}`))
  }

  async fetch(req) {
    const b = await req.json()
    const FRESH = 4 * 60_000
    switch (b.method) {
      /* what people play right now */
      case 'PUT': {
        const now = { ...b.now, at: Date.now() }
        this.mem.set(b.id, now)
        await this.ctx.storage.put(`n:${b.id}`, now)
        return Response.json({ ok: true })
      }
      case 'DELETE':
        this.mem.delete(b.id)
        await this.ctx.storage.delete(`n:${b.id}`)
        return Response.json({ ok: true })
      case 'GET': {
        const ids = (Array.isArray(b.ids) ? b.ids : []).slice(0, 1000)
        const missing = ids.filter((x) => !this.mem.has(x))
        for (let i = 0; i < missing.length; i += 128) {
          const got = await this.ctx.storage.get(missing.slice(i, i + 128).map((x) => `n:${x}`))
          for (const [k, v] of got) this.mem.set(k.slice(2), v)
        }
        const out = {}
        for (const id of ids) {
          const n = this.mem.get(id)
          if (n && Date.now() - n.at < FRESH) out[id] = n
        }
        return Response.json(out)
      }

      /* steering a shared session: only someone listening with that person can, and requests
         are kept a minute at most (the host's Pulse asks every few seconds) */
      case 'CTRL.PUSH': {
        const live = this.mem.get(b.from) ?? (await this.ctx.storage.get(`n:${b.from}`))
        if (live?.with !== b.to || Date.now() - live.at >= FRESH) return Response.json({ ok: false })
        if (!this.ctrl) this.ctrl = new Map()
        const list = (this.ctrl.get(b.to) ?? []).filter((c) => Date.now() - c.at < 60_000)
        list.push({ from: b.from, action: b.action, at: Date.now() })
        this.ctrl.set(b.to, list.slice(-10))
        return Response.json({ ok: true })
      }
      case 'CTRL.TAKE': {
        const list = (this.ctrl?.get(b.id) ?? []).filter((c) => Date.now() - c.at < 60_000)
        this.ctrl?.delete(b.id)
        if (!list.length) return Response.json([])
        const index = await this.loadIndex()
        return Response.json(list.map((c) => ({ from: c.from, name: index.get(c.from)?.displayName || c.from, action: c.action })))
      }

      /* people listening along with someone: everyone whose "with" is them, still sending */
      case 'LISTENERS': {
        const index = await this.loadIndex()
        const out = []
        for (const [k, n] of await this.ctx.storage.list({ prefix: 'n:' })) {
          const id = k.slice(2)
          const live = this.mem.get(id) ?? n
          if (live?.with !== b.id || Date.now() - live.at >= FRESH) continue
          const who = index.get(id)
          out.push({ id, displayName: who?.displayName || id, thumb: who?.thumb ?? null, track: live.track?.name ?? null })
        }
        return Response.json(out)
      }

      /* the list of Pulse users */
      // only people Pulse has seen in the last 30 days count
      case 'index.all':
        return Response.json(Object.fromEntries([...(await this.loadIndex())].filter(([, e]) => active(e))))
      case 'index.get': {
        const e = (await this.loadIndex()).get(b.id)
        return Response.json(active(e) ? e : null)
      }
      case 'index.set': {
        const index = await this.loadIndex()
        const e = { ...b.entry, seenAt: Date.now() }
        index.set(e.id, e)
        await this.ctx.storage.put(`i:${e.id}`, e)
        // publishing a profile undoes "don't show me as a Pulse user"
        await this.ctx.storage.delete(`o:${e.id}`)
        return Response.json({ ok: true })
      }
      // Pulse talked to the server for someone: keep (or give) them the badge for 30 more days,
      // unless they chose not to be shown (removed their profile)
      case 'index.seen': {
        const index = await this.loadIndex()
        const e = index.get(b.id)
        if (e) {
          if (Date.now() - (e.seenAt ?? 0) > 60 * 60_000) {
            e.seenAt = Date.now()
            await this.ctx.storage.put(`i:${b.id}`, e)
          }
        } else if (!(await this.ctx.storage.get(`o:${b.id}`))) {
          const fresh = { id: b.id, displayName: String(b.displayName || b.id).slice(0, 60), thumb: null, updatedAt: 0, seenAt: Date.now() }
          index.set(b.id, fresh)
          await this.ctx.storage.put(`i:${b.id}`, fresh)
        }
        return Response.json({ ok: true })
      }
      case 'index.del': {
        await this.ctx.storage.put(`o:${b.id}`, Date.now())
        const index = await this.loadIndex()
        index.delete(b.id)
        await this.ctx.storage.delete(`i:${b.id}`)
        return Response.json({ ok: true })
      }

      /* who follows whom */
      case 'follows.get':
        return Response.json(await this.follows(b.id))
      case 'follows.act': {
        const { me, other, action } = b
        const [mine, theirs] = await Promise.all([this.follows(me), this.follows(other)])
        const without = (list, id) => list.filter((x) => x !== id)
        if (action === 'follow') {
          if (!mine.following.includes(other)) {
            if (mine.following.length >= MAX_FOLLOWING) return Response.json({ error: 'You follow too many people.' })
            mine.following.push(other)
          }
          if (!theirs.followers.includes(me) && theirs.followers.length < MAX_FOLLOWERS) theirs.followers.push(me)
          mine.meta[other] = b.meta
        } else if (action === 'unfollow') {
          mine.following = without(mine.following, other)
          theirs.followers = without(theirs.followers, me)
          delete mine.meta[other]
        } else if (action === 'dismiss') {
          // remove someone who follows you
          mine.followers = without(mine.followers, other)
          theirs.following = without(theirs.following, me)
        }
        await this.ctx.storage.put({ [`f:${me}`]: mine, [`f:${other}`]: theirs })
        return Response.json({ mine })
      }
    }
    return Response.json({ error: 'Unknown method' }, { status: 400 })
  }
}

/* ---------- Routes ---------- */

async function handle(req, env) {
  const u = new URL(req.url)
  const path = u.pathname.replace(/\/+$/, '')
  const ip = req.headers.get('cf-connecting-ip') || 'unknown'
  // only a profile (with its pictures) is big; everything else fits in a few kilobytes
  const size = Number(req.headers.get('content-length') || 0)
  if (size > (path === '/v1/me' ? MAX_BODY : 64 * 1024)) return json(413, { error: 'Too big.' })

  if (path === '/v1/health') return json(200, { ok: true, profiles: Object.keys(await readIndex(env)).length })

  if (path === '/v1/me' && (req.method === 'PUT' || req.method === 'DELETE')) {
    const me = await who(req, env)
    if (!me) return json(401, { error: 'Sign in with Spotify again.' })
    const id = me.id
    if (tooMany(`me:${id}`, 20, 10 * 60_000)) return slowDown()
    if (req.method === 'DELETE') {
      await env.PULSE.delete(`p:${id}`)
      await hub(env, 'index.del', { id })
      return json(200, { ok: true })
    }
    const text = await req.text()
    if (text.length > MAX_BODY) return json(413, { error: 'The profile is too big. Use smaller pictures.' })
    let body
    try {
      body = JSON.parse(text || '{}')
    } catch {
      return json(400, { error: 'Bad request' })
    }
    const p = clean(id, body)
    // A name of your own can't look like someone else's ("Nix" vs "N1x" or "Νix" with a Greek
    // letter); your own Spotify name is always fine.
    const look = skeleton(p.displayName)
    if (look && look !== skeleton(me.name) && look !== skeleton(id)) {
      const taken = Object.values(await readIndex(env)).some((e) => e.id !== id && (skeleton(e.displayName) === look || skeleton(e.id) === look))
      if (taken) return json(409, { error: 'Someone on Pulse already goes by a name like that. Pick another one.' })
    }
    await env.PULSE.put(`p:${id}`, JSON.stringify(p))
    await hub(env, 'index.set', { entry: { id, displayName: p.displayName, thumb: p.thumb, updatedAt: p.updatedAt } })
    return json(200, { ok: true, updatedAt: p.updatedAt })
  }

  // someone's follow lists, for anyone signed in (like on Spotify)
  const fm = /^\/v1\/users\/([^/]+)\/follows$/.exec(path)
  if (fm && req.method === 'GET') {
    if (!(await whoIs(req, env))) return json(401, { error: 'Sign in with Spotify again.' })
    const id = decodeURIComponent(fm[1])
    if (!ID.test(id)) return json(404, { error: 'Not found' })
    const [f, index] = await Promise.all([readFollows(env, id), readIndex(env)])
    const one = (x) => (index[x] ? { ...index[x], pulse: true } : { id: x, displayName: f.meta[x]?.displayName || x, thumb: f.meta[x]?.thumb ?? null, updatedAt: 0, pulse: false })
    return json(200, { followers: f.followers.slice(0, 500).map(one), following: f.following.slice(0, 500).map(one) })
  }

  const m = /^\/v1\/users\/([^/]+)$/.exec(path)
  if (m && req.method === 'GET') {
    const id = decodeURIComponent(m[1])
    if (!ID.test(id)) return json(404, { error: 'Not a Pulse user.' })
    // the shortest edge cache KV allows, so a new banner or bio is seen within half a minute
    const [p, e] = await Promise.all([env.PULSE.get(`p:${id}`, { type: 'json', cacheTtl: 30 }), hub(env, 'index.get', { id })])
    // not seen for 30 days: not shown as a Pulse user (the profile comes back when they do)
    if (!e) return json(404, { error: 'Not a Pulse user.' })
    if (p) return json(200, p)
    // uses Pulse but hasn't published a profile yet: a bare one, for the badge
    return json(200, {
      id,
      displayName: e.displayName || id,
      avatar: null,
      thumb: e.thumb ?? null,
      banner: null,
      bio: '',
      tagline: '',
      links: [],
      anthem: null,
      bannerY: 50,
      palette: 'auto',
      customColors: null,
      blocks: [],
      snapshot: { topArtists: [], topTracks: [], minutes: null },
      updatedAt: e.updatedAt || e.seenAt || 0
    })
  }

  if (path === '/v1/lookup' && req.method === 'POST') {
    if (tooMany(`lookup:${ip}`, 60, 60_000)) return slowDown()
    const body = await req.json().catch(() => ({}))
    const ids = (Array.isArray(body?.ids) ? body.ids : []).slice(0, 100).filter((x) => typeof x === 'string' && ID.test(x))
    const index = ids.length ? await readIndex(env) : {}
    return json(200, { users: ids.filter((x) => index[x]).map((x) => index[x]) })
  }

  if (path === '/v1/search' && req.method === 'GET') {
    if (tooMany(`search:${ip}`, 60, 60_000)) return slowDown()
    const q = norm(u.searchParams.get('q')).replace(/^@/, '').slice(0, 60)
    if (q.length < 2) return json(200, { users: [] })
    const found = []
    for (const s of Object.values(await readIndex(env))) {
      const name = norm(s.displayName)
      const id = s.id.toLowerCase()
      const score = id === q ? 0 : name === q ? 1 : id.startsWith(q) || name.startsWith(q) ? 2 : name.includes(q) || id.includes(q) ? 3 : -1
      if (score >= 0) found.push([score, s])
    }
    found.sort((a, b) => a[0] - b[0] || b[1].updatedAt - a[1].updatedAt)
    return json(200, { users: found.slice(0, 20).map((x) => x[1]) })
  }

  if (path === '/v1/friends' || path.startsWith('/v1/friends/')) return friendsRoute(req, env, path)
  if (path === '/v1/now' || path.startsWith('/v1/now/') || path === '/v1/listeners') return nowRoute(req, env, path)

  return json(404, { error: 'Not found' })
}

export default {
  async fetch(req, env) {
    try {
      return await handle(req, env)
    } catch (e) {
      console.error(e)
      return json(500, { error: 'Something went wrong.' })
    }
  }
}
