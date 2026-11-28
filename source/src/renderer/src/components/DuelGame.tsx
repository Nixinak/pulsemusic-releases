// Head to Head, a daily game: two songs by artists you listen to side by side, and you pick the
// one with more plays on Spotify (all time, as the artist's page shows them), or, when those
// pages can't be read, the one Spotify rates more popular. Read from the same list as the other
// games, so it asks Spotify for nothing more and plays nothing. Five duels, every song by a
// different artist while there are enough: the first are far apart, the last close.
import { Fragment, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { closeDailyGame, duelRounds, duelValue, practiceSeed, recordToday, statsOf, useDailyGame, type Duel } from '@/lib/dailyGame'
import { DoneView, GameTop, PracticeDone } from './GameParts'

const POINTS = 100

type Phase = 'finding' | 'round' | 'reveal' | 'done' | 'error'
type Side = 'a' | 'b'
const SIDES: Side[] = ['a', 'b']

const hits = (marks: string): number => marks.split('h').length - 1
/** 1 234 567 890 as "1.2B" */
const plays = (n: number | undefined): string => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n ?? 0)

export function DuelGame({ practice = false }: { practice?: boolean }): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('finding')
  const [rounds, setRounds] = useState<Duel[]>([])
  const [n, setN] = useState(0)
  const [picked, setPicked] = useState<Side | null>(null)
  /** a letter a duel: h right, x wrong */
  const [marks, setMarks] = useState('')
  const [error, setError] = useState('')
  const alive = useRef(true)

  const d = rounds[n]
  const better: Side | null = d ? (duelValue(d, d.a) > duelValue(d, d.b) ? 'a' : 'b') : null
  const byPlays = (d?.by ?? 'plays') === 'plays'
  /** what a song's badge says when it's revealed */
  const shown = (t: Duel['a']): string => (d && !byPlays ? String(duelValue(d, t)) : plays(t.plays))
  const max = rounds.length * POINTS
  const total = hits(marks) * POINTS

  // the keys always reach the current round
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined)
  keys.current = (e) => {
    if (e.key === 'Escape') return closeDailyGame()
    if (phase !== 'round') return
    if (e.key === 'ArrowLeft' || e.key === '1') pick('a')
    else if (e.key === 'ArrowRight' || e.key === '2') pick('b')
  }

  useEffect(() => {
    alive.current = true
    void start()
    const onKey = (e: KeyboardEvent): void => keys.current(e)
    window.addEventListener('keydown', onKey)
    return () => {
      alive.current = false
      window.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function start(): Promise<void> {
    if (!practice && statsOf(useDailyGame.getState().days).today) return setPhase('done')
    setPhase('finding')
    const list = await duelRounds(practice ? practiceSeed() : undefined).catch(() => [])
    if (!alive.current) return
    if (list.length < 3) {
      setError('Couldn’t read enough of your songs right now. Try again in a minute.')
      return setPhase('error')
    }
    setRounds(list)
    setN(0)
    setMarks('')
    setPicked(null)
    // it counts as today's game from the first duel on, even if it's left halfway
    if (!practice) recordToday({ game: 'duel', score: 0, max: list.length * POINTS, rounds: 0, marks: [] })
    setPhase('round')
  }

  function pick(side: Side): void {
    if (phase !== 'round' || !better) return
    const all = marks + (side === better ? 'h' : 'x')
    setPicked(side)
    setMarks(all)
    if (!practice) recordToday({ game: 'duel', score: hits(all) * POINTS, max, rounds: n + 1, marks: [all] })
    setPhase('reveal')
  }

  function next(): void {
    if (n + 1 >= rounds.length) return setPhase('done')
    setN(n + 1)
    setPicked(null)
    setPhase('round')
  }

  const right = picked !== null && picked === better
  const progress = rounds.map((_, i) => (i < marks.length ? (marks[i] === 'h' ? 'hit' : 'miss') : i === n ? 'now' : '')) as ('hit' | 'miss' | 'now' | '')[]
  const winner = d && better ? d[better] : null
  const loser = d && better ? d[better === 'a' ? 'b' : 'a'] : null

  return (
    <motion.div className="ftl" role="dialog" aria-label="Head to Head" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="ftl__bg" aria-hidden="true">
        <AnimatePresence>
          {phase === 'reveal' && winner?.image && (
            <motion.img key={winner.image} src={winner.image} alt="" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          )}
        </AnimatePresence>
      </div>
      <GameTop game="duel" practice={practice} rounds={phase === 'done' ? undefined : progress} score={total} showScore={phase !== 'done'} />

      <main className="ftl__stage">
        <AnimatePresence mode="wait">
          {phase === 'finding' && (
            <motion.div key="finding" className="ftl__center" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <span className="ftl__spinner" aria-hidden="true" />
              <p className="ftl__hint">Lining up songs from the artists you listen to</p>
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
          {d && (phase === 'round' || phase === 'reveal') && (
            <motion.div key={`duel-${n}`} className="duel" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }}>
              <div className="duel__head">
                <b>{phase === 'reveal' ? (right ? 'Right' : 'Not this one') : byPlays ? 'Which has more plays?' : 'Which is more popular on Spotify?'}</b>
                <small>
                  {phase === 'reveal' && winner && loser
                    ? byPlays
                      ? `${plays(winner.plays)} plays against ${plays(loser.plays)} on Spotify`
                      : `Popularity ${shown(winner)} against ${shown(loser)}, out of 100 on Spotify`
                    : `Duel ${n + 1} of ${rounds.length}`}
                </small>
              </div>

              <div className="duel__pair">
                {SIDES.map((side, i) => {
                  const t = d[side]
                  const state = phase === 'reveal' ? `${side === better ? 'is-more' : 'is-less'} ${picked === side ? 'is-picked' : ''}` : ''
                  return (
                    <Fragment key={side}>
                      <button
                        className={`duel__card ${state}`}
                        disabled={phase !== 'round'}
                        aria-label={`${t.name} by ${t.artists.join(', ')}`}
                        onClick={() => pick(side)}
                      >
                        <span className="duel__art">
                          <img src={t.image ?? ''} alt="" />
                          <AnimatePresence>
                            {phase === 'reveal' && (
                              <motion.span
                                className="duel__rank"
                                initial={{ opacity: 0, scale: 0.6 }}
                                animate={{ opacity: 1, scale: 1 }}
                                transition={{ delay: 0.1 + i * 0.12, type: 'spring', stiffness: 460, damping: 24 }}
                              >
                                {shown(t)}
                              </motion.span>
                            )}
                          </AnimatePresence>
                        </span>
                        <b>{t.name}</b>
                        <small>{t.artists.join(', ')}</small>
                      </button>
                      {i === 0 && (
                        <span className="duel__vs" aria-hidden="true">
                          vs
                        </span>
                      )}
                    </Fragment>
                  )
                })}
              </div>

              <div className="ftl__actions duel__after">
                {phase === 'reveal' && (
                  <>
                    <motion.b
                      className={`ftl__points ${right ? '' : 'is-zero'}`}
                      initial={{ scale: 0.6, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ type: 'spring', stiffness: 500, damping: 20 }}
                    >
                      +{right ? POINTS : 0}
                    </motion.b>
                    <button className="btn btn--accent" autoFocus onClick={next}>
                      {n + 1 >= rounds.length ? 'See your score' : 'Next duel'}
                    </button>
                  </>
                )}
              </div>
            </motion.div>
          )}
          {phase === 'done' &&
            (practice ? <PracticeDone game="duel" score={total} max={max} marks={[marks]} /> : <DoneView fallbackScore={total} fallbackMax={max} />)}
        </AnimatePresence>
      </main>
    </motion.div>
  )
}
