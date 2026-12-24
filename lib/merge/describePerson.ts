// lib/merge/describePerson.ts — who a person is, in family terms, so the
// owner can tell two candidates for «دمج أشخاص مكررين» apart at a glance:
// lineage, branch, parents, spouses, children (by their other parent) and
// siblings. Pure: no database, no React.

import type { TreeIndex } from '@/lib/import/match'
import { firstName } from '@/lib/import/names'
import type { PersonRow, RootRow } from '@/lib/supabase/types'
import { parentsByRole } from './plan'

/** How many names a list shows before «و ٤ آخرون». */
export const NAMES_SHOWN = 8

const ar = (n: number) => n.toLocaleString('ar-EG')

export interface NameList { names: string[]; more: number }
export interface Relative { id: string; name: string; label: string }
export interface ChildGroup {
  /** The children's other parent («من ابتهال»), null when not recorded; absent label when not grouped. */
  otherParent: Relative | null
  children: NameList
}

export interface PersonDescription {
  id: string
  name: string
  nickname: string | null
  photoUrl: string | null
  gender: 'male' | 'female' | null
  birthDate: string | null
  /** «محمد بن عبدالرحمن بن سليمان بن مصطفى فضل الله» — up to 4 generations. */
  lineage: string
  branch: string
  rootId: string
  father: Relative | null
  mother: Relative | null
  /** Each spouse with «ابتهال بنت سعيد», or «(من خارج العائلة)» when they have no parents. */
  spouses: Relative[]
  /** Grouped by the other parent when there is more than one; one ungrouped group otherwise. */
  childGroups: ChildGroup[]
  grouped: boolean
  childCount: number
  /** Only when the person has parents. */
  siblings: NameList | null
}

export const capNames = (names: string[], shown = NAMES_SHOWN): NameList =>
  ({ names: names.slice(0, shown), more: Math.max(0, names.length - shown) })

/** «أحمد، سارة، … و ٤ آخرون». */
export function formatNames(list: NameList): string {
  const text = list.names.join('، ')
  return list.more ? `${text} و ${ar(list.more)} ${list.more === 1 ? 'آخر' : list.more === 2 ? 'آخران' : 'آخرون'}` : text
}

/**
 * The person's name, then their father, grandfather… («بن»; «بنت» for a
 * woman), up to `generations` in all. The founder is written in full
 * (often with the family name), everyone else by their first name.
 */
export function longLineage(id: string, idx: TreeIndex, generations = 4): string {
  const self = idx.real(id)
  if (!self) return ''
  const parts = [self.name]
  let cur: PersonRow = self
  for (let i = 1; i < generations; i++) {
    const father = parentsByRole(cur.id, idx).father
    if (!father) break
    // The founder (the line really ends there) in full: often with the family name.
    const founder = !parentsByRole(father.id, idx).father
    parts.push(`${i === 1 && self.gender === 'female' ? 'بنت' : 'بن'} ${founder ? father.name : firstName(father.name)}`)
    cur = father
  }
  return parts.join(' ')
}

/** «ابتهال بنت سعيد» — the name and their father, for parents and spouses. */
export const shortLineage = (id: string, idx: TreeIndex) => longLineage(id, idx, 2)

export function describePerson(id: string, idx: TreeIndex, roots: Pick<RootRow, 'id' | 'name'>[]): PersonDescription | null {
  const p = idx.real(id)
  if (!p) return null
  const relative = (r: PersonRow): Relative => ({ id: r.id, name: r.name, label: shortLineage(r.id, idx) })
  const { father, mother } = parentsByRole(p.id, idx)

  const spouses = idx.partnersOf(p.id).map(s => ({
    id: s.id, name: s.name,
    label: idx.parentsOf(s.id).length ? shortLineage(s.id, idx) : `${s.name} (من خارج العائلة)`,
  }))

  // Children, by their other parent.
  const children = idx.childrenOf(p.id)
  const groups = new Map<string, { other: PersonRow | null; names: string[] }>()
  for (const c of children) {
    const other = idx.parentsOf(c.id).find(x => x.id !== p.id) ?? null
    const key = other?.id ?? ''
    if (!groups.has(key)) groups.set(key, { other, names: [] })
    groups.get(key)!.names.push(c.name)
  }
  const grouped = groups.size > 1 || spouses.length > 1
  const childGroups: ChildGroup[] = [...groups.values()]
    // spouses' children first, in the order of the spouses; unknown last
    .sort((a, b) => rank(a.other) - rank(b.other))
    .map(g => ({ otherParent: g.other ? relative(g.other) : null, children: capNames(g.names) }))
  function rank(o: PersonRow | null) {
    if (!o) return 1e6
    const i = spouses.findIndex(s => s.id === o.id)
    return i === -1 ? 1e5 : i
  }

  let siblings: NameList | null = null
  const parents = idx.parentsOf(p.id)
  if (parents.length) {
    const seen = new Set<string>([p.id])
    const names: string[] = []
    for (const parent of parents) for (const s of idx.childrenOf(parent.id)) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
      names.push(s.name)
    }
    siblings = capNames(names)
  }

  return {
    id: p.id,
    name: p.name,
    nickname: p.nickname || null,
    photoUrl: p.photo_url || null,
    gender: p.gender === 'male' || p.gender === 'female' ? p.gender : null,
    birthDate: p.birth_date || null,
    lineage: longLineage(p.id, idx),
    branch: roots.find(r => r.id === p.root_id)?.name ?? '',
    rootId: p.root_id,
    father: father ? relative(father) : null,
    mother: mother ? relative(mother) : null,
    spouses,
    childGroups,
    grouped,
    childCount: children.length,
    siblings,
  }
}

/** The tree page centred on this person (opened in a new tab from the merge screen). */
export const treeUrl = (d: Pick<PersonDescription, 'id' | 'rootId'>, base = '/edit') =>
  `${base}?root=${encodeURIComponent(d.rootId)}&focus=${encodeURIComponent(d.id)}`

const spouseWord = (d: PersonDescription) => (d.gender === 'female' ? 'الزوج' : d.gender === 'male' ? 'الزوجة' : 'الزوج/الزوجة')

/** The lines of a card, as plain text (the card itself, and «نسخ للمراجعة»). */
export function describeLines(d: PersonDescription): { label: string; text: string }[] {
  const lines: { label: string; text: string }[] = []
  // (The gender is the card's icon; describeText() writes it as a word.)
  const extra = [d.nickname && `(${d.nickname})`, d.birthDate && `مواليد ${d.birthDate}`].filter(Boolean).join(' · ')
  if (extra) lines.push({ label: '', text: extra })
  if (d.branch) lines.push({ label: 'الفرع', text: d.branch })
  lines.push({
    label: '',
    text: `الأب: ${d.father?.label ?? 'لا أب مسجّل'} — الأم: ${d.mother?.label ?? 'لا أم مسجّلة'}`,
  })
  lines.push({ label: spouseWord(d), text: d.spouses.length ? d.spouses.map(s => s.label).join('، ') : 'لا أحد مسجّل' })
  if (!d.childCount) lines.push({ label: 'الأبناء', text: 'لا أبناء مسجّلون' })
  else if (!d.grouped) lines.push({ label: 'الأبناء', text: formatNames(d.childGroups[0].children) })
  else {
    for (const g of d.childGroups) {
      const from = g.otherParent ? `من ${g.otherParent.name}` : (d.gender === 'female' ? 'من أب غير مسجّل' : 'من أم غير مسجّلة')
      lines.push({ label: 'الأبناء', text: `${from}: ${formatNames(g.children)}` })
    }
  }
  if (d.siblings) lines.push({ label: 'الإخوة', text: d.siblings.names.length ? formatNames(d.siblings) : 'لا إخوة مسجّلون' })
  return lines
}

/** One person as plain text: lineage first, then each line. */
export function describeText(d: PersonDescription): string {
  const gender = d.gender === 'male' ? ' (ذكر)' : d.gender === 'female' ? ' (أنثى)' : ''
  return [`${d.lineage}${gender}`, ...describeLines(d).map(l => (l.label ? `${l.label}: ${l.text}` : l.text))].join('\n')
}
