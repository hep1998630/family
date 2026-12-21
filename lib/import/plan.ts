// lib/import/plan.ts — what an import will write, given the matches the
// owner accepted (see IMPORT.md, "What gets written"). Pure.
//
// New people are added in full. People already in the tree are never
// changed — only what's missing is added: a parent link, their mother_id or
// gender when empty, a marriage. So importing the same file again plans
// nothing at all.

import type { ImportFile } from './parseImport'
import { partnersInFile, type MatchResult, type TreeIndex } from './match'

export interface ImportPayload {
  people: { id: string; name: string; gender: 'male' | 'female' | null; root_id: string; mother_id: string | null }[]
  parent_child: { id: string; parent_id: string; child_id: string }[]
  partnerships: { id: string; person_a_id: string; person_b_id: string }[]
  /** Only fills empty fields of people already in the tree. */
  updates: { id: string; mother_id?: string; gender?: 'male' | 'female' }[]
}

export interface ImportPlan {
  payload: ImportPayload
  /** Links left out because they'd contradict the tree (e.g. a second father). */
  warnings: string[]
  /** Problems that stop the import (e.g. no branch to put someone in). */
  problems: string[]
  /** Nothing to write: everything is already in the tree. */
  empty: boolean
}

/**
 * `newId(tag)` must give the same id for the same tag every time for this
 * file (e.g. remembered per key), so a retried import writes the same rows.
 */
export function buildImportPlan(
  file: ImportFile,
  match: MatchResult,
  idx: TreeIndex,
  newId: (tag: string) => string,
): ImportPlan {
  const people = new Map(file.people.map(p => [p.key, p]))
  const res = (key: string) => match.byKey.get(key)!
  const live = (key: string | null): key is string => !!key && res(key).status !== 'skipped'
  const isExisting = (key: string) => res(key).status === 'existing' || res(key).status === 'probable'
  const idOf = (key: string) => (isExisting(key) ? res(key).existingId! : newId(`person:${key}`))
  const partners = partnersInFile(file)
  const warnings: string[] = []
  const problems: string[] = []

  // The anchor's branch: the last resort for where a new person goes.
  const anchorRoot = file.people
    .filter(p => p.matchOnly && isExisting(p.key))
    .map(p => idx.byId.get(res(p.key).existingId!)?.root_id)
    .find(Boolean) ?? null

  // A new person joins their father's branch, else their mother's, else
  // their spouse's, else the anchor's (like childRootId).
  const rootMemo = new Map<string, string | null>()
  const rootOf = (key: string, visiting = new Set<string>()): string | null => {
    if (rootMemo.has(key)) return rootMemo.get(key)!
    if (isExisting(key)) return idx.byId.get(res(key).existingId!)?.root_id ?? null
    if (visiting.has(key)) return null
    visiting.add(key)
    const p = people.get(key)!
    const root = [p.father, p.mother].filter(live).map(k => rootOf(k, visiting)).find(Boolean)
      ?? (partners.get(key) ?? []).filter(live).map(k => rootOf(k, visiting)).find(Boolean)
      ?? anchorRoot
    visiting.delete(key)
    rootMemo.set(key, root)
    return root
  }

  const payload: ImportPayload = { people: [], parent_child: [], partnerships: [], updates: [] }

  for (const key of match.order) {
    const p = people.get(key)!
    const r = res(key)
    if (r.status === 'skipped') continue
    const id = idOf(key)
    const motherId = live(p.mother) ? idOf(p.mother) : null

    if (!isExisting(key)) {
      const root = rootOf(key)
      if (!root) problems.push(`لا يمكن تحديد الفرع الذي يُضاف إليه «${p.name}».`)
      payload.people.push({ id, name: p.name, gender: p.gender, root_id: root ?? '', mother_id: motherId })
      for (const parentKey of [p.father, p.mother]) {
        if (live(parentKey)) payload.parent_child.push({ id: newId(`link:${parentKey}>${key}`), parent_id: idOf(parentKey), child_id: id })
      }
      continue
    }

    // Already in the tree: add only what's missing, never change anything.
    const row = idx.byId.get(id)!
    const theirParents = idx.parentsOf(id)
    const update: ImportPayload['updates'][number] = { id }
    let motherConflict = false
    for (const [parentKey, role, gender] of [[p.father, 'الأب', 'male'], [p.mother, 'الأم', 'female']] as const) {
      if (!live(parentKey)) continue
      const parentId = idOf(parentKey)
      if (theirParents.some(x => x.id === parentId)) continue
      // A different father (or mother) is already recorded: leave the tree as it is.
      const roleOf = (x: { id: string; gender: string | null }) => x.gender ?? (x.id === row.mother_id ? 'female' : null)
      const other = theirParents.find(x => x.id !== parentId && roleOf(x) === gender)
      if (other) {
        warnings.push(`«${row.name}»: ${role} المسجَّل في الشجرة هو «${other.name}»، فلم يُضَف «${people.get(parentKey)!.name}».`)
        if (gender === 'female') motherConflict = true
        continue
      }
      payload.parent_child.push({ id: newId(`link:${parentKey}>${key}`), parent_id: parentId, child_id: id })
    }
    if (!row.mother_id && motherId && !motherConflict) update.mother_id = motherId
    if (!row.gender && p.gender) update.gender = p.gender
    if (update.mother_id || update.gender) payload.updates.push(update)
  }

  for (const [a, b] of file.marriages) {
    if (!live(a) || !live(b)) continue
    const [ia, ib] = [idOf(a), idOf(b)]
    if (isExisting(a) && isExisting(b) && idx.partnersOf(ia).some(x => x.id === ib)) continue
    const [x, y] = [ia, ib].sort()
    payload.partnerships.push({ id: newId(`marriage:${[a, b].sort().join('|')}`), person_a_id: x, person_b_id: y })
  }

  const empty = !payload.people.length && !payload.parent_child.length && !payload.partnerships.length && !payload.updates.length
  return { payload, warnings, problems, empty }
}
