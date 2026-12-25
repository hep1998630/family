// lib/merge/review.ts — the suggestion list's count, dismissal keys and the
// plain-Arabic text «نسخ للمراجعة» copies, so the owner can send the pending
// suggestions to someone else to check. Pure.

import { describeText, type PersonDescription } from './describePerson'
import type { DuplicatePair } from './findDuplicates'
import { STRENGTH_LABEL } from './reasons'

const ar = (n: number) => n.toLocaleString('ar-EG')

/** «اقتراح واحد» · «اقتراحان» · «٥ اقتراحات» · «١٢ اقتراحاً». */
export function countSuggestions(n: number): string {
  if (n === 0) return 'لا اقتراحات'
  if (n === 1) return 'اقتراح واحد'
  if (n === 2) return 'اقتراحان'
  const lastTwo = n % 100
  return lastTwo >= 3 && lastTwo <= 10 ? `${ar(n)} اقتراحات` : `${ar(n)} اقتراحاً`
}

/** The same key whichever entry comes first. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

const indent = (text: string) => text.split('\n').map(l => `   ${l}`).join('\n')

export function reviewText(
  items: { pair: DuplicatePair; keep: PersonDescription; drop: PersonDescription; candidates?: PersonDescription[] }[],
  familyName = '',
): string {
  const head = `اقتراحات دمج أشخاص مكررين${familyName ? ` — ${familyName}` : ''} (${countSuggestions(items.length)})`
  const body = items.map(({ pair, keep, drop, candidates }, i) => (pair.candidates && candidates && candidates.length > 1
    ? [
        `${ar(i + 1)}. [${STRENGTH_LABEL[pair.strength]}] ${pair.reason}`,
        indent(indent(describeText(drop))),
        `   قد يكون أحد هؤلاء:`,
        ...candidates.map((c, j) => [
          `   ${['أ', 'ب', 'ج', 'د', 'هـ', 'و', 'ز', 'ح'][j] ?? ar(j + 1)}) [${STRENGTH_LABEL[pair.candidates![j].strength]}] ${pair.candidates![j].reason}`,
          indent(indent(describeText(c))),
        ].join('\n')),
      ]
    : [
        `${ar(i + 1)}. [${STRENGTH_LABEL[pair.strength]}] ${pair.reason}`,
        `   الأول (سيبقى إن دُمجا):`,
        indent(indent(describeText(keep))),
        `   الثاني:`,
        indent(indent(describeText(drop))),
      ]).join('\n'))
  return [head, '', ...body.flatMap(b => [b, ''])].join('\n').trimEnd() + '\n'
}
