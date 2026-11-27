// Pieces the daily games share: the bar along the top, the guess box that suggests songs or
// albums as you type, the row of tries, and the result screen with the streak.
import { useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { useApp } from '@/lib/store'
import { togglePlay, usePlayer } from '@/lib/player'
import {
  GAMES,
  ORDER,
  closeDailyGame,
  looseWord,
  openPractice,
  plainWord as plain,
  setGameSongs,
  statsOf,
  tomorrowGame,
  useDailyGame,
  type GameId,
  type GameSongs
} from '@/lib/dailyGame'
import { CloseIcon, HeadphonesIcon, ImageIcon, MicIcon, VersusIcon } from './Icons'

export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Stops the music when a game is over. With `uris`, only if one of the game's own songs is
 *  playing (closing the game leaves music you started yourself alone); without, whatever plays
 *  (at the end of a game it's the game's song, or what Spotify put on after it). */
export function stopGameMusic(uris?: string[]): void {
  const s = usePlayer.getState()
  if (s.paused || !s.track) return
  if (uris && !uris.includes(s.track.uri)) return
  void togglePlay()
}

export function GameIcon({ game, size = 18 }: { game: GameId; size?: number }): React.JSX.Element {
  if (game === 'intro') return <HeadphonesIcon size={size} />
  if (game === 'cover') return <ImageIcon size={size} />
  if (game === 'duel') return <VersusIcon size={size} />
  return <MicIcon size={size} />
}

/** How long until the next day's game, like "5 h 12 min". */
export function untilTomorrow(): string {
  const now = new Date()
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const mins = Math.max(1, Math.round((next.getTime() - now.getTime()) / 60_000))
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`
}

/** The bar along the top: the game's name, how far you are, points, close. */
export function GameTop({
  game,
  rounds,
  score,
  showScore,
  practice
}: {
  game: GameId
  practice?: boolean
  /** one entry per round: done right, done wrong, now, or still to come */
  rounds?: ('hit' | 'miss' | 'now' | '')[]
  score?: number
  showScore: boolean
}): React.JSX.Element {
  return (
    <header className="ftl__top">
      <span className="ftl__brand">
        <GameIcon game={game} /> {GAMES[game].name}
        {practice && <span className="gpractice__tag">Practice</span>}
      </span>
      {rounds && rounds.length > 0 && (
        <span className="ftl__progress" aria-label={`Round ${rounds.indexOf('now') + 1} of ${rounds.length}`}>
          {rounds.map((r, i) => (
            <i key={i} className={r ? `is-${r}` : ''} />
          ))}
        </span>
      )}
      {showScore && <span className="ftl__score">{(score ?? 0).toLocaleString()} pts</span>}
      <button className="icon-btn ftl__close" aria-label="Close the game" onClick={closeDailyGame}>
        <CloseIcon size={18} />
      </button>
    </header>
  )
}

/** One song's tries as squares, like the result you'd share: green right, red wrong, grey skipped. */
export function Marks({ marks, of = 6 }: { marks: string; of?: number }): React.JSX.Element {
  return (
    <span className="gmarks" aria-label={marks.includes('h') ? `Got it on try ${marks.indexOf('h') + 1}` : 'Not got'}>
      {Array.from({ length: of }, (_, i) => (
        <i key={i} className={marks[i] === 'h' ? 'is-hit' : marks[i] === 'x' ? 'is-miss' : marks[i] === 's' ? 'is-skip' : ''} />
      ))}
    </span>
  )
}

const SQUARE: Record<string, string> = { h: '🟩', x: '🟥', s: '⬛' }

/** How many squares a row of marks has: six tries a round, or in Head to Head one a duel. */
const marksOf = (game: GameId, m: string): number => (game === 'duel' ? Math.max(1, m.length) : 6)

/** Today's result, the streak and when the next game opens. */
export function DoneView({ fallbackScore = 0, fallbackMax = 1 }: { fallbackScore?: number; fallbackMax?: number }): React.JSX.Element {
  const toast = useApp((s) => s.toast)
  const days = useDailyGame((st) => st.days)
  const stats = statsOf(days)
  const today = stats.today
  const game = today?.game ?? 'line'
  const score = today?.score ?? fallbackScore
  const max = Math.max(1, today?.max ?? fallbackMax)
  const next = tomorrowGame()
  const share = (): void => {
    const lines = [`${GAMES[game].name} on Pulse Music: ${score.toLocaleString()} points, ${stats.streak} ${stats.streak === 1 ? 'day' : 'days'} in a row.`]
    for (const m of today?.marks ?? []) lines.push(Array.from({ length: marksOf(game, m) }, (_, i) => SQUARE[m[i]] ?? '⬜').join(''))
    void navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Copied, send it to someone'))
  }
  return (
    <motion.div key="done" className="ftl__center ftl__done" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
      <small>Today’s score</small>
      <b className="ftl__total">{score.toLocaleString()}</b>
      {today?.marks?.length ? (
        <div className="gmarks__list">
          {today.marks.map((m, i) => (
            <Marks key={i} marks={m} of={marksOf(game, m)} />
          ))}
        </div>
      ) : (
        <p className="ftl__hint">
          {Math.round((score / max) * 100)}% of the words. {stats.best > 0 && score >= stats.best && stats.played > 1 ? 'Your best yet.' : ''}
        </p>
      )}
      <div className="ftl__streak">
        <b>{stats.streak}</b>
        <span>
          {stats.streak === 1 ? 'day in a row' : 'days in a row'}
          <small>
            Tomorrow: {GAMES[next].name}, in {untilTomorrow()}
          </small>
        </span>
      </div>
      <div className="ftl__actions">
        <button className="btn btn--accent" onClick={share}>
          Challenge a friend
        </button>
        <button className="btn" onClick={closeDailyGame}>
          Close
        </button>
      </div>
      <PracticePicker />
    </motion.div>
  )
}

/** Practice any of the games, as often as you like. Shown once today's game is played. */
export function PracticePicker({ again }: { again?: GameId }): React.JSX.Element {
  const order: GameId[] = again ? [again, ...ORDER.filter((g) => g !== again)] : ORDER
  return (
    <section className="gpractice" aria-label="Practice">
      <h3>{again ? 'Another round?' : 'Practice'}</h3>
      <p>New songs every time. It doesn’t count towards your streak or your stats.</p>
      <SongsSwitch />
      <div className="gpractice__list">
        {order.map((g) => (
          <button key={g} className={`gpractice__game ${g === again ? 'is-again' : ''}`} onClick={() => openPractice(g)}>
            <GameIcon game={g} size={20} />
            <span>
              <b>{g === again ? 'Play again' : GAMES[g].name}</b>
              <small>{g === again ? GAMES[g].name : GAMES[g].kind}</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}

/** Which songs the games take: today's charts and yours, or only yours (the same choice as in
 *  Settings → Playback → Daily games). */
export function SongsSwitch(): React.JSX.Element {
  const value = useApp((s) => (s.settings.gameSongs === 'mine' ? 'mine' : 'all'))
  const options: { value: GameSongs; label: string }[] = [
    { value: 'all', label: 'Charts and yours' },
    { value: 'mine', label: 'Only yours' }
  ]
  return (
    <div className="gsongs" role="radiogroup" aria-label="Songs">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'is-on' : ''}
          onClick={() => void setGameSongs(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** The end of a practice game: its score, then another one. */
export function PracticeDone({ game, score, max, marks }: { game: GameId; score: number; max: number; marks?: string[] }): React.JSX.Element {
  return (
    <motion.div key="done" className="ftl__center ftl__done" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
      <small>Practice score</small>
      <b className="ftl__total">{score.toLocaleString()}</b>
      {marks?.length ? (
        <div className="gmarks__list">
          {marks.map((m, i) => (
            <Marks key={i} marks={m} of={marksOf(game, m)} />
          ))}
        </div>
      ) : (
        <p className="ftl__hint">{Math.round((score / Math.max(1, max)) * 100)}% of the words.</p>
      )}
      <PracticePicker again={game} />
      <div className="ftl__actions">
        <button className="btn" onClick={closeDailyGame}>
          Close
        </button>
      </div>
    </motion.div>
  )
}

export interface GuessOption {
  id: string
  title: string
  sub: string
  image: string | null
}

/** Type a little and pick from the list: the guess is always a real song or album. */
export function GuessBox({
  options,
  placeholder,
  disabled,
  onPick,
  inputRef
}: {
  options: GuessOption[]
  placeholder: string
  disabled?: boolean
  onPick: (o: GuessOption) => void
  inputRef?: React.RefObject<HTMLInputElement | null>
}): React.JSX.Element {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const own = useRef<HTMLInputElement | null>(null)
  const ref = inputRef ?? own
  // each option also in its spoken spelling, so "cejtim" finds "Cítím"
  const indexed = useMemo(
    () =>
      options.map((o) => ({
        o,
        title: plain(o.title),
        all: plain(`${o.title} ${o.sub}`),
        loose: `${o.title} ${o.sub}`.split(/\s+/).map(looseWord).join(' ')
      })),
    [options]
  )
  const found = useMemo(() => {
    const raw = q.trim().split(/\s+/).filter(Boolean)
    const words = raw.map(plain).filter(Boolean)
    if (!words.length) return []
    const loose = raw.map(looseWord).filter(Boolean)
    const hit = indexed.filter((x) => words.every((w) => x.all.includes(w)) || loose.every((w) => x.loose.includes(w)))
    // titles that start with what you typed come first
    hit.sort((a, b) => Number(b.title.startsWith(words[0])) - Number(a.title.startsWith(words[0])))
    return hit.slice(0, 6).map((x) => x.o)
  }, [q, indexed])
  const pick = (o: GuessOption | undefined): void => {
    if (!o) return
    onPick(o)
    setQ('')
    setAt(0)
  }
  return (
    <div className="gguess">
      {found.length > 0 && !disabled && (
        <ul className="gguess__list" role="listbox">
          {found.map((o, i) => (
            <li key={o.id} role="option" aria-selected={i === at}>
              <button
                className={i === at ? 'is-at' : ''}
                onMouseEnter={() => setAt(i)}
                onMouseDown={(e) => {
                  // keeps the focus in the box
                  e.preventDefault()
                  pick(o)
                }}
              >
                {o.image && <img src={o.image} alt="" />}
                <span>
                  <b>{o.title}</b>
                  <small>{o.sub}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={ref}
        className="gguess__input"
        value={q}
        disabled={disabled}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        aria-label={placeholder}
        onChange={(e) => {
          setQ(e.target.value)
          setAt(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setAt((a) => Math.min(found.length - 1, a + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setAt((a) => Math.max(0, a - 1))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(found[at])
          } else if (e.key === 'Escape' && q) {
            // the first Escape clears the box, the next closes the game
            e.stopPropagation()
            setQ('')
          }
        }}
      />
    </div>
  )
}

/** A wrong guess or a skip in the list of tries. */
export interface Try {
  kind: 's' | 'x' | 'h'
  label?: string
}

/** The six tries of a round, filled from the top. */
export function Tries({ tries, of = 6 }: { tries: Try[]; of?: number }): React.JSX.Element {
  return (
    <ol className="gtries">
      {Array.from({ length: of }, (_, i) => {
        const t = tries[i]
        return (
          <li key={i} className={t ? `is-${t.kind}` : i === tries.length ? 'is-now' : ''}>
            {t ? (t.kind === 's' ? 'Skipped' : t.label) : ''}
          </li>
        )
      })}
    </ol>
  )
}
