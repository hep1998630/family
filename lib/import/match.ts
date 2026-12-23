// lib/import/match.ts — which people in an import file are already in the
// tree (see IMPORT.md, "How people are matched"). Pure: no database, no React.
//
// People are looked for only where they can be: a child among the existing
// children of their (already matched) parent, a spouse among the existing
// partners of their (already matched) partner. So the whole file can be
// re-imported and nothing new is found.

import { firstName, firstNameKey, sameName } from './names'
import type { ParentChildRow, PartnershipRow, PersonRow } from '@/lib/supabase/types'
import type { ImportFile, ImportPerson } from './parseImport'

/** What the owner chose for one person in the file. */
export type Decision = { kind: 'link'; personId: string } | { kind: 'new' } | { kind: 'skip' }

/**
 * existing — موجود: linked to someone already in the tree;
 * probable — ربما موجود: probably someone in the tree (pre-selected), needs a yes;
 * pick     — the owner must choose who it is (several candidates, or none);
 * new      — جديد: will be added;
 * skipped  — not imported (chosen, or a parent / every partner skipped).
 */
export type MatchStatus = 'existing' | 'probable' | 'pick' | 'new' | 'skipped'

export interface Resolution {
  key: string
  status: MatchStatus
  /** The existing person this file person is (to be) linked to. */
  existingId: string | null
  /** The owner decided this one (rather than the automatic match). */
  decided: boolean
  /** Who it could be, when the owner must choose. */
  candidates: string[]
  skippedBecause?: 'self' | 'parent' | 'partner'
}

export interface ExistingTree {
  people: PersonRow[]
  parentChild: ParentChildRow[]
  partnerships: PartnershipRow[]
}

export interface MatchResult {
  /** Parents before children, spouses after their partner. */
  order: string[]
  byKey: Map<string, Resolution>
  counts: { existing: number; new: number; needsDecision: number; skipped: number }
}

/** The first name for the «ربما موجود» rule: compounds whole, spaces ignored («عبد الله» ≡ «عبدالله»). */
export const firstWord = firstNameKey

/** Lookups over the existing tree; shortcut rows stand for their original person. */
export function indexTree(tree: ExistingTree) {
  const byId = new Map(tree.people.map(p => [p.id, p]))
  const real = (id: string) => {
    const p = byId.get(id)
    return p?.is_shortcut && p.original_person_id ? byId.get(p.original_person_id) : p
  }
  const realPeople = tree.people.filter(p => !p.is_shortcut)
  const selvesOf = new Map<string, string[]>() // a person and their shortcut rows
  for (const p of tree.people) {
    const r = real(p.id)
    if (r) selvesOf.set(r.id, [...(selvesOf.get(r.id) ?? []), p.id])
  }
  const parentsOf = new Map<string, Set<string>>()
  const childrenOf = new Map<string, Set<string>>()
  const link = (parentId: string, childId: string) => {
    const parent = real(parentId), child = real(childId)
    if (!parent || !child || parent.id === child.id) return
    if (!parentsOf.has(child.id)) parentsOf.set(child.id, new Set())
    parentsOf.get(child.id)!.add(parent.id)
    if (!childrenOf.has(parent.id)) childrenOf.set(parent.id, new Set())
    childrenOf.get(parent.id)!.add(child.id)
  }
  for (const r of tree.parentChild) link(r.parent_id, r.child_id)
  for (const p of tree.people) if (p.mother_id) link(p.mother_id, p.id)
  const partnersOf = new Map<string, Set<string>>()
  for (const r of tree.partnerships) {
    const a = real(r.person_a_id), b = real(r.person_b_id)
    if (!a || !b || a.id === b.id) continue
    if (!partnersOf.has(a.id)) partnersOf.set(a.id, new Set())
    if (!partnersOf.has(b.id)) partnersOf.set(b.id, new Set())
    partnersOf.get(a.id)!.add(b.id)
    partnersOf.get(b.id)!.add(a.id)
  }
  const get = (m: Map<string, Set<string>>, id: string) => [...(m.get(id) ?? [])].map(x => byId.get(x)!).filter(Boolean)
  return {
    byId,
    real,
    realPeople,
    selvesOf: (id: string) => selvesOf.get(id) ?? [id],
    parentsOf: (id: string) => get(parentsOf, id),
    childrenOf: (id: string) => get(childrenOf, id),
    partnersOf: (id: string) => get(partnersOf, id),
  }
}
export type TreeIndex = ReturnType<typeof indexTree>

/**
 * «حسن بن محمد بن مصطفى»: the person's full name, then the first names of
 * their father and grandfather (compounds whole: «مجد الدين بن عبدالله»);
 * «بنت» for a woman.
 */
export function lineageName(id: string, idx: TreeIndex): string {
  const self = idx.byId.get(id)
  if (!self) return ''
  const parts = [self.name]
  let cur = self
  for (let i = 0; i < 2; i++) {
    const child = cur
    const father = idx.parentsOf(child.id).find(p => p.gender === 'male' || (p.gender !== 'female' && p.id !== child.mother_id))
    if (!father) break
    parts.push(`${i === 0 && self.gender === 'female' ? 'بنت' : 'بن'} ${firstName(father.name)}`)
    cur = father
  }
  return parts.join(' ')
}

/** People in the file with no parents in it who are someone's spouse there (in-laws). */
export function spouseOnlyKeys(file: ImportFile): Set<string> {
  const married = new Set(file.marriages.flat())
  return new Set(file.people.filter(p => !p.father && !p.mother && !p.matchOnly && married.has(p.key)).map(p => p.key))
}

/** Each person's marriage partners in the file. */
export function partnersInFile(file: ImportFile): Map<string, string[]> {
  const m = new Map<string, string[]>()
  for (const [a, b] of file.marriages) {
    m.set(a, [...(m.get(a) ?? []), b])
    m.set(b, [...(m.get(b) ?? []), a])
  }
  return m
}

/** Parents before children; a spouse-only person right after their (non-spouse-only) partners. */
export function processingOrder(file: ImportFile): string[] {
  const spouseOnly = spouseOnlyKeys(file)
  const partners = partnersInFile(file)
  const deps = new Map<string, string[]>()
  for (const p of file.people) {
    const d = [p.father, p.mother].filter((k): k is string => !!k)
    if (spouseOnly.has(p.key)) d.push(...(partners.get(p.key) ?? []).filter(k => !spouseOnly.has(k)))
    deps.set(p.key, d)
  }
  const order: string[] = []
  const done = new Set<string>()
  const visit = (key: string, path: Set<string>) => {
    if (done.has(key) || path.has(key)) return
    path.add(key)
    for (const d of deps.get(key) ?? []) visit(d, path)
    path.delete(key)
    done.add(key)
    order.push(key)
  }
  for (const p of file.people) visit(p.key, new Set())
  return order
}

/** Among `pool`: one exact name → that person; else one with the same first word → probably them. */
function lookAmong(name: string, pool: PersonRow[]): Pick<Resolution, 'status' | 'existingId' | 'candidates'> {
  const exact = pool.filter(p => sameName(p.name, name))
  if (exact.length === 1) return { status: 'existing', existingId: exact[0].id, candidates: [] }
  if (exact.length > 1) return { status: 'pick', existingId: null, candidates: exact.map(p => p.id) }
  const fw = firstWord(name)
  const similar = pool.filter(p => firstWord(p.name) === fw)
  if (similar.length === 1) return { status: 'probable', existingId: similar[0].id, candidates: [] }
  return { status: 'new', existingId: null, candidates: [] }
}

/** Who a match_only person is: an exact name, else the one parentless person whose name starts the same. */
function matchAnchor(person: ImportPerson, idx: TreeIndex): Pick<Resolution, 'status' | 'existingId' | 'candidates'> {
  const exact = idx.realPeople.filter(p => sameName(p.name, person.name))
  if (exact.length === 1) return { status: 'existing', existingId: exact[0].id, candidates: [] }
  if (exact.length > 1) return { status: 'pick', existingId: null, candidates: exact.map(p => p.id) }
  const fw = firstWord(person.name)
  const roots = idx.realPeople.filter(p => idx.parentsOf(p.id).length === 0 && firstWord(p.name) === fw)
  if (roots.length === 1) return { status: 'existing', existingId: roots[0].id, candidates: [] }
  return { status: 'pick', existingId: null, candidates: roots.map(p => p.id) }
}

export function matchImport(file: ImportFile, tree: ExistingTree | TreeIndex, decisions: Map<string, Decision> = new Map()): MatchResult {
  const idx = 'realPeople' in tree ? tree : indexTree(tree)
  const byKey = new Map<string, Resolution>()
  const people = new Map(file.people.map(p => [p.key, p]))
  const spouseOnly = spouseOnlyKeys(file)
  const partners = partnersInFile(file)
  const order = processingOrder(file)
  /** The existing person a resolved file person stands for (decided, matched or pre-selected). */
  const linkedTo = (key: string | null) => {
    const r = key ? byKey.get(key) : undefined
    return r && (r.status === 'existing' || r.status === 'probable') ? r.existingId : null
  }

  for (const key of order) {
    const p = people.get(key)!
    const decision = decisions.get(key)
    const base = { key, decided: false, candidates: [] as string[], existingId: null as string | null }
    const set = (r: Partial<Resolution> & Pick<Resolution, 'status'>) => byKey.set(key, { ...base, ...r })

    // Skips cascade: chosen, a parent skipped, or every partner of an in-law skipped.
    if (decision?.kind === 'skip') { set({ status: 'skipped', decided: true, skippedBecause: 'self' }); continue }
    if ([p.father, p.mother].some(k => k && byKey.get(k)?.status === 'skipped')) {
      set({ status: 'skipped', skippedBecause: 'parent' }); continue
    }
    const myPartners = partners.get(key) ?? []
    if (spouseOnly.has(key) && myPartners.length > 0 && myPartners.every(k => byKey.get(k)?.status === 'skipped')) {
      set({ status: 'skipped', skippedBecause: 'partner' }); continue
    }

    if (decision?.kind === 'link' && idx.byId.has(decision.personId)) {
      set({ status: 'existing', existingId: decision.personId, decided: true }); continue
    }
    if (decision?.kind === 'new' && !p.matchOnly) { set({ status: 'new', decided: true }); continue }

    if (p.matchOnly) { set(matchAnchor(p, idx)); continue }

    const parentIds = [p.father, p.mother].map(linkedTo).filter((id): id is string => !!id)
    if (p.father || p.mother) {
      // Look among the existing children of whichever parent is already in the tree.
      if (parentIds.length === 0) { set({ status: 'new' }); continue }
      const pool = [...new Map(parentIds.flatMap(id => idx.childrenOf(id)).map(c => [c.id, c])).values()]
      set(lookAmong(p.name, pool)); continue
    }
    if (spouseOnly.has(key)) {
      // An in-law: look among the existing spouses of their (matched) partner.
      const partnerIds = myPartners.map(linkedTo).filter((id): id is string => !!id)
      if (partnerIds.length === 0) { set({ status: 'new' }); continue }
      const pool = [...new Map(partnerIds.flatMap(id => idx.partnersOf(id)).map(s => [s.id, s])).values()]
      set(lookAmong(p.name, pool)); continue
    }
    set({ status: 'new' })
  }

  const counts = { existing: 0, new: 0, needsDecision: 0, skipped: 0 }
  for (const r of byKey.values()) {
    if (r.status === 'skipped') counts.skipped++
    else if (r.status === 'new') counts.new++
    else if (r.status === 'existing') counts.existing++
    if (r.status === 'pick' || (r.status === 'probable' && !r.decided)) counts.needsDecision++
  }
  return { order, byKey, counts }
}

/** How many more people a skip of `key` would leave out (them, their descendants, in-laws left alone). */
export function skipImpact(file: ImportFile, tree: ExistingTree | TreeIndex, decisions: Map<string, Decision>, key: string): number {
  const before = matchImport(file, tree, decisions).counts.skipped
  const after = matchImport(file, tree, new Map(decisions).set(key, { kind: 'skip' })).counts.skipped
  return after - before
}

/**
 * The file as an indented tree for the preview: each person under their
 * father (else mother); in-laws shown beside their partner, not as rows.
 */
export function displayTree(file: ImportFile): { roots: string[]; childrenOf: Map<string, string[]>; spousesOf: Map<string, string[]> } {
  const spouseOnly = spouseOnlyKeys(file)
  const partners = partnersInFile(file)
  const childrenOf = new Map<string, string[]>()
  const spousesOf = new Map<string, string[]>()
  const roots: string[] = []
  const shown = new Set<string>()
  for (const p of file.people) {
    if (spouseOnly.has(p.key)) {
      const host = (partners.get(p.key) ?? []).find(k => !spouseOnly.has(k))
      if (host) { spousesOf.set(host, [...(spousesOf.get(host) ?? []), p.key]); continue }
      // Both partners are in-laws: show the first as a row, the other beside them.
      const other = (partners.get(p.key) ?? []).find(k => shown.has(k))
      if (other) { spousesOf.set(other, [...(spousesOf.get(other) ?? []), p.key]); continue }
    }
    shown.add(p.key)
    // Under a parent who has a row (an in-law father is shown beside the mother).
    const parent = [p.father, p.mother].find(k => k && !spouseOnly.has(k)) ?? p.father ?? p.mother
    if (parent) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), p.key])
    else roots.push(p.key)
  }
  return { roots, childrenOf, spousesOf }
}
