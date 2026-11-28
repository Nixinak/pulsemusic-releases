// The daily games: one game a day, a streak of days in a row, and totals for your profile.
// Which game it is changes from day to day (never the same one two days running): Finish the
// Line, Name the Intro, Pixel Cover or Head to Head. Every game has five rounds. With "Charts and
// yours" (the default, Settings → Playback → Daily games) three come from the top 10 of Spotify's
// charts (worldwide and in the country of your Spotify account) and two from your own music (your
// most played and the biggest songs of artists you play); with "Only yours" all five are yours.
// Head to Head is always your own music. No artist comes twice in one game (Head to Head may
// bring one back when it runs short), and a chart song or album rests a week before it can come
// again, while there are others.
// Today's songs are picked once (the same all day, even after a restart) and prepared ahead,
// while Home shows, so the game starts at once. The charts and the artists' songs come from
// Spotify's public pages and lyrics from where the lyrics view gets them (no Web API cost); a
// chart song's album and cover cost one request the first time it's picked (then kept), your
// own most played two requests a day at most.
import { create } from 'zustand'
import * as sp from './spotify'
import { getLyrics, type SyncedLine } from './lyrics'
import { useProfile } from './profile'
import { ensureLikedIndex, useLikedIndex } from './likedIndex'
import type { PageTrack } from '@shared/types'
import { useApp } from './store'

export type GameId = 'line' | 'intro' | 'cover' | 'duel'

export const GAMES: Record<GameId, { name: string; blurb: string; short: string; kind: string }> = {
  line: {
    name: 'Finish the Line',
    blurb: 'Five lines, stopped mid-line. Type what comes next.',
    short: 'five lines, stopped mid-line',
    kind: 'Type the missing words'
  },
  intro: {
    name: 'Name the Intro',
    blurb: 'Five songs from the very first second. Every skip or miss plays a little more.',
    short: 'five songs from the first second',
    kind: 'Guess songs from 1 second'
  },
  cover: {
    name: 'Pixel Cover',
    blurb: 'Five album covers, starting as a few big pixels. Name the album before it clears.',
    short: 'five covers, a few pixels at a time',
    kind: 'Guess albums from pixels'
  },
  duel: {
    name: 'Head to Head',
    blurb: 'Two songs by artists you listen to. Pick the one with more plays on Spotify. It gets closer every round.',
    short: 'five duels, which song has more plays',
    kind: 'Pick the one with more plays'
  }
}

export const ROUNDS = 5

export interface Round {
  /** the song's id, and whether it came from the charts */
  id?: string
  chart?: boolean
  track: { uri: string; name: string; artists: { name: string }[] }
  image: string | null
  /** the lines sung just before, shown while it plays */
  before: SyncedLine[]
  line: SyncedLine
  /** where the line ends (the next line starts) */
  endMs: number
  shownWords: string[]
  hidden: string[]
}

/** One day's game: points and the most there were. */
export interface DayResult {
  /** which game it was (days from before there were several are Finish the Line) */
  game?: GameId
  score: number
  max: number
  /** rounds answered (a game left halfway still counts as played) */
  rounds: number
  /** Name the Intro and Pixel Cover: each round's tries, s = skipped, x = wrong, h = right.
   *  Head to Head: one string, a letter a duel (h = right, x = wrong). */
  marks?: string[]
}

export interface GameStats {
  played: number
  streak: number
  bestStreak: number
  best: number
  /** share of the words you got, over all games (0 to 100) */
  avg: number
  today: DayResult | null
}

const DAYS_KEY = 'pulse-ftl-days'
const ROUNDS_KEY = 'pulse-ftl-rounds-3'

/** Today's date where you are, as YYYY-MM-DD. */
export const dayKey = (d = new Date()): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const prevDay = (key: string): string => {
  const [y, m, d] = key.split('-').map(Number)
  return dayKey(new Date(y, m - 1, d - 1))
}

function readDays(): Record<string, DayResult> {
  try {
    return JSON.parse(localStorage.getItem(DAYS_KEY) ?? '{}') as Record<string, DayResult>
  } catch {
    return {}
  }
}

export const useDailyGame = create<{
  days: Record<string, DayResult>
  preparing: boolean
  open: boolean
  /** a practice game (any of them, as often as you like, counted nowhere) */
  practice: GameId | null
  /** counts practice games, so "Play again" starts a fresh one */
  practiceRun: number
}>(() => ({
  days: readDays(),
  preparing: false,
  open: false,
  practice: null,
  practiceRun: 0
}))
export const openDailyGame = (): void => useDailyGame.setState({ open: true, practice: null })
export const closeDailyGame = (): void => useDailyGame.setState({ open: false, practice: null })
/** Practice: open after today's game is played. New songs every time; nothing is recorded. */
export const openPractice = (game: GameId): void => useDailyGame.setState((s) => ({ open: true, practice: game, practiceRun: s.practiceRun + 1 }))
/** A seed that is different every practice game. */
export const practiceSeed = (): string => `practice-${Date.now()}-${Math.random()}`

const dayNumber = (key: string): number => {
  const [y, m, d] = key.split('-').map(Number)
  return Math.round(Date.UTC(y, m - 1, d) / 86400_000)
}
/** All the games, in the order the practice list shows them. */
export const ORDER: GameId[] = ['line', 'intro', 'cover', 'duel']
const K = ORDER.length
/** Every K days each game comes once, in a shuffled order. */
function blockOrder(block: number): GameId[] {
  const rnd = seeded(`pulse-games-${block}`)
  const list = ORDER.slice()
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}
/** The game of a day: random, the same for that day everywhere, never two days in a row. */
export function gameFor(key = dayKey()): GameId {
  const n = dayNumber(key)
  const b = Math.floor(n / K)
  let order = blockOrder(b)
  // the last of the block before stays last (only the first two ever swap), so this is safe
  if (order[0] === blockOrder(b - 1)[K - 1]) order = [order[1], order[0], ...order.slice(2)]
  return order[n - b * K]
}
/** Today's game: the one already played today, or the day's pick. */
export function todayGame(): GameId {
  const t = useDailyGame.getState().days[dayKey()]
  return t ? (t.game ?? 'line') : gameFor()
}
export const tomorrowGame = (): GameId => {
  const d = new Date()
  return gameFor(dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)))
}

/** The best score from before the game was daily (1.8.1), so it isn't lost. */
function oldBest(): number {
  try {
    return Number(localStorage.getItem('pulse-ftl-best') ?? 0) || 0
  } catch {
    return 0
  }
}

export function statsOf(days: Record<string, DayResult>): GameStats {
  const keys = Object.keys(days).sort()
  const today = dayKey()
  // the streak is alive while you played today or yesterday
  let streak = 0
  let k = days[today] ? today : prevDay(today)
  while (days[k]) {
    streak++
    k = prevDay(k)
  }
  let bestStreak = 0
  let run = 0
  let last = ''
  for (const key of keys) {
    run = last && prevDay(key) === last ? run + 1 : 1
    bestStreak = Math.max(bestStreak, run)
    last = key
  }
  const score = keys.reduce((n, key) => n + days[key].score, 0)
  const max = keys.reduce((n, key) => n + days[key].max, 0)
  return {
    played: keys.length,
    streak,
    bestStreak,
    best: keys.reduce((n, key) => Math.max(n, days[key].score), oldBest()),
    avg: max ? Math.round((score / max) * 100) : 0,
    today: days[today] ?? null
  }
}

/** Saves today's result (called after each round, so a game left halfway still counts). */
export function recordToday(result: DayResult): void {
  const days = { ...useDailyGame.getState().days, [dayKey()]: result }
  try {
    localStorage.setItem(DAYS_KEY, JSON.stringify(days))
  } catch {
    /* storage unavailable */
  }
  useDailyGame.setState({ days })
  syncProfileBlock()
}

/** The numbers a profile block carries (visitors only see these). */
export function blockNumbers(): { played: number; streak: number; bestStreak: number; best: number; avg: number; at: string } {
  const s = statsOf(useDailyGame.getState().days)
  // the day the streak was last kept up, so a visitor can tell a broken streak
  const last = Object.keys(useDailyGame.getState().days).sort().pop() ?? dayKey()
  return { played: s.played, streak: s.streak, bestStreak: s.bestStreak, best: s.best, avg: s.avg, at: last }
}

/** Keeps the numbers on your profile's game block current, so visitors see them too: after
 *  each game, when Pulse starts, and when the block is added (it used to fill in only after
 *  the next game, so a block added later showed zeros to everyone else). */
export function syncProfileBlock(): void {
  const { profile, update, loaded } = useProfile.getState()
  if (!loaded || !profile.blocks.some((b) => b.type === 'game')) return
  const n = blockNumbers()
  const same = profile.blocks.every(
    (b) =>
      b.type !== 'game' ||
      (b.played === n.played && b.streak === n.streak && b.bestStreak === n.bestStreak && b.best === n.best && b.avg === n.avg && b.at === n.at)
  )
  if (same) return
  update({ blocks: profile.blocks.map((b) => (b.type === 'game' ? { ...b, ...n } : b)) })
}
useProfile.subscribe((st, prev) => {
  if (st.loaded && (!prev.loaded || st.profile.blocks !== prev.profile.blocks)) syncProfileBlock()
})
syncProfileBlock()

/* ---------- today's lines ---------- */

const plain = (w: string): string =>
  w
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '')

/** The same random numbers all day: today's game doesn't change on a restart. */
function seeded(seed: string): () => number {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h ^= h >>> 16) >>> 0) / 4294967296
  }
}

/** The words of a line, a dash or other lone punctuation stuck to the word before it (or after
 *  it, at the start), so a blank is never just a "–" nobody can type. */
function wordsOf(text: string): string[] {
  const out: string[] = []
  for (const t of text.trim().split(/\s+/).filter(Boolean)) {
    if (plain(t) || !out.length) out.push(t)
    else out[out.length - 1] += ` ${t}`
  }
  // a line that starts with punctuation: it goes with the first real word
  if (out.length > 1 && !plain(out[0])) out.splice(0, 2, `${out[0]} ${out[1]}`)
  return out
}

/** A round saved before wordsOf: its blanks put together again the same way. */
function tidyRound(r: Round): Round {
  if ([...r.shownWords, ...r.hidden].every((w) => plain(w))) return r
  const n = r.hidden.filter((w) => plain(w)).length
  const all = wordsOf([...r.shownWords, ...r.hidden].join(' '))
  return n ? { ...r, shownWords: all.slice(0, -n), hidden: all.slice(-n) } : r
}

/** A line worth guessing: well into the song, 5 to 10 words, no ad-libs, with room after it. */
function pickLine(lines: SyncedLine[], rnd: () => number): number | null {
  const ok: number[] = []
  lines.forEach((l, i) => {
    const words = wordsOf(l.text)
    const next = lines[i + 1]
    if (i < 2 || l.timeMs < 15_000 || !next || next.timeMs - l.timeMs < 1800) return
    if (words.length < 5 || words.length > 10 || /[()[\]]/.test(l.text)) return
    if (!lines[i - 1]?.text.trim()) return
    ok.push(i)
  })
  return ok.length ? ok[Math.floor(rnd() * ok.length)] : null
}

/* ---------- today's songs ---------- */

/** A song as the games need it (small, so a day's list fits on disk). */
export interface PoolTrack {
  id: string
  uri: string
  name: string
  artists: string[]
  album: { id: string; uri: string; name: string }
  image: string | null
  durationMs: number
  artistIds?: string[]
  /** Spotify's all-time play count (the artists' big songs have one) */
  plays?: number
  /** Spotify's 0 to 100 score of how much it's played lately (your own most played have one) */
  popularity?: number
  /** a chart song: which chart and where on it */
  chart?: 'world' | 'country'
  rank?: number
  /** album, single or compilation */
  albumType?: string
}

const POOL_KEY = 'pulse-daily-pool-2'
const slimTrack = (t: import('./types').STrack): PoolTrack => ({
  id: t.id,
  uri: t.uri,
  name: t.name,
  artists: t.artists.map((a) => a.name),
  artistIds: t.artists.map((a) => a.id),
  album: { id: t.album?.id ?? '', uri: t.album?.uri ?? '', name: t.album?.name ?? '' },
  image: sp.pickImage(t.album?.images, 640),
  durationMs: t.duration_ms,
  albumType: t.album?.album_type,
  popularity: t.popularity
})
const pageTrack = (t: PageTrack): PoolTrack => ({
  id: t.id,
  uri: t.uri,
  name: t.name,
  artists: t.artists.map((a) => a.name),
  artistIds: t.artists.map((a) => a.id),
  album: { id: t.album?.id ?? '', uri: t.album?.uri ?? '', name: t.album?.name ?? '' },
  image: t.album?.image ?? null,
  durationMs: t.durationMs,
  plays: t.playcount || undefined
})

/* ---------- your own music ---------- */

/** How many of the artists you play give their biggest songs each day (a different handful
 *  every day), how many songs each, and how many of your own most played go in beside them. */
const HIT_ARTISTS = 12
const HITS_EACH = 6
const OWN_SONGS = 25
/** The artists' pages load one at a time in the background (a few seconds each, then kept for
 *  a week). Today's list waits this long for them, then goes with what's there. */
const HIT_WAIT = 12_000

/** The artists' biggest songs, from their public Spotify pages: `now` holds what loaded within
 *  the wait, `all` the whole lot once every page is in (the loads go on after the wait, and the
 *  pages are kept for a week). */
async function artistHits(ids: string[]): Promise<{ now: PoolTrack[]; all: Promise<PoolTrack[]> }> {
  const pages: PageTrack[][] = []
  const toPool = (): PoolTrack[] =>
    pages
      .flat()
      .filter((t) => t.id && t.uri && t.durationMs)
      .map(pageTrack)
  const all = (async () => {
    for (const id of ids) {
      const page = await window.pulse?.artistPage?.(id).catch(() => null)
      pages.push((page?.topTracks ?? []).slice(0, HITS_EACH))
    }
    return toPool()
  })()
  await Promise.race([all, new Promise((r) => setTimeout(r, HIT_WAIT))])
  return { now: toPool(), all }
}

let owning: Promise<PoolTrack[]> | null = null
/** Today's own list once every artist page has loaded (or failed), while that's under way. */
let owningAll: Promise<PoolTrack[]> | null = null
const saveOwn = (day: string, tracks: PoolTrack[], complete: boolean): void => {
  if (tracks.length < 8) return
  try {
    localStorage.setItem(POOL_KEY, JSON.stringify({ day, tracks, complete }))
  } catch {
    /* storage unavailable */
  }
}
/** Your side of today's songs, read once a day: your own most played (last weeks first) and
 *  the biggest songs of artists you play. It answers after a short wait for the artists' pages
 *  and fills in the rest when they've all loaded; a list saved before that (Pulse closed
 *  halfway) is read again next time. */
export function ownPool(): Promise<PoolTrack[]> {
  const today = dayKey()
  try {
    const saved = JSON.parse(localStorage.getItem(POOL_KEY) ?? 'null') as { day: string; tracks: PoolTrack[]; complete?: boolean } | null
    if (saved?.day === today && saved.tracks.length >= 8 && (saved.complete || owningAll)) return Promise.resolve(saved.tracks)
  } catch {
    /* read again below */
  }
  owning ??= (async () => {
    const [short, mid] = await Promise.all([sp.getTopTracks('short_term', 20).catch(() => null), sp.getTopTracks('medium_term', 50).catch(() => null)])
    const own = [...(short?.items ?? []), ...(mid?.items ?? [])]
      .filter((t, i, l) => t?.id && !t.is_local && l.findIndex((x) => x.id === t.id) === i)
      .map(slimTrack)
    // the artists you play, most played first; today's handful picked from the first thirty
    const artists = [...new Set(own.flatMap((t) => t.artistIds ?? []).filter(Boolean))].slice(0, 30)
    const hits = await artistHits(shuffled(artists, seeded(`${today}-artists`)).slice(0, HIT_ARTISTS))
    const join = (list: PoolTrack[]): PoolTrack[] => [...own.slice(0, OWN_SONGS), ...list].filter((t, i, l) => l.findIndex((x) => x.id === t.id) === i)
    const tracks = join(hits.now)
    saveOwn(today, tracks, false)
    owningAll = hits.all
      .then((full) => {
        const done = join(full)
        saveOwn(today, done, true)
        return done
      })
      .catch(() => tracks)
      .finally(() => {
        owningAll = null
      })
    return tracks
  })().finally(() => {
    owning = null
  })
  return owning
}
/** Your own list with every artist page in (waits for the ones still loading). */
async function ownPoolComplete(): Promise<PoolTrack[]> {
  const now = await ownPool()
  return owningAll ? owningAll : now
}

/* ---------- the charts ---------- */

/** Spotify's own Top 50 lists, read from their public pages: worldwide, and the country of your
 *  Spotify account where Pulse knows its list (others get the worldwide one alone). A list
 *  whose page doesn't say Top 50 is left out, so a changed one can't bring in something else. */
const WORLD_TOP = '37i9dQZEVXbMDoHDwVN2tF'
const COUNTRY_TOP: Record<string, string> = {
  CZ: '37i9dQZEVXbIP3c3fqVrJY',
  SK: '37i9dQZEVXbKIVTPX9a2Sb',
  PL: '37i9dQZEVXbN6itCcaL3Tt',
  DE: '37i9dQZEVXbJiZcmkrIHGU',
  AT: '37i9dQZEVXbKNHh6NIXu36',
  GB: '37i9dQZEVXbLnolsZ8PSNw',
  US: '37i9dQZEVXbLRQDuF5jeBp'
}
/** The top of a chart the games take from, and how far down they go when the top songs all
 *  came in the last week. */
const TOP = 10
const DEEP = 25
/** A chart song or album isn't picked again for this many days, while others are left. */
const REST_DAYS = 7
/** Of the five rounds, how many come from the charts; the rest are from your own music. */
const CHART_ROUNDS = 3
/** At most this many chart songs are looked up (album, cover) for one game. */
const MAX_LOOKUPS = 12

/** Which songs the games take (Settings → Playback → Daily games): today's charts and your own
 *  music, or only your own. */
export type GameSongs = 'all' | 'mine'
export const gameSongs = (): GameSongs => (useApp.getState().settings.gameSongs === 'mine' ? 'mine' : 'all')
export const setGameSongs = (gameSongs: GameSongs): Promise<void> => useApp.getState().updateSettings({ gameSongs })
/** A game's two sources and how many rounds the charts give (none with "Only yours"). */
async function sources(): Promise<{ charts: ChartSong[]; own: PoolTrack[]; fromCharts: number }> {
  const mine = gameSongs() === 'mine'
  const [charts, own] = await Promise.all([mine ? Promise.resolve([]) : todayCharts().catch(() => []), ownPool().catch(() => [])])
  return { charts, own, fromCharts: mine ? 0 : CHART_ROUNDS }
}

export interface ChartSong {
  id: string
  uri: string
  name: string
  artists: string[]
  durationMs: number
  rank: number
  chart: 'world' | 'country'
}

const CHARTS_KEY = 'pulse-daily-charts'
let charting: Promise<ChartSong[]> | null = null
/** Today's charts, read once a day: worldwide and your country, one list, best rank first. */
export function todayCharts(): Promise<ChartSong[]> {
  const today = dayKey()
  const cc = (useApp.getState().me?.country ?? '').toUpperCase()
  try {
    const saved = JSON.parse(localStorage.getItem(CHARTS_KEY) ?? 'null') as { day: string; cc: string; songs: ChartSong[] } | null
    if (saved?.day === today && saved.cc === cc && saved.songs.length) return Promise.resolve(saved.songs)
  } catch {
    /* read again below */
  }
  charting ??= (async () => {
    const read = async (id: string, chart: ChartSong['chart']): Promise<ChartSong[]> => {
      const list = await window.pulse?.people?.embedPlaylist(id).catch(() => null)
      if (!list || !/top\s*50|top songs/i.test(list.name)) return []
      return list.tracks
        .filter((t) => t.id && t.uri && t.durationMs)
        .slice(0, 50)
        .map((t, i) => ({ id: t.id, uri: t.uri, name: t.name, artists: t.artists, durationMs: t.durationMs, rank: i + 1, chart }))
    }
    const [world, country] = await Promise.all([read(WORLD_TOP, 'world'), COUNTRY_TOP[cc] ? read(COUNTRY_TOP[cc], 'country') : Promise.resolve([])])
    // one list, the two charts taking turns: world #1, your country's #1, world #2…
    const songs: ChartSong[] = []
    for (let i = 0; i < 50; i++) for (const s of [world[i], country[i]]) if (s && !songs.some((o) => o.id === s.id)) songs.push(s)
    if (songs.length)
      try {
        localStorage.setItem(CHARTS_KEY, JSON.stringify({ day: today, cc, songs }))
      } catch {
        /* storage unavailable */
      }
    return songs
  })().finally(() => {
    charting = null
  })
  return charting
}

const chartTrack = (s: ChartSong): PoolTrack => ({
  id: s.id,
  uri: s.uri,
  name: s.name,
  artists: s.artists,
  album: { id: '', uri: '', name: '' },
  image: null,
  durationMs: s.durationMs,
  chart: s.chart,
  rank: s.rank
})

/** Chart songs looked up once (album, cover, artists), kept on disk: songs don't change. */
const DETAILS_KEY = 'pulse-game-tracks'
type Detail = PoolTrack & { at: number }
let details: Record<string, Detail> = (() => {
  try {
    return JSON.parse(localStorage.getItem(DETAILS_KEY) ?? '{}') as Record<string, Detail>
  } catch {
    return {}
  }
})()
function saveDetails(): void {
  const keys = Object.keys(details)
  // the newest 400 are plenty (the charts move slowly)
  if (keys.length > 400)
    details = Object.fromEntries(
      keys
        .sort((a, b) => details[b].at - details[a].at)
        .slice(0, 400)
        .map((k) => [k, details[k]])
    )
  try {
    localStorage.setItem(DETAILS_KEY, JSON.stringify(details))
  } catch {
    /* storage unavailable */
  }
}
/** A chart song with its album, cover and artists: from disk, or one request the first time. */
async function detailed(t: PoolTrack): Promise<PoolTrack | null> {
  const known = details[t.id]
  if (known) return { ...known, chart: t.chart, rank: t.rank }
  try {
    const full = slimTrack(await sp.getTrack(t.id))
    details[t.id] = { ...full, at: Date.now() }
    saveDetails()
    return { ...full, chart: t.chart, rank: t.rank }
  } catch {
    return null
  }
}
/** What the daily games took from the charts, by day: a chart song (its id) or album
 *  ("album:" and its id) rests a week before it's picked again. */
const SEEN_KEY = 'pulse-daily-seen'
function recentlySeen(): Record<string, string> {
  const today = dayKey()
  const from = dayKey(new Date(Date.now() - REST_DAYS * 86400_000))
  try {
    const all = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Record<string, string>
    // today's own picks don't count, so the day's game comes out the same every time
    return Object.fromEntries(Object.entries(all).filter(([, d]) => d < today && d >= from))
  } catch {
    return {}
  }
}
function markSeen(keys: string[]): void {
  if (!keys.length) return
  const today = dayKey()
  const from = dayKey(new Date(Date.now() - 30 * 86400_000))
  try {
    const all = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Record<string, string>
    for (const k of keys) all[k] = today
    localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(Object.entries(all).filter(([, d]) => d >= from))))
  } catch {
    /* storage unavailable */
  }
}

/** The chart songs in the order a game tries them: the top 10s (worldwide and your country) in
 *  a random order, then (when those all came in the last week) places 11 to 25, then the top
 *  10s again, longest ago first. Practice goes by none of that: any of the top 25, at random. */
function chartOrder(songs: ChartSong[], rnd: () => number, daily: boolean): PoolTrack[] {
  if (!daily)
    return shuffled(
      songs.filter((s) => s.rank <= DEEP),
      rnd
    ).map(chartTrack)
  const seen = recentlySeen()
  const top = songs.filter((s) => s.rank <= TOP)
  const deep = songs.filter((s) => s.rank > TOP && s.rank <= DEEP)
  const fresh = (l: ChartSong[]): ChartSong[] =>
    shuffled(
      l.filter((s) => !seen[s.id]),
      rnd
    )
  const stale = top.filter((s) => seen[s.id]).sort((a, b) => (seen[a.id] < seen[b.id] ? -1 : 1))
  return [...fresh(top), ...fresh(deep), ...stale].map(chartTrack)
}

let pooling: Promise<PoolTrack[]> | null = null
/** All of today's songs: the charts (looked-up ones with their covers) and your own. Guesses
 *  are picked from these and your liked songs. */
export function todayPool(): Promise<PoolTrack[]> {
  pooling ??= (async () => {
    const { charts, own } = await sources()
    const chart = charts.map((s) => (details[s.id] ? { ...details[s.id], chart: s.chart, rank: s.rank } : chartTrack(s)))
    return [...chart, ...own].filter((t, i, l) => l.findIndex((x) => x.id === t.id) === i)
  })().finally(() => {
    pooling = null
  })
  return pooling
}

function shuffled<T>(list: T[], rnd: () => number): T[] {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** A title without its version: "Song - Remastered 2011" and "Song (feat. X)" are "song". */
export const baseTitle = (name: string): string => plain(name.replace(/\s+[-–—]\s+.*$/, '').replace(/\s*[([].*$/, ''))

/** Two songs share an artist (any of them, features too). */
const sameArtist = (a: string[], b: string[]): boolean => a.some((x) => b.some((y) => plain(x) === plain(y)))

/** Picks a game's songs: from each list (in its order) as many as it wants, every one by
 *  artists not yet in the game and fitting (`fits`: no second version of a song already in…).
 *  Short, it takes anything new from any of the lists; only a tiny library then gets an artist
 *  twice, so a game always has its rounds. */
function pickMix<T>(groups: { list: T[]; want: number }[], count: number, artistsOf: (t: T) => string[], fits: (t: T, chosen: T[]) => boolean): T[] {
  const chosen: T[] = []
  const take = (list: T[], want: number, strict: boolean): void => {
    for (const t of list) {
      if (want <= 0 || chosen.length >= count) return
      if (chosen.includes(t) || !fits(t, chosen)) continue
      if (strict && chosen.some((c) => sameArtist(artistsOf(t), artistsOf(c)))) continue
      chosen.push(t)
      want--
    }
  }
  for (const g of groups) take(g.list, g.want, true)
  const all = groups.flatMap((g) => g.list)
  take(all, count - chosen.length, true)
  take(all, count - chosen.length, false)
  return chosen
}

/** A daily game's picks, kept for the day: the same songs every time it opens, and the chart
 *  songs marked as used only once. Practice picks anew every time. */
const PICKS_KEY = 'pulse-daily-picks'
async function dayPicks<T>(game: GameId, daily: boolean, pick: () => Promise<T[]>, seenOf: (list: T[]) => string[], mode: string = gameSongs()): Promise<T[]> {
  if (!daily) return pick()
  const today = dayKey()
  try {
    const saved = JSON.parse(localStorage.getItem(PICKS_KEY) ?? 'null') as { day: string; game: GameId; mode?: string; list: T[] } | null
    // picked again when the choice of songs changed before the game was played
    if (saved?.day === today && saved.game === game && saved.mode === mode && saved.list.length >= ROUNDS) return saved.list
  } catch {
    /* picked again below */
  }
  const list = await pick()
  if (list.length >= ROUNDS) {
    markSeen(seenOf(list))
    try {
      localStorage.setItem(PICKS_KEY, JSON.stringify({ day: today, game, mode, list }))
    } catch {
      /* storage unavailable */
    }
  }
  return list
}

export const INTRO_ROUNDS = 5
export const COVER_ROUNDS = 5

/** Name the Intro: three songs from the charts' top 10s and two of your own, the same all day. */
export function introRounds(seed?: string): Promise<PoolTrack[]> {
  const daily = !seed
  return dayPicks(
    'intro',
    daily,
    async () => {
      const rnd = seeded(seed ?? `${dayKey()}-intro`)
      const { charts, own, fromCharts } = await sources()
      // long enough for the pieces, and not a second version of a song already in
      const fits = (t: PoolTrack, out: PoolTrack[]): boolean =>
        t.durationMs >= 45_000 && !out.some((o) => o.id === t.id || baseTitle(o.name) === baseTitle(t.name))
      const chosen = pickMix(
        [
          { list: chartOrder(charts, rnd, daily), want: fromCharts },
          { list: shuffled(own, rnd), want: INTRO_ROUNDS - fromCharts }
        ],
        INTRO_ROUNDS,
        (t) => t.artists,
        fits
      )
      // the chart songs get their covers (shown when you've got it)
      const full = await Promise.all(chosen.map(async (t) => (t.chart ? ((await detailed(t)) ?? t) : t)))
      return shuffled(full, rnd)
    },
    (list) => list.filter((t) => t.chart).map((t) => t.id)
  )
}

/** Pixel Cover: three albums behind the charts' top 10s (real albums before singles, where
 *  there are) and two of your own, the same all day. */
export function coverRounds(seed?: string): Promise<PoolTrack[]> {
  const daily = !seed
  return dayPicks(
    'cover',
    daily,
    async () => {
      const rnd = seeded(seed ?? `${dayKey()}-cover`)
      const { charts, own, fromCharts } = await sources()
      const seen = daily ? recentlySeen() : {}
      // the chart songs' albums, looked up in order until there are enough new ones
      const fresh: PoolTrack[] = []
      const rested: PoolTrack[] = []
      let lookups = 0
      for (const s of chartOrder(charts, rnd, daily)) {
        if (fresh.filter((t, i, l) => !l.slice(0, i).some((o) => sameArtist(o.artists, t.artists))).length >= fromCharts + 2) break
        if (!details[s.id] && ++lookups > MAX_LOOKUPS) break
        const t = await detailed(s)
        if (!t?.image || !t.album.id || [...fresh, ...rested].some((o) => o.album.id === t.album.id)) continue
        ;(seen[`album:${t.album.id}`] ? rested : fresh).push(t)
      }
      const albumsFirst = [...fresh.filter((t) => t.albumType === 'album'), ...fresh.filter((t) => t.albumType !== 'album'), ...rested]
      const fits = (t: PoolTrack, out: PoolTrack[]): boolean =>
        !!t.image && !!t.album.id && !!t.album.name && !out.some((o) => o.album.id === t.album.id || plain(o.album.name) === plain(t.album.name))
      const chosen = pickMix(
        [
          { list: albumsFirst, want: fromCharts },
          { list: shuffled(own, rnd), want: COVER_ROUNDS - fromCharts }
        ],
        COVER_ROUNDS,
        (t) => t.artists,
        fits
      )
      return shuffled(chosen, rnd)
    },
    (list) => list.filter((t) => t.chart).map((t) => `album:${t.album.id}`)
  )
}

/** Head to Head: two songs a duel, the same all day, always from your own music (the biggest
 *  songs of artists you play and your own most played). You pick the one with more plays on
 *  Spotify, as the artists' pages show them; when those pages can't be read, the one Spotify
 *  rates more popular (its 0 to 100 score of how much a song is played lately) instead, so the
 *  game always comes. The first duels are far apart, the last ones close. Every song is by a
 *  different artist while there are enough; then an artist may come back in another duel. */
export interface Duel {
  a: PoolTrack
  b: PoolTrack
  /** what the duel compares (duels saved before this compared plays) */
  by?: 'plays' | 'popularity'
}
/** The number a duel compares. */
export const duelValue = (d: Duel, t: PoolTrack): number => ((d.by ?? 'plays') === 'plays' ? (t.plays ?? 0) : (t.popularity ?? 0))
/** From the first duel to the last, how far apart the two songs are: by plays, how many times
 *  the bigger one's are the smaller one's; by popularity, how many points apart they are. */
const RATIOS: [number, number][] = [
  [2.5, Infinity],
  [1.7, 3],
  [1.35, 2],
  [1.15, 1.5],
  [1, 1.2]
]
const POINT_GAPS: [number, number][] = [
  [25, 100],
  [15, 30],
  [9, 18],
  [4, 10],
  [1, 5]
]
export const DUEL_ROUNDS = RATIOS.length
/** How long a duel waits for the artists' pages still loading before it goes by popularity. */
const PLAYS_WAIT = 25_000
export function duelRounds(seed?: string): Promise<Duel[]> {
  const daily = !seed
  return dayPicks(
    'duel',
    daily,
    async () => {
      const rnd = seeded(seed ?? `${dayKey()}-duel`)
      const withPlays = (l: PoolTrack[]): PoolTrack[] => l.filter((t) => t.plays)
      let own = await ownPool().catch(() => [] as PoolTrack[])
      // a few play counts but not enough yet: wait for the artist pages still loading (none at
      // all means the pages aren't loading right now, so it goes by popularity at once)
      const some = withPlays(own).length
      if (some > 0 && some < DUEL_ROUNDS * 2)
        own = await Promise.race([ownPoolComplete().catch(() => own), new Promise<PoolTrack[]>((r) => setTimeout(() => r(own), PLAYS_WAIT))])
      const by: 'plays' | 'popularity' = withPlays(own).length >= DUEL_ROUNDS * 2 ? 'plays' : 'popularity'
      const value = (t: PoolTrack): number => (by === 'plays' ? (t.plays ?? 0) : (t.popularity ?? 0))
      const counted = shuffled(
        own.filter((t) => value(t) > 0),
        rnd
      )
      const out: Duel[] = []
      const used = (t: PoolTrack): boolean => out.some((d) => d.a.id === t.id || d.b.id === t.id)
      const inGame = (t: PoolTrack): boolean => out.some((d) => sameArtist(t.artists, d.a.artists) || sameArtist(t.artists, d.b.artists))
      const gap = (x: PoolTrack, y: PoolTrack): number =>
        by === 'plays' ? Math.max(value(x), value(y)) / Math.max(1, Math.min(value(x), value(y))) : Math.abs(value(x) - value(y))
      for (const [lo, hi] of by === 'plays' ? RATIOS : POINT_GAPS) {
        let pair: [PoolTrack, PoolTrack] | null = null
        // new artists at the right distance, then new artists at any, then (only when the new
        // ones ran out) an artist again; never one artist against itself, never a tie
        for (const [fresh, close] of [
          [true, true],
          [true, false],
          [false, true],
          [false, false]
        ]) {
          for (const a of counted) {
            if (used(a) || (fresh && inGame(a))) continue
            const b = counted.find(
              (t) =>
                t !== a &&
                !used(t) &&
                !(fresh && inGame(t)) &&
                !sameArtist(t.artists, a.artists) &&
                value(t) !== value(a) &&
                (!close || (gap(a, t) >= lo && gap(a, t) <= hi))
            )
            if (b) {
              pair = [a, b]
              break
            }
          }
          if (pair) break
        }
        if (!pair) break
        // which side the bigger one is on is random too
        out.push(rnd() < 0.5 ? { a: pair[0], b: pair[1], by } : { a: pair[1], b: pair[0], by })
      }
      return out
    },
    () => [],
    'own'
  )
}

/** Reads your liked songs in (cheaply, see likedIndex), so guesses can be any of them. */
export const ensureGuessIndex = (): void => void ensureLikedIndex().catch(() => null)

/** Everything a guess can be picked from: today's songs and your liked songs. The answer is
 *  always in there, among many others, so the list doesn't give it away. */
export function guessPool(today: PoolTrack[]): PoolTrack[] {
  const liked = useLikedIndex.getState().index?.items ?? []
  const seen = new Set<string>()
  const out: PoolTrack[] = []
  for (const t of [...today, ...liked.filter((x) => x?.id && x.type === 'track').map(slimTrack)]) {
    if (seen.has(t.id)) continue
    seen.add(t.id)
    out.push(t)
  }
  return out
}

/** A Finish the Line round from a song's lyrics, or none when no line fits. */
function lineRound(t: PoolTrack, lines: SyncedLine[], rnd: () => number): Round | null {
  const i = pickLine(lines, rnd)
  if (i === null) return null
  const line = lines[i]
  const words = wordsOf(line.text)
  // about half the line is blank: 3 words of 5 or 6, 4 of 7 and more
  const n = Math.min(4, Math.max(2, Math.ceil(words.length / 2)))
  return {
    id: t.id,
    chart: !!t.chart,
    track: { uri: t.uri, name: t.name, artists: t.artists.map((name) => ({ name })) },
    image: t.image,
    // only the line before is shown (you still hear a little more)
    before: lines.slice(Math.max(0, i - 1), i).filter((l) => l.text.trim()),
    line,
    endMs: lines[i + 1].timeMs,
    shownWords: words.slice(0, -n),
    hidden: words.slice(-n)
  }
}

/** Finish the Line's five lines: three from the charts' top 10s and two from your own music (or
 *  all five yours), each by a different artist. Lyrics are read six songs at a time until there
 *  are enough. */
async function lineRounds(seed: string, daily: boolean): Promise<Round[]> {
  const rnd = seeded(seed)
  const { charts, own, fromCharts } = await sources()
  const chartList = chartOrder(charts, rnd, daily)
  const ownList = shuffled(own, rnd)
  const out: Round[] = []
  const songOf = new Map<string, PoolTrack>()
  const artistsOf = (r: Round): string[] => r.track.artists.map((a) => a.name)
  const clash = (t: PoolTrack, strict: boolean): boolean =>
    out.some((r) => r.track.uri === t.uri || baseTitle(r.track.name) === baseTitle(t.name) || (strict && sameArtist(t.artists, artistsOf(r))))
  const collect = async (list: PoolTrack[], want: number, strict = true): Promise<void> => {
    let got = 0
    let at = 0
    while (at < list.length && got < want && out.length < ROUNDS) {
      const batch: PoolTrack[] = []
      while (batch.length < 6 && at < list.length) {
        const t = list[at++]
        if (!clash(t, strict) && !(strict && batch.some((b) => sameArtist(b.artists, t.artists)))) batch.push(t)
      }
      const found = await Promise.all(
        batch.map((t) => getLyrics({ id: t.id, name: t.name, artists: t.artists, album: t.album.name, durationMs: t.durationMs }).catch(() => null))
      )
      batch.forEach((t, k) => {
        const lyr = found[k]
        if (got >= want || out.length >= ROUNDS || lyr?.kind !== 'synced' || clash(t, strict)) return
        const r = lineRound(t, lyr.lines, rnd)
        if (!r) return
        out.push(r)
        songOf.set(t.id, t)
        got++
      })
    }
  }
  await collect(chartList, fromCharts)
  await collect(ownList, ROUNDS - out.length)
  // short (songs without timed lyrics): anything new, then, only for a tiny library, an artist twice
  if (out.length < ROUNDS) await collect([...chartList, ...ownList], ROUNDS - out.length)
  if (out.length < ROUNDS) await collect([...chartList, ...ownList], ROUNDS - out.length, false)
  // the chart songs get their covers (behind the round)
  for (const r of out) {
    const t = r.id ? songOf.get(r.id) : undefined
    if (r.chart && !r.image && t) r.image = (await detailed(t))?.image ?? null
  }
  if (daily) markSeen(out.filter((r) => r.chart && r.id).map((r) => r.id!))
  return shuffled(out, rnd)
}

/** Five new lines for practice (nothing saved). */
export const practiceLineRounds = (): Promise<Round[]> => lineRounds(practiceSeed(), false)

let preparing: Promise<Round[]> | null = null

/** Finish the Line's rounds: from disk when already picked, otherwise picked now (lyrics read
 *  six songs at a time, so it takes a few seconds, not a minute). */
export function todayRounds(): Promise<Round[]> {
  const today = dayKey()
  try {
    const saved = JSON.parse(localStorage.getItem(ROUNDS_KEY) ?? 'null') as { day: string; mode?: string; rounds: Round[] } | null
    if (saved?.day === today && saved.mode === gameSongs() && saved.rounds.length >= ROUNDS) return Promise.resolve(saved.rounds.map(tidyRound))
  } catch {
    /* picked again below */
  }
  preparing ??= (async () => {
    useDailyGame.setState({ preparing: true })
    const out = await lineRounds(today, true)
    if (out.length >= ROUNDS)
      try {
        localStorage.setItem(ROUNDS_KEY, JSON.stringify({ day: today, mode: gameSongs(), rounds: out }))
      } catch {
        /* storage unavailable */
      }
    return out
  })().finally(() => {
    preparing = null
    useDailyGame.setState({ preparing: false })
  })
  return preparing
}

/** Gets today's game ready in the background (Home calls it), so Play starts at once. */
export function prepareToday(): void {
  if (statsOf(useDailyGame.getState().days).today) return
  const game = gameFor()
  if (game === 'line') return void todayRounds().catch(() => null)
  useDailyGame.setState({ preparing: true })
  if (game === 'duel')
    return void duelRounds()
      .then((list) => {
        // the covers load now, so the first duel shows at once
        for (const d of list) for (const t of [d.a, d.b]) if (t.image) new Image().src = t.image
      })
      .catch(() => null)
      .finally(() => useDailyGame.setState({ preparing: false }))
  void ensureLikedIndex()
  void (game === 'intro' ? introRounds() : coverRounds())
    .then((list) => {
      // the covers load now, so the first pixels show at once
      if (game === 'cover') for (const t of list) if (t.image) new Image().src = t.image
    })
    .catch(() => null)
    .finally(() => useDailyGame.setState({ preparing: false }))
}

export { plain as plainWord }

/** A word with spoken and written forms made the same, so a guess in spoken Czech still
 *  counts: cítím = cejtim, mého = mýho = mejho, být = bejt, okno = vokno; y = i, a double
 *  letter is one, and an English "goin'" is "going". Compare it besides plainWord, not
 *  instead of it: typing without accents (meho for mého) is plainWord's job. */
export function looseWord(w: string): string {
  const spoken = w.toLowerCase().replace(/ej/g, 'í').replace(/[ýé]/g, 'í')
  return plain(spoken)
    .replace(/y/g, 'i')
    .replace(/^vo/, 'o')
    .replace(/(.)\1+/g, '$1')
    .replace(/in$/, 'ing')
}
