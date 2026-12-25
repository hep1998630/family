// lib/merge/cascade.ts — merging one person can make others duplicates too.
//
// The usual case: محمد had two wives «نوال» (blood) and «نوال عبدالرحيم» (an
// in-law entry of the same woman), each with her own copy of the same
// children. Merging the two «نوال» alone would leave every child twice
// under the kept one. So a merge cascades (see MERGE.md):
//
// • each child of D with the same name (spaces ignored, compatible gender)
//   as a child of K is merged into K's child too — and so on downwards;
// • each spouse of D with the same name as a spouse of K is merged into K's
//   spouse (their children then cascade the same way).
//
// Everything here is pure. simulateMerge() mirrors merge_people() (010) so
// each sub-pair is checked with planMerge() against the tree as it will be
// after the merges before it; merge_people_many() (011) then does the same
// list in one transaction, re-checking every pair.

import { indexTree } from '@/lib/import/match'
import { compactName } from '@/lib/import/names'
import type { PersonRow } from '@/lib/supabase/types'
import { FILL_FIELDS, planMerge, type MergeTree } from './plan'
import { pairKey } from './review'

export type CascadeKind = 'root' | 'child' | 'spouse'
/**
 * merge      — will be merged (ticked);
 * unticked   — the owner unticked it;
 * conflict   — can't be merged (its reason in `conflicts`), shown unticked and disabled;
 * parentOff  — the pair it comes from isn't merged, so neither is this one.
 */
export type CascadeStatus = 'merge' | 'unticked' | 'conflict' | 'parentOff'

export interface CascadeItem {
  keepId: string
  dropId: string
  kind: CascadeKind
  /** Index of the pair this one comes from (null for the pair the owner chose). */
  parent: number | null
  depth: number
  status: CascadeStatus
  conflicts: string[]
}

export interface Cascade {
  items: CascadeItem[]
  /** The pairs to send to merge_people_many(), in order (the chosen pair first). */
  pairs: { keep: string; drop: string }[]
  /** The tree after all of them. */
  after: MergeTree
}

const isFilled = (v: unknown) => v !== null && v !== undefined && v !== ''

/** The tree after merge_people(keep, drop) — the same moves as migration 010. */
export function simulateMerge(t: MergeTree, keepId: string, dropId: string): MergeTree {
  const K = t.people.find(p => p.id === keepId), D = t.people.find(p => p.id === dropId)
  if (!K || !D) return t
  const swap = (id: string) => (id === dropId ? keepId : id)

  const kParentOf = new Set(t.parentChild.filter(r => r.parent_id === keepId).map(r => r.child_id))
  const kChildOf = new Set(t.parentChild.filter(r => r.child_id === keepId).map(r => r.parent_id))
  const parentChild = t.parentChild
    .filter(r => !((r.parent_id === dropId && kParentOf.has(r.child_id)) || (r.child_id === dropId && kChildOf.has(r.parent_id))))
    .map(r => (r.parent_id === dropId || r.child_id === dropId ? { ...r, parent_id: swap(r.parent_id), child_id: swap(r.child_id) } : r))

  const otherOf = (r: { person_a_id: string; person_b_id: string }, id: string) =>
    r.person_a_id === id ? r.person_b_id : r.person_b_id === id ? r.person_a_id : null
  const kPartners = new Set(t.partnerships.map(r => otherOf(r, keepId)).filter(Boolean))
  const seenOther = new Set<string>()
  const partnerships = t.partnerships.filter(r => {
    const other = otherOf(r, dropId)
    if (!other) return true
    if (kPartners.has(other) || seenOther.has(other)) return false
    seenOther.add(other)
    return true
  }).map(r => (otherOf(r, dropId) ? { ...r, person_a_id: swap(r.person_a_id), person_b_id: swap(r.person_b_id) } : r))

  const people = t.people.filter(p => p.id !== dropId).map(p => {
    let q = p
    if (p.mother_id === dropId && p.id !== keepId) q = { ...q, mother_id: keepId }
    if (p.original_person_id === dropId) q = { ...q, original_person_id: keepId }
    if (p.id === keepId) {
      q = { ...q }
      for (const f of FILL_FIELDS) if (!isFilled(q[f]) && isFilled(D[f])) (q as Record<string, unknown>)[f] = D[f]
      if (!q.mother_id && D.mother_id && D.mother_id !== keepId) q.mother_id = D.mother_id
    }
    return q
  })
  const savedViews = t.savedViews?.map(v => (v.top_person_id === dropId || v.partner_id === dropId
    ? { ...v, top_person_id: swap(v.top_person_id), partner_id: v.partner_id && swap(v.partner_id) }
    : v))
  return { people, parentChild, partnerships, savedViews }
}

const compatible = (a: PersonRow, b: PersonRow) => !(a.gender && b.gender && a.gender !== b.gender)

/** Same-named people of D's matched to K's (each used once), in D's order. */
function matchByName(ofK: PersonRow[], ofD: PersonRow[], used: Set<string>): [PersonRow, PersonRow][] {
  const out: [PersonRow, PersonRow][] = []
  const taken = new Set<string>()
  for (const d of ofD) {
    if (used.has(d.id) || ofK.some(k => k.id === d.id)) continue
    const k = ofK.find(x => !taken.has(x.id) && !used.has(x.id) && x.id !== d.id && compactName(x.name) === compactName(d.name) && compatible(x, d))
    if (!k) continue
    taken.add(k.id)
    out.push([k, d])
  }
  return out
}

/**
 * The chosen pair and every pair it cascades into. `unticked` holds the
 * pairKey()s the owner unticked; those (and everything below them) are not
 * merged, and the pairs after them are checked without them.
 */
export function computeCascade(tree: MergeTree, keepId: string, dropId: string, unticked: Set<string> = new Set()): Cascade {
  const items: CascadeItem[] = []
  const used = new Set<string>([keepId, dropId])
  let sim = tree
  const queue: Omit<CascadeItem, 'status' | 'conflicts'>[] = [{ keepId, dropId, kind: 'root', parent: null, depth: 0 }]

  while (queue.length) {
    const it = queue.shift()!
    const index = items.length
    const parentItem = it.parent === null ? null : items[it.parent]
    let status: CascadeStatus = 'merge'
    let conflicts: string[] = []
    if (parentItem && parentItem.status !== 'merge') status = 'parentOff'
    else {
      const plan = planMerge(sim, it.keepId, it.dropId)
      conflicts = plan?.conflicts ?? ['أحد الشخصين لم يعد موجوداً.']
      if (conflicts.length) status = 'conflict'
      else if (it.kind !== 'root' && unticked.has(pairKey(it.keepId, it.dropId))) status = 'unticked'
    }

    // What this pair would cascade into, found before it is applied.
    const idx = indexTree(sim)
    const spousePairs = matchByName(
      idx.partnersOf(it.keepId).filter(p => p.id !== it.dropId),
      idx.partnersOf(it.dropId).filter(p => p.id !== it.keepId), used)
    for (const [k, d] of spousePairs) { used.add(k.id); used.add(d.id) }
    const childPairs = matchByName(idx.childrenOf(it.keepId), idx.childrenOf(it.dropId), used)
    for (const [k, d] of childPairs) { used.add(k.id); used.add(d.id) }

    items.push({ ...it, status, conflicts })
    if (status === 'merge') sim = simulateMerge(sim, it.keepId, it.dropId)

    // Spouses first: their children's mothers become one before the children are compared.
    for (const [k, d] of spousePairs) queue.push({ keepId: k.id, dropId: d.id, kind: 'spouse', parent: index, depth: it.depth + 1 })
    for (const [k, d] of childPairs) queue.push({ keepId: k.id, dropId: d.id, kind: 'child', parent: index, depth: it.depth + 1 })
  }

  return {
    items,
    pairs: items.filter(i => i.status === 'merge').map(i => ({ keep: i.keepId, drop: i.dropId })),
    after: sim,
  }
}
