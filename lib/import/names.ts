// lib/import/names.ts — comparing names the way this family writes them.
//
// Compound names are written both with and without the space: «عبد الله» /
// «عبدالله», «علاء الدين» / «علاءالدين», «أبو هريرة» / «أبوهريرة». They are the
// same name, so every comparison here ignores spaces, and «the first name»
// keeps a compound together.

import { normalizeArabic } from '@/lib/search/arabic'

/** Words that start a compound name: «عبد الله», «أبو بكر», «أم كلثوم». */
const PREFIXES = new Set(['عبد', 'ابو', 'ام'])
/** Words that end one: «علاء الدين», «فضل الله», «عبد الرحمن». */
const SUFFIXES = new Set(['الدين', 'الله', 'الرحمن'])

/** The name in comparable form with no spaces at all: «عبد الله» ≡ «عبدالله». */
export const compactName = (name: string) => normalizeArabic(name).replace(/\s+/g, '')

/** Whether two names are the same name (Arabic-normalised, spaces ignored). */
export const sameName = (a: string, b: string) => compactName(a) === compactName(b)

/**
 * The name's words with compounds joined (original spelling kept):
 * «عبد الله محمد» → [«عبدالله», «محمد»], «مجد الدين أحمد» → [«مجدالدين», «أحمد»].
 */
export function nameWords(name: string): string[] {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const out: string[] = []
  for (let i = 0; i < words.length; i++) {
    let w = words[i]
    if (PREFIXES.has(normalizeArabic(w)) && i + 1 < words.length) w += words[++i]
    if (out.length > 0 && SUFFIXES.has(normalizeArabic(w))) out[out.length - 1] += w
    else out.push(w)
  }
  return out
}

/** The first name, compounds kept whole: «عبد الله محمد» → «عبدالله». */
export const firstName = (name: string) => nameWords(name)[0] ?? ''

/** The first name in comparable form, for the «ربما موجود» rule. */
export const firstNameKey = (name: string) => compactName(firstName(name))
