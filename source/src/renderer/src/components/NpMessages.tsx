// The Words look: the lyrics on black, word by word, like an animated-lyrics video, and then some
// things no player does:
//  - Rhymes light up. Words that rhyme across nearby lines (the vowels of their last syllables
//    match, the way rap rhymes) wear the same colour, so the rhyme scheme is right there on screen,
//    and the highlight on the word being sung takes its rhyme's colour.
//  - Held words stretch: a word sung long spreads its letters and fills from left to right while
//    it lasts.
//  - Hard words slam: a word that lands on a kick, or is shouted (CAPS, "!"), drops in big and
//    shakes the screen.
//  - Ad-libs, the bits in brackets "(yeah)", fly off to the side in outline, small and tilted.
//  - The chorus floods the screen with the cover's colour: lines the song repeats are found
//    ahead of time.
//  - The camera moves: each new line turns the stack a little in 3D, and the lines before sink
//    back and blur.
// Some words bring a small picture (📷 camera, 💵 cash). Behind it all the cover's colours drift
// and glow on the beat.
import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { getLyrics, type Lyrics as LyricsData, type SyncedLine } from '@/lib/lyrics'
import { livePosition, usePlayer, type PlayerTrack } from '@/lib/player'
import { Emo } from './Emoji'
import { readBeat, useBeat } from '@/lib/beat'
import { useApp } from '@/lib/store'

interface Word {
  i: number
  text: string
  start: number
  end: number
  /** Which line of the song it belongs to. */
  line: number
  /** Which row of the stack it sits on (one to three words share a row; -1 for ad-libs). */
  row: number
  /** In brackets: flies off to the side instead of joining the stack. */
  adlib?: boolean
  /** Index of its rhyme's colour, when it rhymes with a word nearby. */
  rhyme?: number
  /** Sung long enough to stretch. */
  held?: boolean
  /** CAPS or "!": always slams. */
  shout?: boolean
  /** Part of a line the song repeats (the chorus). */
  chorus?: boolean
}

/** Pictures for common words: before things, after people (as in the video: "📷 camera", "you 👤"). */
const BEFORE: Record<string, string> = {
  camera: '📷',
  cash: '💵',
  money: '💸',
  dollar: '💵',
  film: '🎞️',
  phone: '📱',
  iphone: '📱',
  call: '📞',
  text: '💬',
  car: '🚗',
  road: '🛣️',
  city: '🏙️',
  home: '🏠',
  house: '🏠',
  heart: '❤️',
  love: '❤️',
  kiss: '💋',
  lips: '💋',
  fire: '🔥',
  night: '🌙',
  moon: '🌙',
  star: '⭐',
  sun: '☀️',
  rain: '🌧️',
  sky: '🌌',
  ocean: '🌊',
  sea: '🌊',
  wave: '🌊',
  water: '💧',
  splash: '💦',
  ice: '🧊',
  diamond: '💎',
  chain: '⛓️',
  watch: '⌚',
  time: '⏰',
  clock: '🕒',
  crown: '👑',
  king: '👑',
  queen: '👑',
  eyes: '👀',
  smoke: '💨',
  drink: '🍸',
  cup: '🥤',
  party: '🎉',
  dance: '💃',
  music: '🎵',
  song: '🎵',
  radio: '📻',
  plane: '✈️',
  flight: '✈️',
  bag: '👜',
  shoes: '👟',
  key: '🔑',
  door: '🚪',
  ghost: '👻',
  devil: '😈',
  angel: '😇',
  gold: '🥇',
  rose: '🌹',
  flower: '🌸',
  snow: '❄️',
  cold: '🥶',
  world: '🌍'
}
const AFTER: Record<string, string> = {
  you: '👤',
  me: '🙋',
  she: '💁‍♀️',
  her: '💁‍♀️',
  he: '🙎‍♂️',
  him: '🙎‍♂️',
  sweetie: '👱‍♀️',
  baby: '👶',
  girl: '👧',
  boy: '👦',
  mama: '👩',
  bro: '🫂',
  friends: '🫂'
}
function pictureOf(text: string): { before?: string; after?: string } {
  const w = text.toLowerCase().replace(/[^a-z']/g, '')
  const base = w.replace(/'s$/, '').replace(/s$/, '')
  return { before: BEFORE[w] ?? BEFORE[base], after: AFTER[w] }
}

type Raw = Omit<Word, 'row'>

/** When each word is sung: exact with word timings, estimated from its length otherwise.
 *  Words in brackets are ad-libs. */
function toWords(lines: SyncedLine[]): Word[] {
  const out: Raw[] = []
  const timed = new Set<number>()
  lines.forEach((l, li) => {
    const text = l.text.trim()
    if (!text || /^[♪♫\s.…-]+$/.test(text)) return
    const next = lines[li + 1]?.timeMs
    let inBrackets = false
    const push = (raw: string, start: number, end: number): void => {
      let t = raw.trim()
      if (!t) return
      const opens = /^[([]/.test(t)
      const adlib = inBrackets || opens
      if (opens) inBrackets = true
      if (/[)\]][,.!?]*$/.test(t)) inBrackets = false
      t = t.replace(/^[([]+|[)\]]+(?=[,.!?]*$)/g, '')
      if (!t) return
      const letters = t.replace(/[^\p{L}]/gu, '')
      out.push({
        i: out.length,
        text: t,
        start,
        end,
        line: li,
        adlib,
        shout: /!$/.test(t) || (letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase())
      })
    }
    if (l.words?.length) {
      timed.add(li)
      l.words.forEach((w, k) => push(w.text, w.timeMs, l.words![k + 1]?.timeMs ?? Math.min(next ?? w.timeMs + 900, w.timeMs + 1400)))
      return
    }
    const parts = text.split(/\s+/).filter(Boolean)
    const natural = text.length * 62 + 600
    const span = Math.max(400, Math.min(next ?? l.timeMs + natural, l.timeMs + natural) - l.timeMs)
    const total = parts.reduce((n, p) => n + p.length + 2, 0) || 1
    let t = l.timeMs
    for (const p of parts) {
      const d = ((p.length + 2) / total) * span
      push(p, t, t + d)
      t += d
    }
  })
  for (const w of out) w.held = timed.has(w.line) && !w.adlib && w.end - w.start >= 680 && w.text.replace(/[^\p{L}]/gu, '').length >= 2
  markChorus(out, lines)
  markRhymes(out)
  // the last word of a line rings out until the next word comes (capped), so nothing blinks off
  for (let k = 0; k < out.length - 1; k++) if (out[k + 1].start - out[k].end < 300) out[k].end = Math.max(out[k].end, out[k + 1].start - 10)
  return toRows(out)
}

/* ---------- rhymes ---------- */

/** Little words that rhyme with everything and mean nothing for the scheme. */
const STOP = new Set(
  'the and you your that this with for are was but not its it’s i’m all out get got can just like what when then them they she her his him have has had from will been were into onto who how why where there here a an to of in on is be me my we us so no oh ah uh yeah hey jsem jsi je jsou to ten ta ty ti tak ale jak kde kdo co aby jen ani jako když kdyz mam mám mi me mě ma má se si na do od po za ze že pro pri při uz už ještě jeste jo ne no nebo a i v s z k u o'.split(
    ' '
  )
)
const plain = (w: string): string =>
  w
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z]/g, '')

/** What has to match for two words to rhyme: the vowels of the last two syllables and the
 *  sound the word ends on (Czech, Slovak and English rap rhyme on vowels first). */
function rhymeKey(word: string): string | null {
  const w = plain(word)
  if (w.length < 3 || STOP.has(w) || STOP.has(word.toLowerCase())) return null
  const groups = [...w.matchAll(/[aeiouy]+/g)]
  if (!groups.length) return null
  const last = groups[groups.length - 1]
  const tail = w.slice(last.index!)
  const vowel = last[0].slice(-1)
  const end = tail.slice(last[0].length)
  // the ending's sound class: open (a vowel), or its last consonant (n and m sound alike)
  const coda = end ? end.slice(-1).replace('m', 'n') : '-'
  const before = groups.length > 1 ? groups[groups.length - 2][0].slice(-1) : '_'
  return before + vowel + coda
}

/** Colours words that rhyme with a line ending within three lines of them. */
function markRhymes(words: Raw[]): void {
  const lineEnds = new Map<number, Raw>()
  for (const w of words) if (!w.adlib) lineEnds.set(w.line, w)
  // where each ending sound appears, by line
  const ends = new Map<string, { line: number; text: string }[]>()
  for (const w of lineEnds.values()) {
    const k = rhymeKey(w.text)
    if (!k) continue
    if (!ends.has(k)) ends.set(k, [])
    ends.get(k)!.push({ line: w.line, text: plain(w.text) })
  }
  const colourOf = new Map<string, number>()
  for (const w of words) {
    if (w.adlib) continue
    const k = rhymeKey(w.text)
    const list = k ? ends.get(k) : undefined
    if (!k || !list) continue
    const me = plain(w.text)
    // another line nearby ends on the same sound with a different word
    const partner = list.some((e) => Math.abs(e.line - w.line) <= 3 && e.text !== me && (e.line !== w.line || lineEnds.get(w.line) !== w))
    if (!partner) continue
    if (!colourOf.has(k)) colourOf.set(k, colourOf.size)
    w.rhyme = colourOf.get(k)! % RHYME_COLOURS.length
  }
}

/** The rhyme colours: bright, far apart, all readable on black. */
const RHYME_COLOURS = ['#ff6b9a', '#4fd8ff', '#c8ff4d', '#ffb648', '#b88cff', '#43f5bf']

/** Lines the song sings again (not the short ones): the chorus. */
function markChorus(words: Raw[], lines: SyncedLine[]): void {
  const norm = lines.map((l) => plain(l.text.replace(/\(.*?\)/g, '')))
  const count = new Map<string, number>()
  for (const n of norm) if (n.length >= 10) count.set(n, (count.get(n) ?? 0) + 1)
  const repeated = new Set([...count].filter(([, c]) => c >= 2).map(([n]) => n))
  const share = norm.filter((n) => repeated.has(n)).length / Math.max(1, norm.filter(Boolean).length)
  // a song that repeats almost everything has no chorus to point out
  if (!repeated.size || share > 0.75) return
  for (const w of words) if (repeated.has(norm[w.line])) w.chorus = true
}

/** How many rows stay on screen. */
const KEEP = 4

/** Puts the words on rows of one to three: a row ends with the song's line, after a comma or
 *  full stop, when it gets long, and a long word gets a row of its own. Ad-libs get none. */
function toRows(words: Raw[]): Word[] {
  let row = -1
  let count = 0
  let chars = 0
  let prev: Raw | null = null
  return words.map((w) => {
    if (w.adlib) return { ...w, row: -1 }
    const len = w.text.length
    const fresh = !prev || prev.line !== w.line || count >= 3 || /[,.!?;:…]$/.test(prev.text) || chars + len > 15 || len >= 9 || (prev && prev.text.length >= 9)
    if (fresh) {
      row++
      count = 0
      chars = 0
    }
    count++
    chars += len + 1
    prev = w
    return { ...w, row }
  })
}

/** A steady wobble per line, so the camera turns the same way every time a song is played. */
const swing = (n: number, salt: number): number => {
  const x = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453
  return (x - Math.floor(x)) * 2 - 1
}

function Token({ w, now, old, slam }: { w: Word; now: boolean; old: boolean; slam: boolean }): React.JSX.Element {
  const pic = useMemo(() => pictureOf(w.text), [w.text])
  const colour = w.rhyme !== undefined ? RHYME_COLOURS[w.rhyme] : undefined
  return (
    <motion.span
      layout="position"
      className={`kw ${now ? 'is-now' : ''} ${old ? 'is-old' : ''} ${w.held ? 'is-held' : ''} ${colour ? 'is-rhyme' : ''} ${slam ? 'is-slam' : ''}`}
      style={colour ? ({ '--rh': colour } as React.CSSProperties) : undefined}
      initial={slam ? { opacity: 0, scale: 1.7, filter: 'blur(0px)' } : { opacity: 0, y: '0.45em', filter: 'blur(8px)' }}
      animate={{ opacity: old ? 0.5 : 1, y: 0, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, filter: 'blur(6px)', transition: { duration: 0.2 } }}
      transition={slam ? { type: 'spring', stiffness: 700, damping: 26, mass: 0.6 } : { type: 'spring', stiffness: 420, damping: 36, mass: 0.7 }}
    >
      {pic.before && (
        <span className="kw__pic">
          <Emo>{pic.before}</Emo>
        </span>
      )}
      <span className="kw__text">{w.text}</span>
      {pic.after && (
        <span className="kw__pic">
          <Emo>{pic.after}</Emo>
        </span>
      )}
    </motion.span>
  )
}

/** An ad-lib: off to one side, in outline, tilted, gone in a moment. */
function Adlib({ w }: { w: Word }): React.JSX.Element {
  const side = swing(w.i, 3) > 0 ? 1 : -1
  const tilt = swing(w.i, 5) * 9
  const y = swing(w.i, 7) * 18
  return (
    <motion.span
      className="kw-adlib"
      // beside the stack, not out at the window's edge
      style={{ left: `calc(50% + ${side * (25 + Math.abs(swing(w.i, 9)) * 7)}vw)`, top: `${34 + y}%` } as React.CSSProperties}
      initial={{ opacity: 0, scale: 0.6, rotate: tilt - side * 10, x: side * -40 }}
      animate={{ opacity: 1, scale: 1, rotate: tilt, x: 0 }}
      exit={{ opacity: 0, scale: 1.15, x: side * 30, filter: 'blur(6px)', transition: { duration: 0.4 } }}
      transition={{ type: 'spring', stiffness: 380, damping: 22 }}
    >
      {w.text}
    </motion.span>
  )
}

interface Shown {
  idx: number
  singing: boolean
  /** ad-libs on screen */
  adlibs: string
}

function Live({ lines, root }: { lines: SyncedLine[]; root: React.RefObject<HTMLDivElement | null> }): React.JSX.Element {
  const words = useMemo(() => toWords(lines), [lines])
  const [state, setState] = useState<Shown>({ idx: -1, singing: false, adlibs: '' })
  const last = useRef(state)
  const stack = useRef<HTMLDivElement>(null)
  /** words that landed hard, decided the moment they're sung */
  const slams = useRef(new Set<number>())
  useEffect(() => {
    slams.current.clear()
    let raf = 0
    let kick = 0
    let lastIdx = -1
    const tick = (): void => {
      raf = requestAnimationFrame(tick)
      const beat = readBeat()
      kick += (beat.kick - kick) * (beat.kick > kick ? 0.6 : 0.14)
      const el = root.current
      el?.style.setProperty('--kick', kick.toFixed(3))
      const pos = livePosition(usePlayer.getState()) + 40
      let lo = 0
      let hi = words.length - 1
      let idx = -1
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (words[mid].start <= pos) {
          idx = mid
          lo = mid + 1
        } else hi = mid - 1
      }
      // the stack follows the last sung word of the stack itself (ad-libs float apart)
      let main = idx
      while (main >= 0 && words[main].adlib) main--
      const w = words[main]
      // how far through the word being sung: held words stretch and fill with it
      if (w) el?.style.setProperty('--p', Math.min(1, Math.max(0, (pos - w.start) / Math.max(1, w.end - w.start))).toFixed(3))
      // a word that lands on a kick, or is shouted, slams (and shakes the screen)
      if (main !== lastIdx && main >= 0) {
        // only when the song moves on by itself (not on a jump back or ahead)
        if (main > lastIdx && main - lastIdx <= 6) {
          const hard = !!w && (w.shout || (beat.kick > 0.72 && beat.live && w.text.length >= 3 && (w.chorus || w.rhyme !== undefined)))
          if (hard) {
            slams.current.add(main)
            stack.current?.animate(
              [{ translate: '0 0' }, { translate: '-0.06em 0.04em' }, { translate: '0.05em -0.03em' }, { translate: '-0.02em 0.02em' }, { translate: '0 0' }],
              { duration: 320, easing: 'ease-out' }
            )
          }
        }
        lastIdx = main
      }
      // the stack clears in a long pause, so the screen goes black between parts of the song
      const cleared = !!w && pos > w.end + 2600 && (!words[main + 1] || words[main + 1].start - w.end > 2600)
      const singing = !!w && pos <= w.end + 250
      let adlibs = ''
      for (let k = idx; k >= 0 && k > idx - 12; k--) if (words[k].adlib && pos < words[k].end + 1700) adlibs += `${k},`
      const next = { idx: cleared ? -1 : main, singing, adlibs }
      if (next.idx !== last.current.idx || next.singing !== last.current.singing || next.adlibs !== last.current.adlibs) {
        last.current = next
        setState(next)
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [words, root])

  const cur = words[state.idx]
  // the last few rows; rows from the line before sink back, and a line after a breath starts the
  // stack again. Words show on their row as they're sung.
  const rows: Word[][] = []
  if (cur) {
    for (let k = state.idx; k >= 0; k--) {
      const w = words[k]
      if (w.adlib) continue
      let after = k + 1
      while (words[after]?.adlib) after++
      const nx = words[after]
      if (k < state.idx && nx && nx.row !== w.row && nx.start - w.end > 1200) break
      if (!rows.length || rows[0][0].row !== w.row) {
        if (rows.length >= KEEP) break
        rows.unshift([])
      }
      rows[0].unshift(w)
    }
  }
  const adlibs = state.adlibs
    .split(',')
    .filter(Boolean)
    .map((k) => words[Number(k)])
  const chorus = !!cur?.chorus && state.singing
  // the camera: each line turns the stack a little; a breath brings it back to the middle
  const line = cur?.line ?? -1
  const cam = line >= 0 ? { rotateY: swing(line, 1) * 9, rotateX: swing(line, 2) * 4, x: `${swing(line, 4) * 2.2}vw` } : { rotateY: 0, rotateX: 0, x: '0vw' }
  useEffect(() => {
    root.current?.classList.toggle('is-chorus', chorus)
  }, [chorus, root])
  return (
    <>
      <motion.div className="kw-cam" animate={cam} transition={{ type: 'spring', stiffness: 40, damping: 14, mass: 1.2 }}>
        <div ref={stack} className="kw-stack">
          <AnimatePresence initial={false}>
            {rows.map((r, n) => (
              <motion.div
                key={r[0].row}
                layout="position"
                className={`kw-row ${n < rows.length - 1 && r[0].line !== cur?.line ? 'is-past' : ''}`}
                exit={{ opacity: 0, y: '-0.3em', filter: 'blur(8px)', transition: { duration: 0.24 } }}
                transition={{ type: 'spring', stiffness: 380, damping: 38 }}
              >
                <AnimatePresence initial={false}>
                  {r.map((w) => (
                    <Token key={w.i} w={w} now={w.i === state.idx && state.singing} old={!!cur && w.line !== cur.line} slam={slams.current.has(w.i)} />
                  ))}
                </AnimatePresence>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </motion.div>
      <AnimatePresence>
        {adlibs.map((w) => (
          <Adlib key={w.i} w={w} />
        ))}
      </AnimatePresence>
    </>
  )
}

/** No timed lyrics: the song's name in the same type, quietly. */
function Title({ track, note }: { track: PlayerTrack; note: string | null }): React.JSX.Element {
  return (
    <div className="kw-stack kw-stack--title">
      {track.name.split(/\s+/).map((t, i) => (
        <motion.span key={i} className="kw" initial={{ opacity: 0, y: '0.3em' }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}>
          <span className="kw__text">{t}</span>
        </motion.span>
      ))}
      <motion.span className="kw-note" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.4 }}>
        {track.artists.map((a) => a.name).join(', ')}
        {note ? `, ${note}` : ''}
      </motion.span>
    </div>
  )
}

export function WordsLyrics({ track }: { track: PlayerTrack }): React.JSX.Element {
  const [data, setData] = useState<LyricsData | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const reduce = useApp((s) => s.settings.reduceMotion)
  const paused = usePlayer((s) => s.paused)
  useBeat(!reduce && !paused)
  useEffect(() => {
    let alive = true
    setData(null)
    void getLyrics({
      id: track.id,
      name: track.name,
      artists: track.artists.map((a) => a.name),
      album: track.album.name,
      durationMs: track.durationMs
    }).then((d) => alive && setData(d))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.id])
  return (
    <div ref={root} className={`kwords ${paused ? 'is-paused' : ''}`}>
      <div className="kwords__glow" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      {data?.kind === 'synced' ? (
        <Live key={track.id} lines={data.lines} root={root} />
      ) : data ? (
        <Title track={track} note={data.kind === 'instrumental' ? 'instrumental' : null} />
      ) : null}
    </div>
  )
}
