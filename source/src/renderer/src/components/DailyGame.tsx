// Opens today's daily game over everything: Finish the Line, Name the Intro or Pixel Cover,
// whichever the day picked (or the one already played today, to show its result).
import { createPortal } from 'react-dom'
import { AnimatePresence } from 'motion/react'
import { todayGame, useDailyGame } from '@/lib/dailyGame'
import { LineGame } from './FinishTheLine'
import { IntroGame } from './IntroGame'
import { CoverGame } from './CoverGame'

export function DailyGame(): React.JSX.Element {
  const open = useDailyGame((s) => s.open)
  // read again on every open, so a game that started before midnight isn't swapped mid-game
  const game = open ? todayGame() : null
  return createPortal(
    <AnimatePresence>
      {game === 'line' && <LineGame key="line" />}
      {game === 'intro' && <IntroGame key="intro" />}
      {game === 'cover' && <CoverGame key="cover" />}
    </AnimatePresence>,
    document.body
  )
}
