// Name the Intro, a daily game in the way of Heardle: a song by an artist you listen to plays from its very
// first second, and you name it. Each skip or wrong guess opens a longer piece (0.75, 1.25, 2,
// 3, 5, then 8 seconds), six tries in all; the sooner you get it, the more points. Five songs a day.
// While a song is still a mystery, Discord, Windows and the mini player only say "A mystery
// song". Pulse plays the pieces itself when it is the player (pausing and seeking cost nothing
// then); on another device a play is one request and stopping one more.
import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { hideSong, livePosition, playUris, seekTo, togglePlay, usePlayer } from '@/lib/player'
import { useLikedIndex } from '@/lib/likedIndex'
import {
  baseTitle,
  closeDailyGame,
  ensureGuessIndex,
  guessPool,
  introRounds,
  plainWord as plain,
  practiceSeed,
  recordToday,
  statsOf,
  todayPool,
  useDailyGame,
  type PoolTrack
} from '@/lib/dailyGame'
import { DoneView, GameTop, PracticeDone, GuessBox, Marks, Tries, stopGameMusic, wait, type GuessOption, type Try } from './GameParts'
import { PlayIcon } from './Icons'

/** How much of the song each try opens, like Heardle. */
const LADDER = [750, 1250, 2000, 3000, 5000, 8000]
const POINTS = [100, 80, 60, 40, 25, 10]
const FULL = LADDER[LADDER.length - 1]
/** bars of the drawn wave, four to a second */
const BARS = (FULL / 1000) * 4

type Phase = 'finding' | 'round' | 'reveal' | 'done' | 'error'

/** A made-up wave for the strip (the same for a song every time), so it looks like sound. */
function waveOf(id: string): number[] {
  let h = 2166136261
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  const out: number[] = []
  let v = 0.5
  for (let i = 0; i < BARS; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    const r = ((h >>> 0) % 1000) / 1000
    v = Math.min(1, Math.max(0.18, v * 0.55 + r * 0.6))
    // a quiet start, like most intros
    out.push(v * Math.min(1, 0.45 + i / 14))
  }
  return out
}

const fmt = (ms: number): string => `${+(ms / 1000).toFixed(2)} s`

export function IntroGame({ practice = false }: { practice?: boolean }): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('finding')
  const [rounds, setRounds] = useState<PoolTrack[]>([])
  const [pool, setPool] = useState<PoolTrack[]>([])
  const [n, setN] = useState(0)
  const [tries, setTries] = useState<Try[]>([])
  const [marks, setMarks] = useState<string[]>([])
  const [scores, setScores] = useState<number[]>([])
  const [playing, setPlaying] = useState(false)
  const [head, setHead] = useState(0)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const run = useRef(0)
  /** who hid the song (see hideSong) */
  const owner = useRef({})
  const alive = useRef(true)
  /** the song now in the player for this game, so a replay only seeks back */
  const loaded = useRef<string | null>(null)
  const input = useRef<HTMLInputElement | null>(null)
  /** this game's songs, so closing it stops only them */
  const uris = useRef<string[]>([])
  const likedCount = useLikedIndex((s) => s.index?.items.length ?? 0)

  const r = rounds[n]
  const step = Math.min(tries.length, LADDER.length - 1)
  const open = LADDER[step]
  const wave = useMemo(() => (r ? waveOf(r.id) : []), [r])
  const options = useMemo<GuessOption[]>(
    () => guessPool(pool).map((t) => ({ id: t.id, title: t.name, sub: t.artists.join(', '), image: t.image })),
    // the liked songs list grows while you play
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pool, likedCount]
  )
  const byId = useMemo(() => new Map(guessPool(pool).map((t) => [t.id, t])), [pool, likedCount]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    alive.current = true
    void start()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeDailyGame()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      alive.current = false
      run.current++
      hideSong(false, owner.current)
      stopGameMusic(uris.current)
      window.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function start(): Promise<void> {
    if (!practice && statsOf(useDailyGame.getState().days).today) return setPhase('done')
    setPhase('finding')
    ensureGuessIndex()
    const [list, all] = await Promise.all([introRounds(practice ? practiceSeed() : undefined).catch(() => []), todayPool().catch(() => [])])
    if (!alive.current) return
    if (list.length < 2) {
      setError('Couldn’t load today’s songs right now. Try again in a minute.')
      return setPhase('error')
    }
    setRounds(list)
    // the answers are always among the guesses
    setPool([...list, ...all])
    uris.current = list.map((t) => t.uri)
    // it counts as today's game from the first song on, even if it's left halfway
    if (!practice) recordToday({ game: 'intro', score: 0, max: list.length * POINTS[0], rounds: 0, marks: [] })
    hideSong(true, owner.current)
    setPhase('round')
  }

  /** Plays the song from its first second for as long as this try allows, then stops. */
  async function play(len = open, song = r): Promise<void> {
    if (!song) return
    const me = ++run.current
    setNotice('')
    setPlaying(true)
    setHead(0)
    try {
      if (loaded.current === song.uri && usePlayer.getState().track?.uri === song.uri) {
        await seekTo(0)
        if (usePlayer.getState().paused) await togglePlay()
      } else {
        await playUris([song.uri], undefined, { positionMs: 0 })
        loaded.current = song.uri
      }
    } catch {
      /* the player shows why */
    }
    // wait until it really plays from the start
    const t0 = Date.now()
    while (run.current === me && Date.now() - t0 < 9000) {
      const s = usePlayer.getState()
      if (s.track?.uri === song.uri && !s.paused && livePosition(s) < 4000) break
      await wait(50)
    }
    if (run.current !== me) return
    const s0 = usePlayer.getState()
    if (s0.track?.uri !== song.uri || s0.paused) {
      loaded.current = null
      setPlaying(false)
      setNotice('Spotify didn’t start the song. Check that a device is playing, then press play again.')
      return
    }
    // a remote speaker reacts later than the player here, so it stops a little earlier
    const early = s0.isLocal ? 110 : 420
    while (run.current === me) {
      const s = usePlayer.getState()
      // paused from somewhere else, or another song started: this piece is over
      if (s.paused || s.track?.uri !== song.uri) {
        setPlaying(false)
        return
      }
      const pos = livePosition(s)
      setHead(Math.min(pos, len))
      if (pos >= len - early) break
      await wait(30)
    }
    if (run.current !== me) return
    if (!usePlayer.getState().paused) await togglePlay()
    setHead(len)
    setPlaying(false)
  }

  function isRight(o: GuessOption): boolean {
    if (!r) return false
    if (o.id === r.id) return true
    // another release of the same song (a single and the album version) counts too
    const t = byId.get(o.id)
    return !!t && baseTitle(t.name) === baseTitle(r.name) && plain(t.artists[0] ?? '') === plain(r.artists[0] ?? '')
  }

  function addTry(t: Try): void {
    const all = [...tries, t]
    setTries(all)
    if (t.kind === 'h') return finish(all, true)
    if (all.length >= LADDER.length) return finish(all, false)
    // the longer piece plays straight away
    void play(LADDER[Math.min(all.length, LADDER.length - 1)])
    window.setTimeout(() => input.current?.focus(), 30)
  }

  function finish(all: Try[], hit: boolean): void {
    run.current++
    setPlaying(false)
    const got = hit ? POINTS[all.length - 1] : 0
    const nextScores = [...scores.slice(0, n), got]
    const nextMarks = [...marks.slice(0, n), all.map((t) => t.kind).join('')]
    setScores(nextScores)
    setMarks(nextMarks)
    if (!practice)
      recordToday({
        game: 'intro',
        score: nextScores.reduce((a, b) => a + b, 0),
        max: rounds.length * POINTS[0],
        rounds: n + 1,
        marks: nextMarks
      })
    hideSong(false, owner.current)
    setHead(FULL)
    setPhase('reveal')
    // the answer plays on, like Heardle
    const s = usePlayer.getState()
    if (r && loaded.current === r.uri && s.track?.uri === r.uri) {
      if (s.paused) void togglePlay()
    } else if (r) {
      loaded.current = r.uri
      void playUris([r.uri], undefined, { positionMs: 0 }).catch(() => null)
    }
  }

  function next(): void {
    if (n + 1 >= rounds.length) {
      // the game is over, so is its music
      run.current++
      stopGameMusic()
      setPhase('done')
      return
    }
    if (!usePlayer.getState().paused) void togglePlay()
    setN(n + 1)
    setTries([])
    setHead(0)
    setNotice('')
    hideSong(true, owner.current)
    setPhase('round')
  }

  const total = scores.reduce((a, b) => a + b, 0)
  const progress = rounds.map((_, i) => (i < marks.length ? (marks[i].endsWith('h') ? 'hit' : 'miss') : i === n ? 'now' : '')) as (
    'hit' | 'miss' | 'now' | ''
  )[]

  return (
    <motion.div className="ftl" role="dialog" aria-label="Name the Intro" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="ftl__bg" aria-hidden="true">
        <AnimatePresence>
          {phase === 'reveal' && r?.image && (
            <motion.img key={r.image} src={r.image} alt="" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          )}
        </AnimatePresence>
      </div>
      <GameTop game="intro" practice={practice} rounds={phase === 'done' ? undefined : progress} score={total} showScore={phase !== 'done'} />

      <main className="ftl__stage">
        <AnimatePresence mode="wait">
          {phase === 'finding' && (
            <motion.div key="finding" className="ftl__center" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <span className="ftl__spinner" aria-hidden="true" />
              <p className="ftl__hint">Picking five songs from the artists you listen to</p>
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
            <motion.div key={`round-${n}`} className="intro" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }}>
              <div className="intro__deck">
                {phase === 'reveal' ? (
                  <motion.img
                    className="intro__cover"
                    // a song whose cover couldn't be read shows an empty square
                    src={r.image ?? 'data:image/gif;base64,R0lGODlhAQABAAAAACw='}
                    alt=""
                    initial={{ scale: 0.6, opacity: 0, rotate: -6 }}
                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                    transition={{ type: 'spring', stiffness: 320, damping: 22 }}
                  />
                ) : (
                  <button
                    className={`intro__play ${playing ? 'is-playing' : ''}`}
                    aria-label={playing ? 'Playing' : `Play the first ${fmt(open)}`}
                    disabled={playing}
                    onClick={() => void play()}
                  >
                    {playing ? (
                      <span className="intro__eq" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                    ) : (
                      <PlayIcon size={34} />
                    )}
                  </button>
                )}
                <div className="intro__title">
                  {phase === 'reveal' ? (
                    <>
                      <b>{r.name}</b>
                      <small>{r.artists.join(', ')}</small>
                    </>
                  ) : (
                    <>
                      <b>
                        Song {n + 1} of {rounds.length}
                      </b>
                      <small>
                        {playing ? 'Listen…' : `Press play for the first ${fmt(open)}`} · {POINTS[step]} points if you get it now
                      </small>
                    </>
                  )}
                </div>
              </div>

              <div className="intro__wave" aria-hidden="true">
                {wave.map((v, i) => {
                  const at = (i * FULL) / BARS
                  const cls = phase === 'reveal' || at < head ? 'is-heard' : at < open ? 'is-open' : ''
                  // a small gap where each try's piece ends
                  const edge = LADDER.includes(Math.round(((i + 1) * FULL) / BARS))
                  return <i key={i} className={`${cls} ${edge ? 'is-edge' : ''}`} style={{ height: `${Math.round(v * 100)}%` }} />
                })}
              </div>
              <div className="intro__times">
                <span>0 s</span>
                <span>{phase === 'reveal' ? '' : `${fmt(open)} open`}</span>
                <span>{fmt(FULL)}</span>
              </div>

              {phase === 'round' ? (
                <>
                  <Tries tries={tries} />
                  {notice && <p className="ftl__hint intro__notice">{notice}</p>}
                  <GuessBox
                    inputRef={input}
                    options={options}
                    placeholder="Type the song or the artist"
                    onPick={(o) => addTry(isRight(o) ? { kind: 'h', label: o.title } : { kind: 'x', label: `${o.title} · ${o.sub}` })}
                  />
                  <div className="ftl__actions">
                    <button className="btn" disabled={playing} onClick={() => addTry({ kind: 's' })}>
                      {step < LADDER.length - 1 ? `Skip (+${fmt(LADDER[step + 1] - LADDER[step])})` : 'Give up'}
                    </button>
                  </div>
                </>
              ) : (
                <div className="ftl__actions intro__after">
                  <Marks marks={marks[n] ?? ''} />
                  <motion.b
                    className={`ftl__points ${scores[n] ? '' : 'is-zero'}`}
                    initial={{ scale: 0.6, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ type: 'spring', stiffness: 500, damping: 20 }}
                  >
                    +{scores[n] ?? 0}
                  </motion.b>
                  <button className="btn btn--accent" autoFocus onClick={next}>
                    {n + 1 >= rounds.length ? 'See your score' : 'Next song'}
                  </button>
                </div>
              )}
            </motion.div>
          )}
          {phase === 'done' &&
            (practice ? (
              <PracticeDone game="intro" score={total} max={rounds.length * POINTS[0]} marks={marks} />
            ) : (
              <DoneView fallbackScore={total} fallbackMax={rounds.length * POINTS[0]} />
            ))}
        </AnimatePresence>
      </main>
    </motion.div>
  )
}
