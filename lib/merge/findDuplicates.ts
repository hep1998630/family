// lib/merge/findDuplicates.ts — pairs of entries that are probably the same
// real person (see MERGE.md). Pure: no database, no React.
//
// The usual case: a daughter of one branch, «نوال» (child of عبد الكريم), was
// also entered in her husband's branch as a wife from outside, under her
// full name «نوال عبدالكريم». Strongest suggestions first, each with its
// reason in Arabic. Pairs that could never be merged (different genders,
// one the other's ancestor, a couple, two different fathers or mothers)
// are not suggested.

import { indexTree, type ExistingTree, type TreeIndex } from '@/lib/import/match'
import { compactName, firstName } from '@/lib/import/names'
import { normalizeArabic } from '@/lib/search/arabic'
import type { PersonRow } from '@/lib/supabase/types'
import { defaultKeep, isAncestor, parentsByRole } from './plan'

export const MAX_SUGGESTIONS = 200

export type DuplicateRule = 'lineage' | 'sharedLink' | 'sameSpouseName'

export interface DuplicatePair {
  /** The suggested one to keep (the one with parents), and the one to merge into it. */
  keepId: string
  dropId: string
  rule: DuplicateRule
  reason: string
}

/** «بن» / «بنت» / «ابن» between the names don't matter: «نوال بنت عبدالكريم» ≡ «نوال عبدالكريم». */
const CONNECTORS = new Set(['بن', 'بنت', 'ابن'])
const lineageKey = (name: string) =>
  compactName(name.trim().split(/\s+/).filter(w => !CONNECTORS.has(normalizeArabic(w))).join(' '))

export function findDuplicates(tree: ExistingTree, idx: TreeIndex = indexTree(tree)): DuplicatePair[] {
  const people = tree.people.filter(p => !p.is_shortcut)
  const out: DuplicatePair[] = []
  const seen = new Set<string>()
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

  // Two different known fathers (or mothers): a merge would be refused anyway.
  const differentParents = (a: PersonRow, b: PersonRow) => {
    const pa = parentsByRole(a.id, idx), pb = parentsByRole(b.id, idx)
    return (!!pa.father && !!pb.father && pa.father.id !== pb.father.id)
      || (!!pa.mother && !!pb.mother && pa.mother.id !== pb.mother.id)
  }
  const allowed = (a: PersonRow, b: PersonRow) =>
    a.id !== b.id
    && !(a.gender && b.gender && a.gender !== b.gender)
    && !idx.partnersOf(a.id).some(p => p.id === b.id)
    && !isAncestor(a.id, b.id, idx) && !isAncestor(b.id, a.id, idx)
    && !differentParents(a, b)

  const add = (a: PersonRow, b: PersonRow, rule: DuplicateRule, reason: string, keepFirst = false) => {
    const k = pairKey(a.id, b.id)
    if (seen.has(k) || !allowed(a, b)) return
    seen.add(k)
    const [keep, drop] = keepFirst ? [a, b] : defaultKeep(a, b, idx)
    out.push({ keepId: keep.id, dropId: drop.id, rule, reason })
  }

  // a. «الاسم مع اسم الأب»: an in-law with no parents whose name is someone's
  //    name + their father's first name (+ their grandfather's).
  const byLineage = new Map<string, { person: PersonRow; text: string }[]>()
  for (const p of people) {
    const { father } = parentsByRole(p.id, idx)
    if (!father) continue
    const by = (p.gender === 'female' ? 'بنت' : 'بن')
    const withFather = `${p.name} ${firstName(father.name)}`
    const keys: [string, string][] = [[lineageKey(withFather), `${p.name} ${by} ${firstName(father.name)}`]]
    const grand = parentsByRole(father.id, idx).father
    if (grand) {
      keys.push([lineageKey(`${withFather} ${firstName(grand.name)}`), `${p.name} ${by} ${firstName(father.name)} بن ${firstName(grand.name)}`])
    }
    for (const [key, text] of keys) {
      if (!byLineage.has(key)) byLineage.set(key, [])
      byLineage.get(key)!.push({ person: p, text })
    }
  }
  for (const inLaw of people) {
    if (idx.parentsOf(inLaw.id).length > 0 || idx.partnersOf(inLaw.id).length === 0) continue
    for (const { person, text } of byLineage.get(lineageKey(inLaw.name)) ?? []) {
      add(person, inLaw, 'lineage', `الاسم مع اسم الأب: «${inLaw.name}» = ${text}`, true)
    }
  }

  // b, c. The same name.
  const byName = new Map<string, PersonRow[]>()
  for (const p of people) {
    const k = compactName(p.name)
    if (!k) continue
    if (!byName.has(k)) byName.set(k, [])
    byName.get(k)!.push(p)
  }
  const ids = (list: PersonRow[]) => new Set(list.map(p => p.id))
  const shared = (a: PersonRow[], b: PersonRow[]) => { const s = ids(b); return a.find(p => s.has(p.id)) }
  const sameNamePairs: [PersonRow, PersonRow][] = []
  for (const group of byName.values()) {
    if (group.length < 2 || group.length > 30) continue // a very common name: too many to be useful
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) sameNamePairs.push([group[i], group[j]])
  }
  for (const [a, b] of sameNamePairs) {
    const partner = shared(idx.partnersOf(a.id), idx.partnersOf(b.id))
    if (partner) { add(a, b, 'sharedLink', `الاسم نفسه، والزوج/الزوجة نفسه: ${partner.name}`); continue }
    const parent = shared(idx.parentsOf(a.id), idx.parentsOf(b.id))
    if (parent) { add(a, b, 'sharedLink', `الاسم نفسه، والوالد نفسه: ${parent.name}`); continue }
    const child = shared(idx.childrenOf(a.id), idx.childrenOf(b.id))
    if (child) add(a, b, 'sharedLink', `الاسم نفسه، والابن نفسه: ${child.name}`)
  }
  for (const [a, b] of sameNamePairs) {
    const bSpouses = idx.partnersOf(b.id)
    const pair = idx.partnersOf(a.id).map(sa => [sa, bSpouses.find(sb => sb.id !== sa.id && compactName(sb.name) === compactName(sa.name))] as const)
      .find(([, sb]) => sb)
    if (pair) add(a, b, 'sameSpouseName', `الاسم نفسه، ولكلٍّ منهما زوج/زوجة باسم «${pair[0].name}»`)
  }

  const rank: Record<DuplicateRule, number> = { lineage: 0, sharedLink: 1, sameSpouseName: 2 }
  return out.sort((x, y) => rank[x.rule] - rank[y.rule]).slice(0, MAX_SUGGESTIONS)
}
