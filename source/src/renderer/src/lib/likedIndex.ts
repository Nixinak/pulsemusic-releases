// Your liked songs, kept on disk (IndexedDB) so a page can ask "which of my liked songs are by
// this artist?" without reading the whole list from Spotify each time. Newest first, it grows
// from the newest end: each visit checks the newest page (one request) and reads a few older
// pages until the whole list is known. Through your Spotify web account that costs nothing;
// through Pulse's own key it takes at most a dozen requests per run, waiting for room in the
// long windows, so it never pushes Pulse towards Spotify's limit.
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { Paging, STrack } from './types'
import { api, webRouteOpen } from './spotify'
import { readSaved, writeSaved } from './persist'

const KEY = 'liked-index-v1'
const PAGE = 50
const HEAD_FRESH = 10 * 60_000

interface Index {
  /** when the newest page was last checked */
  at: number
  total: number
  complete: boolean
  items: STrack[]
}

interface State {
  index: Index | null
  loading: boolean
}

export const useLikedIndex = create<State>(() => ({ index: null, loading: false }))
const set = useLikedIndex.setState
const get = (): Index | null => useLikedIndex.getState().index

/** only what the lists need, so thousands of songs stay small on disk */
const slim = (t: STrack): STrack => ({
  id: t.id,
  name: t.name,
  uri: t.uri,
  duration_ms: t.duration_ms,
  explicit: t.explicit,
  type: 'track',
  artists: (t.artists ?? []).map((a) => ({ id: a.id, name: a.name, uri: a.uri }) as STrack['artists'][number]),
  album: t.album
    ? ({
        id: t.album.id,
        name: t.album.name,
        uri: t.album.uri,
        images: [...(t.album.images ?? [])]
          .sort((a, b) => (a.width ?? 0) - (b.width ?? 0))
          .filter((i, n, all) => (i.width ?? 0) >= 280 || n === all.length - 1)
          .slice(0, 1)
      } as STrack['album'])
    : undefined
})

let saveTimer = 0
function save(): void {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    const i = get()
    if (i) void writeSaved(KEY, i)
  }, 800)
}

let loaded: Promise<void> | null = null
function loadFromDisk(): Promise<void> {
  loaded ??= readSaved<Index>(KEY).then((s) => {
    if (s?.d && !get()) set({ index: s.d })
  })
  return loaded
}

const page = (offset: number, background: boolean): Promise<Paging<{ added_at: string; track: STrack }>> =>
  api('/me/tracks', { query: { limit: PAGE, offset }, background, patient: background })

/** The newest page: new likes go on top. One request when nothing changed. */
async function refreshHead(): Promise<void> {
  const cur = get()
  if (cur && Date.now() - cur.at < HEAD_FRESH) return
  const known = new Set(cur?.items.map((t) => t.id))
  const fresh: STrack[] = []
  let total = 0
  let hit = !cur
  for (let n = 0; n < 6 && !hit; n++) {
    const p = await page(n * PAGE, n > 0)
    total = p.total
    for (const it of p.items) {
      if (!it.track?.id) continue
      if (known.has(it.track.id)) {
        hit = true
        break
      }
      fresh.push(slim(it.track))
    }
    if (!p.next) hit = true
  }
  if (!cur) {
    const p = await page(0, false)
    const items = p.items.filter((x) => x.track?.id).map((x) => slim(x.track))
    set({ index: { at: Date.now(), total: p.total, complete: !p.next, items } })
    return save()
  }
  if (!hit) {
    // more new likes than we looked through: start again from what was just read
    set({ index: { at: Date.now(), total, complete: false, items: fresh } })
    return save()
  }
  let items = [...fresh, ...cur.items]
  let complete = cur.complete
  // songs unliked somewhere else: the count no longer adds up, so read the older part again
  if (complete && items.length > total) {
    items = items.slice(0, fresh.length + PAGE)
    complete = false
  }
  set({ index: { at: Date.now(), total: total || cur.total, complete, items } })
  save()
}

/** A few older pages, until the whole list is known. */
async function grow(): Promise<void> {
  const budget = webRouteOpen() ? 80 : 12
  for (let n = 0; n < budget; n++) {
    const cur = get()
    if (!cur || cur.complete) return
    const p = await page(cur.items.length, true)
    const have = new Set(cur.items.map((t) => t.id))
    const more = p.items.filter((x) => x.track?.id && !have.has(x.track.id)).map((x) => slim(x.track))
    const complete = !p.next || cur.items.length + p.items.length >= p.total || !p.items.length
    set({ index: { ...cur, total: p.total, complete, items: [...cur.items, ...more] } })
    save()
  }
}

let running: Promise<void> | null = null
/** Brings the index up to date (cheaply); called when a page needs it. */
export function ensureLikedIndex(): Promise<void> {
  running ??= (async () => {
    set({ loading: true })
    try {
      await loadFromDisk()
      await refreshHead()
      await grow()
    } catch {
      /* try again next time */
    } finally {
      set({ loading: false })
      running = null
    }
  })()
  return running
}

// likes and unlikes made in Pulse land at once
window.addEventListener('pulse:library-changed', (e) => {
  const { uris, saved } = (e as CustomEvent<{ uris: string[]; saved: boolean }>).detail
  const cur = get()
  if (!cur) return
  const ids = new Set(uris.filter((u) => u.startsWith('spotify:track:')).map((u) => u.slice(14)))
  if (!ids.size) return
  if (saved) {
    // the event only has the song's address, so read the newest page of likes (one request,
    // once for a quick run of likes) and the song shows up on its artist's page right away
    set({ index: { ...cur, at: 0 } })
    window.clearTimeout(likeTimer)
    likeTimer = window.setTimeout(() => void refreshAfterLike(), 1200)
  } else set({ index: { ...cur, total: Math.max(0, cur.total - ids.size), items: cur.items.filter((t) => !ids.has(t.id)) } })
  save()
})

let likeTimer = 0
async function refreshAfterLike(): Promise<void> {
  // a run already under way may have read the list before this like: wait for it, then look again
  if (running) await running
  await ensureLikedIndex()
}

/** Your liked songs by one artist (newest like first), and whether the whole list was checked. */
export function useLikedByArtist(artistId: string): { tracks: STrack[]; complete: boolean } {
  const index = useLikedIndex((s) => s.index)
  useEffect(() => {
    void ensureLikedIndex()
  }, [artistId])
  const tracks = useMemo(() => (index ? index.items.filter((t) => t.artists.some((a) => a.id === artistId)) : []), [index, artistId])
  return { tracks, complete: !!index?.complete }
}
