// The Finish the Line block on a profile: the day streak big, then games played, best streak,
// best score and the share of words got. On your own profile it reads your numbers live and
// offers today's game; on someone else's it shows the numbers copied in after their last game.
import { useDailyGame, statsOf, dayKey } from '@/lib/dailyGame'
import { openFinishTheLine } from './FinishTheLine'
import { MicIcon, PlayIcon } from './Icons'

interface Numbers {
  played: number
  streak: number
  bestStreak: number
  best: number
  avg: number
}

function View({ n, mine, playedToday }: { n: Numbers; mine: boolean; playedToday: boolean }): React.JSX.Element {
  return (
    <div className="gblock">
      <div className="gblock__head">
        <span className="gblock__mark" aria-hidden="true">
          <MicIcon size={18} />
        </span>
        <h3>Finish the Line</h3>
        {mine && !playedToday && (
          <button className="btn btn--accent gblock__play" onClick={openFinishTheLine}>
            <PlayIcon size={14} /> Today’s game
          </button>
        )}
      </div>
      <div className="gblock__streak">
        <b>{n.streak}</b>
        <span>{n.streak === 1 ? 'day in a row' : 'days in a row'}</span>
      </div>
      <dl className="gblock__nums">
        <div>
          <dt>Games</dt>
          <dd>{n.played}</dd>
        </div>
        <div>
          <dt>Best streak</dt>
          <dd>{n.bestStreak}</dd>
        </div>
        <div>
          <dt>Best score</dt>
          <dd>{n.best.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Words right</dt>
          <dd>{n.avg}%</dd>
        </div>
      </dl>
    </div>
  )
}

/** Your own block: live numbers. */
export function MyGameBlock(): React.JSX.Element {
  const days = useDailyGame((s) => s.days)
  const s = statsOf(days)
  return <View n={s} mine playedToday={!!s.today} />
}

/** Someone else's block: their numbers as of their last game (a streak not kept up shows 0). */
export function TheirGameBlock({
  block
}: {
  block: { played?: number; streak?: number; bestStreak?: number; best?: number; avg?: number; at?: string }
}): React.JSX.Element {
  const today = dayKey()
  const y = new Date()
  y.setDate(y.getDate() - 1)
  const alive = block.at === today || block.at === dayKey(y)
  return (
    <View
      n={{ played: block.played ?? 0, streak: alive ? (block.streak ?? 0) : 0, bestStreak: block.bestStreak ?? 0, best: block.best ?? 0, avg: block.avg ?? 0 }}
      mine={false}
      playedToday={false}
    />
  )
}
