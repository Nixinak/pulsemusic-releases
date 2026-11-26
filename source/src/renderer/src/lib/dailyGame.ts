// Finish the Line as a daily game: one game a day from your own most played songs, a streak of
// days in a row, and totals for your profile.
// Today's lines are picked once (the same all day, even after a restart) and prepared ahead,
// while Home shows, so the game starts at once. Lyrics come from where the lyrics view gets
// them (no Web API cost); the song list costs two requests a day at most.
import { create } from 'zustand'
import * as sp from './spotify'
import { getLyrics, type SyncedLine } from './lyrics'
import { useProfile } from './profile'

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
  score: number
  max: number
  /** rounds answered (a game left halfway still counts as played) */
  rounds: number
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

export const useDailyGame = create<{ days: Record<string, DayResult>; preparing: boolean }>(() => ({ days: readDays(), preparing: false }))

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
    best: keys.reduce((n, key) => Math.max(n, days[key].score), 0),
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

/** Keeps the numbers on your profile's game block current, so visitors see them too. */
function syncProfileBlock(): void {
  const { profile, update } = useProfile.getState()
  if (!profile.blocks.some((b) => b.type === 'game')) return
  const s = statsOf(useDailyGame.getState().days)
  update({
    blocks: profile.blocks.map((b) =>
      b.type === 'game' ? { ...b, played: s.played, streak: s.streak, bestStreak: s.bestStreak, best: s.best, avg: s.avg, at: dayKey() } : b
    )
  })
}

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

let preparing: Promise<Round[]> | null = null

/** Today's rounds: from disk when already picked, otherwise picked now (lyrics read six songs
 *  at a time, so it takes a few seconds, not a minute). */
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
    const rnd = seeded(today)
    const [short, mid] = await Promise.all([sp.getTopTracks('short_term', 20).catch(() => null), sp.getTopTracks('medium_term', 50).catch(() => null)])
    const pool = [...(short?.items ?? []), ...(mid?.items ?? [])].filter((t, i, l) => t?.id && l.findIndex((x) => x.id === t.id) === i)
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1))
      ;[pool[i], pool[j]] = [pool[j], pool[i]]
    }
    const out: Round[] = []
    for (let at = 0; at < pool.length && out.length < ROUNDS; at += 6) {
      const batch = pool.slice(at, at + 6)
      const found = await Promise.all(
        batch.map((t) =>
          getLyrics({ id: t.id, name: t.name, artists: t.artists.map((a) => a.name), album: t.album?.name ?? '', durationMs: t.duration_ms }).catch(() => null)
        )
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
          track: { uri: t.uri, name: t.name, artists: t.artists.map((a) => ({ name: a.name })) },
          image: sp.pickImage(t.album?.images, 640),
          before: lyr.lines.slice(Math.max(0, i - 2), i).filter((l) => l.text.trim()),
          line,
          endMs: lyr.lines[i + 1].timeMs,
          shownWords: words.slice(0, -n),
          hidden
        })
      })
    }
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

/** Picks today's lines in the background (Home calls it), so Play starts at once. */
export function prepareToday(): void {
  if (statsOf(useDailyGame.getState().days).today) return
  void todayRounds().catch(() => null)
}

export { plain as plainWord }
