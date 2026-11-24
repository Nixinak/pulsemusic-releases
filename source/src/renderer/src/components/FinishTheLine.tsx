// Finish the Line: a lyrics game on your own music. Pulse plays one of your most played songs from
// a few seconds before a line and stops right as it starts; you type the missing words, then the
// line plays and the words show up, right or wrong. Five rounds, a score and your best.
// The lyrics come from where the lyrics view gets them (no Web API cost). Each round sends one
// play request; pausing and resuming go through the player in Pulse itself when it plays here.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { create } from 'zustand'
import * as sp from '@/lib/spotify'
import type { STrack } from '@/lib/types'
import { getLyrics, type SyncedLine } from '@/lib/lyrics'
import { livePosition, playUris, togglePlay, usePlayer } from '@/lib/player'
import { useApp } from '@/lib/store'
import { CloseIcon, MicIcon, PlayIcon } from './Icons'

const ROUNDS = 5
const BEST_KEY = 'pulse-ftl-best'

export const useFinishTheLine = create<{ open: boolean }>(() => ({ open: false }))
export const openFinishTheLine = (): void => useFinishTheLine.setState({ open: true })

interface Round {
  track: STrack
  image: string | null
  /** the lines sung just before, shown while it plays */
  before: SyncedLine[]
  line: SyncedLine
  /** where the line ends (the next line starts) */
  endMs: number
  shownWords: string[]
  hidden: string[]
}

type Phase = 'finding' | 'listening' | 'guess' | 'reveal' | 'done' | 'error'

const plain = (w: string): string =>
  w
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '')

function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]
    d[0] = i
    for (let j = 1; j <= b.length; j++) {
      const t = d[j]
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = t
    }
  }
  return d[b.length]
}

/** 100 for the word, 60 for nearly (one letter off), 0 otherwise. */
function scoreWord(guess: string | undefined, want: string): number {
  const g = plain(guess ?? '')
  const w = plain(want)
  if (!g) return 0
  if (g === w) return 100
  return w.length >= 4 && distance(g, w) <= 1 ? 60 : 0
}

/** A line worth guessing: well into the song, 4 to 10 words, no ad-libs, with room after it. */
function pickLine(lines: SyncedLine[]): { at: number; line: SyncedLine } | null {
  const ok: number[] = []
  lines.forEach((l, i) => {
    const words = l.text.trim().split(/\s+/).filter(Boolean)
    const next = lines[i + 1]
    if (i < 2 || l.timeMs < 15_000 || !next || next.timeMs - l.timeMs < 1800) return
    if (words.length < 4 || words.length > 10 || /[()[\]]/.test(l.text)) return
    if (!lines[i - 1]?.text.trim()) return
    ok.push(i)
  })
  if (!ok.length) return null
  const at = ok[Math.floor(Math.random() * ok.length)]
  return { at, line: lines[at] }
}

async function findRounds(): Promise<Round[]> {
  const [short, mid] = await Promise.all([sp.getTopTracks('short_term', 20).catch(() => null), sp.getTopTracks('medium_term', 50).catch(() => null)])
  const pool = [...(short?.items ?? []), ...(mid?.items ?? [])].filter((t, i, l) => t?.id && l.findIndex((x) => x.id === t.id) === i)
  pool.sort(() => Math.random() - 0.5)
  const out: Round[] = []
  for (const t of pool) {
    if (out.length >= ROUNDS) break
    const lyr = await getLyrics({ id: t.id, name: t.name, artists: t.artists.map((a) => a.name), album: t.album?.name ?? '', durationMs: t.duration_ms }).catch(
      () => null
    )
    if (lyr?.kind !== 'synced') continue
    const pick = pickLine(lyr.lines)
    if (!pick) continue
    const words = pick.line.text.trim().split(/\s+/)
    const n = Math.min(3, Math.max(1, Math.ceil(words.length / 3)))
    const hidden = words.slice(-n)
    if (hidden.some((w) => plain(w).length < 2) && n === 1) continue
    out.push({
      track: t,
      image: sp.pickImage(t.album?.images, 640),
      before: lyr.lines.slice(Math.max(0, pick.at - 2), pick.at).filter((l) => l.text.trim()),
      line: pick.line,
      endMs: lyr.lines[pick.at + 1].timeMs,
      shownWords: words.slice(0, -n),
      hidden
    })
  }
  return out
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function FinishTheLine(): React.JSX.Element | null {
  const open = useFinishTheLine((s) => s.open)
  return createPortal(<AnimatePresence>{open && <Game key="ftl" />}</AnimatePresence>, document.body)
}

function Game(): React.JSX.Element {
  const toast = useApp((s) => s.toast)
  const [phase, setPhase] = useState<Phase>('finding')
  const [rounds, setRounds] = useState<Round[]>([])
  const [n, setN] = useState(0)
  const [guesses, setGuesses] = useState<string[]>([])
  const [scores, setScores] = useState<number[]>([])
  const [error, setError] = useState('')
  const [singing, setSinging] = useState(-1)
  const alive = useRef(true)
  const run = useRef(0)
  const inputs = useRef<(HTMLInputElement | null)[]>([])
  const best = Number(localStorage.getItem(BEST_KEY) ?? 0)
  const close = (): void => useFinishTheLine.setState({ open: false })

  useEffect(() => {
    alive.current = true
    void start()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      alive.current = false
      run.current++
      window.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function start(): Promise<void> {
    setPhase('finding')
    setN(0)
    setScores([])
    const list = await findRounds().catch(() => [])
    if (!alive.current) return
    if (list.length < 2) {
      setError('Couldn’t find enough of your songs with timed lyrics. Play some more music and try again.')
      return setPhase('error')
    }
    setRounds(list)
    void playRound(list[0])
  }

  /** Plays from a few seconds before the line and stops as it starts. */
  async function playRound(r: Round): Promise<void> {
    const me = ++run.current
    setGuesses(r.hidden.map(() => ''))
    setSinging(-1)
    setPhase('listening')
    const from = Math.max(0, (r.before[0]?.timeMs ?? r.line.timeMs) - 2500)
    try {
      await playUris([r.track.uri], undefined, { positionMs: from })
    } catch {
      /* the player shows why */
    }
    // wait for it to really play
    const t0 = Date.now()
    while (run.current === me && Date.now() - t0 < 9000) {
      const s = usePlayer.getState()
      if (s.track?.uri === r.track.uri && !s.paused) break
      await wait(120)
    }
    if (run.current !== me) return
    const s0 = usePlayer.getState()
    if (s0.track?.uri !== r.track.uri) {
      setError('Spotify didn’t start the song. Check that a device is playing and try again.')
      return setPhase('error')
    }
    // a remote speaker reacts later than the player here, so it stops a little earlier
    const early = s0.isLocal ? 260 : 650
    while (run.current === me) {
      const s = usePlayer.getState()
      const pos = livePosition(s)
      setSinging(r.before.findLastIndex((l) => l.timeMs <= pos))
      if (pos >= r.line.timeMs - early) break
      await wait(40)
    }
    if (run.current !== me) return
    if (!usePlayer.getState().paused) await togglePlay()
    setPhase('guess')
    window.setTimeout(() => inputs.current[0]?.focus(), 60)
  }

  async function submit(): Promise<void> {
    const r = rounds[n]
    const got = r.hidden.reduce((sum, w, i) => sum + scoreWord(guesses[i], w), 0)
    setScores((s) => [...s.slice(0, n), got])
    setPhase('reveal')
    // the line plays, so you hear the answer
    if (usePlayer.getState().paused) await togglePlay()
    const me = ++run.current
    while (run.current === me) {
      if (livePosition(usePlayer.getState()) >= r.endMs + 400) {
        if (!usePlayer.getState().paused) void togglePlay()
        break
      }
      await wait(80)
    }
  }

  function next(): void {
    if (n + 1 >= rounds.length) {
      run.current++
      if (!usePlayer.getState().paused) void togglePlay()
      const total = scores.reduce((a, b) => a + b, 0)
      if (total > best) localStorage.setItem(BEST_KEY, String(total))
      setPhase('done')
      return
    }
    setN(n + 1)
    void playRound(rounds[n + 1])
  }

  const r = rounds[n]
  const total = scores.reduce((a, b) => a + b, 0)
  const max = rounds.reduce((a, x) => a + x.hidden.length * 100, 0)

  return (
    <motion.div className="ftl" role="dialog" aria-label="Finish the Line" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="ftl__bg" aria-hidden="true">
        <AnimatePresence>
          {r?.image && <motion.img key={r.image} src={r.image} alt="" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />}
        </AnimatePresence>
      </div>
      <header className="ftl__top">
        <span className="ftl__brand">
          <MicIcon size={18} /> Finish the Line
        </span>
        {rounds.length > 0 && phase !== 'done' && (
          <span className="ftl__progress" aria-label={`Round ${n + 1} of ${rounds.length}`}>
            {rounds.map((_, i) => (
              <i key={i} className={i < n ? (scores[i] ? 'is-hit' : 'is-miss') : i === n ? 'is-now' : ''} />
            ))}
          </span>
        )}
        <span className="ftl__score">{total.toLocaleString()} pts</span>
        <button className="icon-btn ftl__close" aria-label="Close the game" onClick={close}>
          <CloseIcon size={18} />
        </button>
      </header>

      <main className="ftl__stage">
        <AnimatePresence mode="wait">
          {phase === 'finding' && (
            <motion.div key="finding" className="ftl__center" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <span className="ftl__spinner" aria-hidden="true" />
              <p className="ftl__hint">Picking lines from your most played songs</p>
            </motion.div>
          )}
          {phase === 'error' && (
            <motion.div key="error" className="ftl__center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <p className="ftl__hint">{error}</p>
              <button className="btn btn--accent" onClick={() => void start()}>
                Try again
              </button>
            </motion.div>
          )}
          {r && (phase === 'listening' || phase === 'guess' || phase === 'reveal') && (
            <motion.div key={`round-${n}`} className="ftl__round" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }}>
              <div className="ftl__song">
                <img src={r.image ?? ''} alt="" />
                <span>
                  <b>{phase === 'reveal' ? r.track.name : 'Mystery song'}</b>
                  <small>{phase === 'reveal' ? r.track.artists.map((a) => a.name).join(', ') : `Round ${n + 1} of ${rounds.length}`}</small>
                </span>
              </div>
              <div className="ftl__before">
                {r.before.map((l, i) => (
                  <p key={i} className={i === singing && phase === 'listening' ? 'is-now' : i < singing || phase !== 'listening' ? 'is-done' : ''}>
                    {l.text}
                  </p>
                ))}
              </div>
              <form
                className="ftl__line"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (phase === 'guess') void submit()
                  else if (phase === 'reveal') next()
                }}
              >
                {r.shownWords.map((w, i) => (
                  <span key={`s${i}`} className="ftl__word">
                    {w}
                  </span>
                ))}
                {r.hidden.map((w, i) =>
                  phase === 'reveal' ? (
                    <motion.span
                      key={`h${i}`}
                      className={`ftl__answer ${scoreWord(guesses[i], w) === 100 ? 'is-hit' : scoreWord(guesses[i], w) ? 'is-near' : 'is-miss'}`}
                      initial={{ opacity: 0, y: '0.4em', scale: 0.9 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={{ delay: 0.15 + i * 0.12, type: 'spring', stiffness: 420, damping: 26 }}
                    >
                      {w}
                      {scoreWord(guesses[i], w) !== 100 && guesses[i] && <s className="ftl__yours">{guesses[i]}</s>}
                    </motion.span>
                  ) : (
                    <input
                      key={`h${i}`}
                      ref={(el) => {
                        inputs.current[i] = el
                      }}
                      className="ftl__blank"
                      style={{ width: `${Math.max(3, w.length + 1)}ch` }}
                      disabled={phase !== 'guess'}
                      value={guesses[i] ?? ''}
                      aria-label={`Missing word ${i + 1}`}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(e) => {
                        const v = e.target.value
                        // a space moves on to the next blank
                        if (v.endsWith(' ') && i < r.hidden.length - 1) {
                          inputs.current[i + 1]?.focus()
                          return
                        }
                        setGuesses((g) => g.map((x, k) => (k === i ? v.trim() : x)))
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Backspace' && !guesses[i] && i > 0) inputs.current[i - 1]?.focus()
                      }}
                    />
                  )
                )}
                <button type="submit" hidden />
              </form>
              <div className="ftl__actions">
                {phase === 'listening' && <p className="ftl__hint">Listen. It stops right where you take over.</p>}
                {phase === 'guess' && (
                  <>
                    <button className="btn btn--accent" onClick={() => void submit()}>
                      Check
                    </button>
                    <button className="btn" onClick={() => void playRound(r)}>
                      <PlayIcon size={16} /> Hear it again
                    </button>
                  </>
                )}
                {phase === 'reveal' && (
                  <>
                    <motion.b
                      className="ftl__points"
                      initial={{ scale: 0.6, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ type: 'spring', stiffness: 500, damping: 20 }}
                    >
                      +{scores[n] ?? 0}
                    </motion.b>
                    <button className="btn btn--accent" autoFocus onClick={next}>
                      {n + 1 >= rounds.length ? 'See your score' : 'Next line'}
                    </button>
                  </>
                )}
              </div>
            </motion.div>
          )}
          {phase === 'done' && (
            <motion.div
              key="done"
              className="ftl__center ftl__done"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
            >
              <small>Your score</small>
              <b className="ftl__total">{total.toLocaleString()}</b>
              <p className="ftl__hint">
                {Math.round((total / Math.max(1, max)) * 100)}% of the words.{' '}
                {total > best ? 'A new best.' : best ? `Your best is ${best.toLocaleString()}.` : ''}
              </p>
              <div className="ftl__actions">
                <button className="btn btn--accent" onClick={() => void start()}>
                  Play again
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(`I got ${total} points in Finish the Line on Pulse Music. Beat that.`)
                      .then(() => toast('Copied, send it to someone'))
                  }}
                >
                  Challenge a friend
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </motion.div>
  )
}
