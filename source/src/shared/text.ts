/** Control characters, invisible characters and direction overrides: they can hide text or make
 *  "gpj.exe" read as "exe.jpg". The zero-width joiner stays, because emoji like 👨‍👩‍👧 use it. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f­؜ᅟᅠ᠎​‌‎‏‪-‮⁠-⁯ㅤ﻿￹-￻]/g

/** Text from outside (a party guest's name, a name in a link) made safe to show: normalized,
 *  without hidden characters, trimmed and cut to `max` characters. */
export const cleanText = (v: unknown, max: number): string =>
  String(v ?? '')
    .normalize('NFC')
    .replace(HIDDEN, '')
    .trim()
    .slice(0, max)
