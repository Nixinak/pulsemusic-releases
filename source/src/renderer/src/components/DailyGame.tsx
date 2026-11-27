// Opens today's daily game over everything: Finish the Line, Name the Intro, Pixel Cover or Head to Head,
// whichever the day picked (or the one already played today, to show its result), or a
// practice game of your choice once today's is played.
import { createPortal } from 'react-dom'
import { AnimatePresence } from 'motion/react'
import { todayGame, useDailyGame } from '@/lib/dailyGame'
import { LineGame } from './FinishTheLine'
import { IntroGame } from './IntroGame'
import { CoverGame } from './CoverGame'
import { DuelGame } from './DuelGame'

export function DailyGame(): React.JSX.Element {
  const open = useDailyGame((s) => s.open)
  const practice = useDailyGame((s) => s.practice)
  const run = useDailyGame((s) => s.practiceRun)
  // read again on every open, so a game that started before midnight isn't swapped mid-game
  const game = open ? (practice ?? todayGame()) : null
  // each practice game is a new one, even of the same game ("Play again")
  const key = `${game}-${practice ? run : 'today'}`
  return createPortal(
    <AnimatePresence>
      {game === 'line' && <LineGame key={key} practice={!!practice} />}
      {game === 'intro' && <IntroGame key={key} practice={!!practice} />}
      {game === 'cover' && <CoverGame key={key} practice={!!practice} />}
      {game === 'duel' && <DuelGame key={key} practice={!!practice} />}
    </AnimatePresence>,
    document.body
  )
}
