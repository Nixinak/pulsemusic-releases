// Pixel Cover, a daily game: an album cover by an artist you listen to starts as a 2 by 2 grid of big
// pixels and gets sharper with each skip or wrong guess (4, 6, 9, 14, then 22 across), in grey
// for the first three tries. Name the album; the sooner, the more points. Five covers a day. It plays nothing and asks Spotify
// for nothing beyond the day's song list.
import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useLikedIndex } from '@/lib/likedIndex'
import { playContext } from '@/lib/player'
import {
  closeDailyGame,
  coverRounds,
  ensureGuessIndex,
  guessPool,
  plainWord as plain,
  practiceSeed,
  recordToday,
  statsOf,
  todayPool,
  useDailyGame,
  type PoolTrack
} from '@/lib/dailyGame'
import { DoneView, GameTop, PracticeDone, GuessBox, Marks, Tries, type GuessOption, type Try } from './GameParts'
import { PlayIcon } from './Icons'

/** Pixels across for each try. */
const GRID = [2, 4, 6, 9, 14, 22]
/** the first tries are in grey, so the colours don't give it away */
const GREY_TRIES = 3
const POINTS = [100, 80, 60, 40, 25, 10]

type Phase = 'finding' | 'round' | 'reveal' | 'done' | 'error'

/** The cover drawn at a few pixels across and shown big, each pixel sharp. Shrunk in halves so
 *  each big pixel is the true average of its part of the cover. */
function Pixels({ src, grid, grey }: { src: string; grid: number; grey?: boolean }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    let off = false
    const img = new Image()
    img.onload = () => {
      const c = ref.current
      if (off || !c) return
      let w = img.naturalWidth || 640
      let from: CanvasImageSource = img
      while (w / 2 > grid) {
        const half = document.createElement('canvas')
        half.width = half.height = Math.floor(w / 2)
        const hx = half.getContext('2d')!
        hx.imageSmoothingQuality = 'high'
        hx.drawImage(from, 0, 0, half.width, half.height)
        from = half
        w = half.width
      }
      c.width = c.height = grid
      const x = c.getContext('2d')!
      x.imageSmoothingQuality = 'high'
      x.drawImage(from, 0, 0, grid, grid)
    }
    img.src = src
    return () => {
      off = true
    }
  }, [src, grid])
  return <canvas ref={ref} className={`pcover__px ${grey ? 'is-grey' : ''}`} width={grid} height={grid} />
}

export function CoverGame({ practice = false }: { practice?: boolean }): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('finding')
  const [rounds, setRounds] = useState<PoolTrack[]>([])
  const [pool, setPool] = useState<PoolTrack[]>([])
  const [n, setN] = useState(0)
  const [tries, setTries] = useState<Try[]>([])
  const [marks, setMarks] = useState<string[]>([])
  const [scores, setScores] = useState<number[]>([])
  const [error, setError] = useState('')
  const alive = useRef(true)
  const input = useRef<HTMLInputElement | null>(null)
  const likedCount = useLikedIndex((s) => s.index?.items.length ?? 0)

  const r = rounds[n]
  const step = Math.min(tries.length, GRID.length - 1)
  /** one entry per album, from today's songs and your liked songs */
  const albums = useMemo(() => {
    const seen = new Map<string, PoolTrack>()
    for (const t of guessPool(pool)) if (t.album.id && !seen.has(t.album.id)) seen.set(t.album.id, t)
    return [...seen.values()]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool, likedCount])
  const options = useMemo<GuessOption[]>(() => albums.map((t) => ({ id: t.album.id, title: t.album.name, sub: t.artists[0] ?? '', image: null })), [albums])

  useEffect(() => {
    alive.current = true
    void start()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeDailyGame()
    }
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
    ensureGuessIndex()
    const [list, all] = await Promise.all([coverRounds(practice ? practiceSeed() : undefined).catch(() => []), todayPool().catch(() => [])])
    if (!alive.current) return
    if (list.length < 2) {
      setError('Couldn’t load today’s songs right now. Try again in a minute.')
      return setPhase('error')
    }
    setRounds(list)
    // the answers are always among the guesses
    setPool([...list, ...all])
    if (!practice) recordToday({ game: 'cover', score: 0, max: list.length * POINTS[0], rounds: 0, marks: [] })
    setPhase('round')
    window.setTimeout(() => input.current?.focus(), 80)
  }

  function isRight(o: GuessOption): boolean {
    if (!r) return false
    if (o.id === r.album.id) return true
    // the same album under another id (a deluxe edition) counts too
    return plain(o.title) === plain(r.album.name) && plain(o.sub) === plain(r.artists[0] ?? '')
  }

  function addTry(t: Try): void {
    const all = [...tries, t]
    setTries(all)
    if (t.kind === 'h') return finish(all, true)
    if (all.length >= GRID.length) return finish(all, false)
    window.setTimeout(() => input.current?.focus(), 30)
  }

  function finish(all: Try[], hit: boolean): void {
    const got = hit ? POINTS[all.length - 1] : 0
    const nextScores = [...scores.slice(0, n), got]
    const nextMarks = [...marks.slice(0, n), all.map((t) => t.kind).join('')]
    setScores(nextScores)
    setMarks(nextMarks)
    if (!practice) recordToday({ game: 'cover', score: nextScores.reduce((a, b) => a + b, 0), max: rounds.length * POINTS[0], rounds: n + 1, marks: nextMarks })
    setPhase('reveal')
  }

  function next(): void {
    if (n + 1 >= rounds.length) return setPhase('done')
    setN(n + 1)
    setTries([])
    setPhase('round')
    window.setTimeout(() => input.current?.focus(), 80)
  }

  const total = scores.reduce((a, b) => a + b, 0)
  const progress = rounds.map((_, i) => (i < marks.length ? (marks[i].endsWith('h') ? 'hit' : 'miss') : i === n ? 'now' : '')) as (
    'hit' | 'miss' | 'now' | ''
  )[]

  return (
    <motion.div className="ftl" role="dialog" aria-label="Pixel Cover" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="ftl__bg" aria-hidden="true">
        <AnimatePresence>
          {phase === 'reveal' && r?.image && (
            <motion.img key={r.image} src={r.image} alt="" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          )}
        </AnimatePresence>
      </div>
      <GameTop game="cover" practice={practice} rounds={phase === 'done' ? undefined : progress} score={total} showScore={phase !== 'done'} />

      <main className="ftl__stage">
        <AnimatePresence mode="wait">
          {phase === 'finding' && (
            <motion.div key="finding" className="ftl__center" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <span className="ftl__spinner" aria-hidden="true" />
              <p className="ftl__hint">Picking five covers from the artists you listen to</p>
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
          {r && (phase === 'round' || phase === 'reveal') && (
            <motion.div key={`round-${n}`} className="pcover" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }}>
              <div className="pcover__art">
                <AnimatePresence initial={false}>
                  {phase === 'reveal' ? (
                    <motion.img
                      key="clear"
                      className="pcover__img"
                      src={r.image ?? ''}
                      alt=""
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.6 }}
                    />
                  ) : (
                    <motion.div
                      key={GRID[step]}
                      className="pcover__layer"
                      initial={{ opacity: 0, scale: 1.04 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.45 }}
                    >
                      <Pixels src={r.image ?? ''} grid={GRID[step]} grey={step < GREY_TRIES} />
                    </motion.div>
                  )}
                </AnimatePresence>
                {phase === 'round' && (
                  <span className="pcover__grid" aria-label={`${GRID[step]} by ${GRID[step]} pixels`}>
                    {GRID[step]} × {GRID[step]}
                  </span>
                )}
              </div>

              <div className="pcover__side">
                {phase === 'round' ? (
                  <>
                    <div className="intro__title">
                      <b>
                        Cover {n + 1} of {rounds.length}
                      </b>
                      <small>Which album is it? {POINTS[step]} points if you get it now</small>
                    </div>
                    <Tries tries={tries} />
                    <GuessBox
                      inputRef={input}
                      options={options}
                      placeholder="Type the album or the artist"
                      onPick={(o) => addTry(isRight(o) ? { kind: 'h', label: o.title } : { kind: 'x', label: `${o.title} · ${o.sub}` })}
                    />
                    <div className="ftl__actions pcover__actions">
                      <button className="btn" onClick={() => addTry({ kind: 's' })}>
                        {step < GRID.length - 1 ? 'Skip, sharper please' : 'Give up'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="intro__title">
                      <b>{r.album.name}</b>
                      <small>{r.artists[0]}</small>
                    </div>
                    <div className="ftl__actions pcover__actions">
                      <Marks marks={marks[n] ?? ''} />
                      <motion.b
                        className={`ftl__points ${scores[n] ? '' : 'is-zero'}`}
                        initial={{ scale: 0.6, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ type: 'spring', stiffness: 500, damping: 20 }}
                      >
                        +{scores[n] ?? 0}
                      </motion.b>
                    </div>
                    <div className="ftl__actions pcover__actions">
                      <button className="btn btn--accent" autoFocus onClick={next}>
                        {n + 1 >= rounds.length ? 'See your score' : 'Next cover'}
                      </button>
                      {r.album.uri && (
                        <button className="btn" onClick={() => void playContext(r.album.uri)}>
                          <PlayIcon size={16} /> Play the album
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </motion.div>
          )}
          {phase === 'done' &&
            (practice ? (
              <PracticeDone game="cover" score={total} max={rounds.length * POINTS[0]} marks={marks} />
            ) : (
              <DoneView fallbackScore={total} fallbackMax={rounds.length * POINTS[0]} />
            ))}
        </AnimatePresence>
      </main>
    </motion.div>
  )
}
