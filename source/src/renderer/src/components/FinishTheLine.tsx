// Finish the Line, the daily lyrics game. Pulse plays one of your most played songs from a few
// seconds before a line and stops right as it starts; you type the missing words, then the line
// plays and the words show up, right or wrong. Five rounds, once a day, with a streak of days.
// Today's lines are prepared ahead (see lib/dailyGame.ts), so the game starts at once. Each round
// sends one play request; pausing and resuming go through the player in Pulse itself when it
// plays here.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { create } from 'zustand'
import { livePosition, playUris, togglePlay, usePlayer } from '@/lib/player'
import { useApp } from '@/lib/store'
import { plainWord as plain, recordToday, statsOf, todayRounds, useDailyGame, type Round } from '@/lib/dailyGame'
import { CloseIcon, MicIcon, PlayIcon } from './Icons'

export const useFinishTheLine = create<{ open: boolean }>(() => ({ open: false }))
export const openFinishTheLine = (): void => useFinishTheLine.setState({ open: true })

type Phase = 'finding' | 'listening' | 'guess' | 'reveal' | 'done' | 'error'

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

/** How long until the next day's game, like "5 h 12 min". */
function untilTomorrow(): string {
  const now = new Date()
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const mins = Math.max(1, Math.round((next.getTime() - now.getTime()) / 60_000))
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`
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
  const days = useDailyGame((st) => st.days)
  const stats = statsOf(days)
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
    // one game a day: played already, it opens on today's result
    if (statsOf(useDailyGame.getState().days).today) return setPhase('done')
    setPhase('finding')
    setN(0)
    setScores([])
    const list = await todayRounds().catch(() => [])
    if (!alive.current) return
    if (list.length < 2) {
      setError('Couldn’t find enough of your songs with timed lyrics. Play some more music and try again.')
      return setPhase('error')
    }
    setRounds(list)
    // it counts as today's game from the first line on, even if it's left halfway
    recordToday({ score: 0, max: list.reduce((a, x) => a + x.hidden.length * 100, 0), rounds: 0 })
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
    const all = [...scores.slice(0, n), got]
    setScores(all)
    recordToday({ score: all.reduce((a, b) => a + b, 0), max: rounds.reduce((a, x) => a + x.hidden.length * 100, 0), rounds: n + 1 })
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
        {phase !== 'done' && <span className="ftl__score">{total.toLocaleString()} pts</span>}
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
              <small>Today’s score</small>
              <b className="ftl__total">{(stats.today?.score ?? total).toLocaleString()}</b>
              <p className="ftl__hint">
                {Math.round(((stats.today?.score ?? total) / Math.max(1, stats.today?.max ?? max)) * 100)}% of the words.{' '}
                {stats.best > 0 && (stats.today?.score ?? 0) >= stats.best && stats.played > 1 ? 'Your best yet.' : ''}
              </p>
              <div className="ftl__streak">
                <b>{stats.streak}</b>
                <span>
                  {stats.streak === 1 ? 'day in a row' : 'days in a row'}
                  <small>Next game in {untilTomorrow()}</small>
                </span>
              </div>
              <div className="ftl__actions">
                <button
                  className="btn btn--accent"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(
                        `Finish the Line on Pulse Music: ${(stats.today?.score ?? total).toLocaleString()} points today, ${stats.streak} ${stats.streak === 1 ? 'day' : 'days'} in a row.`
                      )
                      .then(() => toast('Copied, send it to someone'))
                  }}
                >
                  Challenge a friend
                </button>
                <button className="btn" onClick={close}>
                  Close
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </motion.div>
  )
}
