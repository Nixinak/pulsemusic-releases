// The daily games: one game a day from your own most played songs, a streak of days in a row,
// and totals for your profile. Which game it is changes from day to day (never the same one two
// days running): Finish the Line, Name the Intro or Pixel Cover.
// Today's songs are picked once (the same all day, even after a restart) and prepared ahead,
// while Home shows, so the game starts at once. Lyrics come from where the lyrics view gets
// them (no Web API cost); the song list costs two requests a day at most.
import { create } from 'zustand'
import * as sp from './spotify'
import { getLyrics, type SyncedLine } from './lyrics'
import { useProfile } from './profile'
import { ensureLikedIndex, useLikedIndex } from './likedIndex'

export type GameId = 'line' | 'intro' | 'cover'

export const GAMES: Record<GameId, { name: string; blurb: string; short: string; kind: string }> = {
  line: {
    name: 'Finish the Line',
    blurb: 'Five lines from your own songs, stopped mid-line. Type what comes next.',
    short: 'five lines, stopped mid-line',
    kind: 'Type the missing words'
  },
  intro: {
    name: 'Name the Intro',
    blurb: 'Three of your songs from the very first second. Every skip or miss plays a little more.',
    short: 'three songs from the first second',
    kind: 'Guess songs from 1 second'
  },
  cover: {
    name: 'Pixel Cover',
    blurb: 'Three album covers from your music, starting as a few big pixels. Name the album before it clears.',
    short: 'three covers, a few pixels at a time',
    kind: 'Guess albums from pixels'
  }
}

export const ROUNDS = 5

export interface Round {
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
  /** Name the Intro and Pixel Cover: each round's tries, s = skipped, x = wrong, h = right */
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
const ROUNDS_KEY = 'pulse-ftl-rounds'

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
  /** a practice game (any of the three, as often as you like, counted nowhere) */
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
const ORDER: GameId[] = ['line', 'intro', 'cover']
/** Every three days each game comes once, in a shuffled order. */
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
  const b = Math.floor(n / 3)
  let order = blockOrder(b)
  // the last of the block before stays last (only the first two ever swap), so this is safe
  if (order[0] === blockOrder(b - 1)[2]) order = [order[1], order[0], order[2]]
  return order[n - b * 3]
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

/** A line worth guessing: well into the song, 4 to 10 words, no ad-libs, with room after it. */
function pickLine(lines: SyncedLine[], rnd: () => number): number | null {
  const ok: number[] = []
  lines.forEach((l, i) => {
    const words = l.text.trim().split(/\s+/).filter(Boolean)
    const next = lines[i + 1]
    if (i < 2 || l.timeMs < 15_000 || !next || next.timeMs - l.timeMs < 1800) return
    if (words.length < 4 || words.length > 10 || /[()[\]]/.test(l.text)) return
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
}

const POOL_KEY = 'pulse-daily-pool'
const slimTrack = (t: import('./types').STrack): PoolTrack => ({
  id: t.id,
  uri: t.uri,
  name: t.name,
  artists: t.artists.map((a) => a.name),
  album: { id: t.album?.id ?? '', uri: t.album?.uri ?? '', name: t.album?.name ?? '' },
  image: sp.pickImage(t.album?.images, 640),
  durationMs: t.duration_ms
})

let pooling: Promise<PoolTrack[]> | null = null
/** Your most played songs (last weeks first, then months), read once a day. */
export function todayPool(): Promise<PoolTrack[]> {
  const today = dayKey()
  try {
    const saved = JSON.parse(localStorage.getItem(POOL_KEY) ?? 'null') as { day: string; tracks: PoolTrack[] } | null
    if (saved?.day === today && saved.tracks.length >= 8) return Promise.resolve(saved.tracks)
  } catch {
    /* read again below */
  }
  pooling ??= (async () => {
    const [short, mid] = await Promise.all([sp.getTopTracks('short_term', 20).catch(() => null), sp.getTopTracks('medium_term', 50).catch(() => null)])
    const tracks = [...(short?.items ?? []), ...(mid?.items ?? [])]
      .filter((t, i, l) => t?.id && !t.is_local && l.findIndex((x) => x.id === t.id) === i)
      .map(slimTrack)
    if (tracks.length >= 8)
      try {
        localStorage.setItem(POOL_KEY, JSON.stringify({ day: today, tracks }))
      } catch {
        /* storage unavailable */
      }
    return tracks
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

export const INTRO_ROUNDS = 3
export const COVER_ROUNDS = 3

/** Name the Intro: three of your songs, the same all day. */
export async function introRounds(seed = `${dayKey()}-intro`): Promise<PoolTrack[]> {
  const pool = await todayPool()
  const rnd = seeded(seed)
  const out: PoolTrack[] = []
  for (const t of shuffled(pool, rnd)) {
    if (out.length >= INTRO_ROUNDS) break
    // long enough for the 16 seconds, and not a second version of a song already in
    if (t.durationMs < 45_000 || out.some((o) => baseTitle(o.name) === baseTitle(t.name))) continue
    out.push(t)
  }
  return out
}

/** Pixel Cover: three different albums of yours with a cover, the same all day. */
export async function coverRounds(seed = `${dayKey()}-cover`): Promise<PoolTrack[]> {
  const pool = await todayPool()
  const rnd = seeded(seed)
  const out: PoolTrack[] = []
  for (const t of shuffled(pool, rnd)) {
    if (out.length >= COVER_ROUNDS) break
    if (!t.image || !t.album.id || out.some((o) => o.album.id === t.album.id || plain(o.album.name) === plain(t.album.name))) continue
    out.push(t)
  }
  return out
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

/** Finish the Line's lines from your songs, picked with this seed. */
async function lineRounds(seed: string): Promise<Round[]> {
  const rnd = seeded(seed)
  const pool = shuffled(await todayPool(), rnd)
  const out: Round[] = []
  for (let at = 0; at < pool.length && out.length < ROUNDS; at += 6) {
    const batch = pool.slice(at, at + 6)
    const found = await Promise.all(
      batch.map((t) => getLyrics({ id: t.id, name: t.name, artists: t.artists, album: t.album.name, durationMs: t.durationMs }).catch(() => null))
    )
    batch.forEach((t, k) => {
      const lyr = found[k]
      if (out.length >= ROUNDS || lyr?.kind !== 'synced') return
      const i = pickLine(lyr.lines, rnd)
      if (i === null) return
      const line = lyr.lines[i]
      const words = line.text.trim().split(/\s+/)
      const n = Math.min(3, Math.max(1, Math.ceil(words.length / 3)))
      const hidden = words.slice(-n)
      if (n === 1 && plain(hidden[0]).length < 2) return
      out.push({
        track: { uri: t.uri, name: t.name, artists: t.artists.map((name) => ({ name })) },
        image: t.image,
        before: lyr.lines.slice(Math.max(0, i - 2), i).filter((l) => l.text.trim()),
        line,
        endMs: lyr.lines[i + 1].timeMs,
        shownWords: words.slice(0, -n),
        hidden
      })
    })
  }
  return out
}

/** Five new lines for practice (nothing saved). */
export const practiceLineRounds = (): Promise<Round[]> => lineRounds(practiceSeed())

let preparing: Promise<Round[]> | null = null

/** Finish the Line's rounds: from disk when already picked, otherwise picked now (lyrics read
 *  six songs at a time, so it takes a few seconds, not a minute). */
export function todayRounds(): Promise<Round[]> {
  const today = dayKey()
  try {
    const saved = JSON.parse(localStorage.getItem(ROUNDS_KEY) ?? 'null') as { day: string; rounds: Round[] } | null
    if (saved?.day === today && saved.rounds.length >= 2) return Promise.resolve(saved.rounds)
  } catch {
    /* picked again below */
  }
  preparing ??= (async () => {
    useDailyGame.setState({ preparing: true })
    const out = await lineRounds(today)
    if (out.length >= 2)
      try {
        localStorage.setItem(ROUNDS_KEY, JSON.stringify({ day: today, rounds: out }))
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
  void ensureLikedIndex()
  useDailyGame.setState({ preparing: true })
  void (game === 'intro' ? introRounds() : coverRounds())
    .then((list) => {
      // the covers load now, so the first pixels show at once
      if (game === 'cover') for (const t of list) if (t.image) new Image().src = t.image
    })
    .catch(() => null)
    .finally(() => useDailyGame.setState({ preparing: false }))
}

export { plain as plainWord }
