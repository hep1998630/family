// lib/merge/plan.ts — what merging two entries of the same real person does
// (see MERGE.md). Pure: no database, no React. The database function
// merge_people() (migration 010) does the same moves and re-checks the
// same conflicts; this is what the preview shows before it runs.
//
// K (keep) stays; D (drop) is deleted after everything pointing at D is
// pointed at K instead.

import { indexTree, type ExistingTree, type TreeIndex } from '@/lib/import/match'
import type { PersonRow, SavedViewRow } from '@/lib/supabase/types'

export interface MergeTree extends ExistingTree {
  savedViews?: Pick<SavedViewRow, 'id' | 'top_person_id' | 'partner_id'>[]
}

/** The fields of K that are filled from D when K's are empty. */
export const FILL_FIELDS = ['nickname', 'birth_date', 'bio', 'photo_url', 'gender'] as const
export type FillField = (typeof FILL_FIELDS)[number]

export interface MergePlan {
  keep: PersonRow
  drop: PersonRow
  /** Red, blocking: the merge is not allowed while any is here. */
  conflicts: string[]
  /** Rows that move from D to K. */
  moves: {
    children: number   // D's children (parent links and mother_id) that become K's
    parents: number    // D's parent links that become K's
    partners: number   // D's marriages that become K's
    shortcuts: number  // shortcut cards of D that now stand for K
    savedViews: number
  }
  /** Links of D that K already has: removed instead of moved. */
  duplicates: number
  /** K's empty fields that take D's value. */
  fills: FillField[]
  /** K's empty mother takes D's. */
  fillsMother: boolean
}

const isFilled = (v: unknown) => v !== null && v !== undefined && v !== ''

/** The person's mother and father in the tree (real people, shortcuts resolved). */
export function parentsByRole(id: string, idx: TreeIndex): { father: PersonRow | null; mother: PersonRow | null } {
  const self = idx.real(id)
  if (!self) return { father: null, mother: null }
  const parents = idx.parentsOf(self.id)
  const mother = (self.mother_id && idx.real(self.mother_id)) || parents.find(p => p.gender === 'female') || null
  const father = parents.find(p => p.id !== mother?.id && p.gender !== 'female') ?? null
  return { father, mother }
}

/** Whether `a` is an ancestor of `b` (through parent links or mothers). */
export function isAncestor(a: string, b: string, idx: TreeIndex): boolean {
  const target = idx.real(a)?.id
  const start = idx.real(b)?.id
  if (!target || !start) return false
  const seen = new Set<string>()
  const stack = [start]
  while (stack.length) {
    const cur = stack.pop()!
    for (const p of idx.parentsOf(cur)) {
      if (p.id === target) return true
      if (!seen.has(p.id)) { seen.add(p.id); stack.push(p.id) }
    }
  }
  return false
}

const ar = (n: number) => n.toLocaleString('ar-EG')

/** The default «keep»: the one with parents (the blood family member, in their own branch). */
export function defaultKeep(a: PersonRow, b: PersonRow, idx: TreeIndex): [keep: PersonRow, drop: PersonRow] {
  const score = (p: PersonRow) => idx.parentsOf(p.id).length * 1000
    + idx.childrenOf(p.id).length + idx.partnersOf(p.id).length
  const sa = score(a), sb = score(b)
  if (sa !== sb) return sa > sb ? [a, b] : [b, a]
  return a.created_at <= b.created_at ? [a, b] : [b, a]
}

export function planMerge(raw: MergeTree, keepId: string, dropId: string, idx: TreeIndex = indexTree(raw)): MergePlan | null {
  const K = idx.byId.get(keepId), D = idx.byId.get(dropId)
  if (!K || !D) return null
  const conflicts: string[] = []

  if (K.id === D.id) conflicts.push('اختر شخصين مختلفين.')
  if (K.is_shortcut || D.is_shortcut) conflicts.push('لا يمكن دمج بطاقة اختصار — اختر الشخص الأصلي.')
  if (K.gender && D.gender && K.gender !== D.gender) conflicts.push('الجنس مختلف: أحدهما ذكر والآخر أنثى.')
  if (raw.partnerships.some(r => (r.person_a_id === K.id && r.person_b_id === D.id) || (r.person_a_id === D.id && r.person_b_id === K.id))) {
    conflicts.push('هما زوجان — لا يمكن دمج زوجين.')
  }
  if (isAncestor(K.id, D.id, idx) || isAncestor(D.id, K.id, idx)) conflicts.push('أحدهما من أصول الآخر (أب أو جد…).')

  const pk = parentsByRole(K.id, idx), pd = parentsByRole(D.id, idx)
  if (pk.father && pd.father && pk.father.id !== pd.father.id) {
    conflicts.push(`الأب مختلف: ${pk.father.name} / ${pd.father.name}`)
  }
  if (pk.mother && pd.mother && pk.mother.id !== pd.mother.id) {
    conflicts.push(`الأم مختلفة: ${pk.mother.name} / ${pd.mother.name}`)
  }

  // The merged person's gender, and whether any child would get two fathers / mothers.
  // (Skipped when the genders already differ: that conflict says it all.)
  const gender = K.gender && D.gender && K.gender !== D.gender ? null : K.gender ?? D.gender
  const childIds = new Set<string>()
  for (const r of raw.parentChild) if (r.parent_id === D.id) childIds.add(r.child_id)
  for (const p of raw.people) if (p.mother_id === D.id) childIds.add(p.id)
  if (gender) {
    for (const cid of childIds) {
      const child = idx.byId.get(cid)
      if (!child) continue
      const others = idx.parentsOf(cid).filter(p => p.id !== D.id && p.id !== K.id)
      if (gender === 'male') {
        const father = others.find(p => p.gender === 'male')
        if (father) conflicts.push(`«${child.name}» سيصبح له أبوان: ${father.name} و${K.name}.`)
        if (child.mother_id === D.id) conflicts.push(`«${D.name}» مسجّل أمّاً لـ«${child.name}»، والشخص الباقي ذكر.`)
      } else {
        const mother = (child.mother_id && child.mother_id !== D.id && child.mother_id !== K.id && idx.byId.get(child.mother_id))
          || others.find(p => p.gender === 'female')
        if (mother) conflicts.push(`«${child.name}» ستصبح له أمّان: ${mother.name} و${K.name}.`)
      }
    }
  }

  // Moves, like merge_people(): a link of D that K already has is removed, not moved.
  let duplicates = 0
  const kParentOf = new Set(raw.parentChild.filter(r => r.parent_id === K.id).map(r => r.child_id))
  const kChildOf = new Set(raw.parentChild.filter(r => r.child_id === K.id).map(r => r.parent_id))
  let parents = 0
  for (const r of raw.parentChild) {
    if (r.parent_id === D.id && r.child_id !== K.id) { if (kParentOf.has(r.child_id)) duplicates++ }
    else if (r.child_id === D.id && r.parent_id !== K.id) { if (kChildOf.has(r.parent_id)) duplicates++; else parents++ }
  }
  const kPartners = new Set(raw.partnerships.flatMap(r => (r.person_a_id === K.id ? [r.person_b_id] : r.person_b_id === K.id ? [r.person_a_id] : [])))
  let partners = 0
  for (const r of raw.partnerships) {
    const other = r.person_a_id === D.id ? r.person_b_id : r.person_b_id === D.id ? r.person_a_id : null
    if (!other || other === K.id) continue
    if (kPartners.has(other)) duplicates++; else partners++
  }
  const shortcuts = raw.people.filter(p => p.original_person_id === D.id).length
  const savedViews = (raw.savedViews ?? []).filter(v => v.top_person_id === D.id || v.partner_id === D.id).length
  const fills = FILL_FIELDS.filter(f => !isFilled(K[f]) && isFilled(D[f]))

  return {
    keep: K, drop: D, conflicts,
    moves: { children: childIds.size, parents, partners, shortcuts, savedViews },
    duplicates, fills,
    fillsMother: !K.mother_id && !!D.mother_id && D.mother_id !== K.id,
  }
}

const FIELD_NAMES: Record<FillField, string> = {
  nickname: 'اللقب', birth_date: 'تاريخ الميلاد', bio: 'النبذة', photo_url: 'الصورة', gender: 'الجنس',
}

/**
 * What the merge does, in plain Arabic, for the preview. With `cascade`
 * (lib/merge/cascade.ts), children and spouses merged with K's own are said
 * as merged, not as moving: «سيُدمج ٤ أبناء متطابقين، وينتقل ابنان إلى نوال.»
 */
export function describeMerge(
  plan: MergePlan, keepName: string,
  cascade?: { items: { kind: string; parent: number | null; status: string }[] },
): string[] {
  const m = plan.moves
  const lines: string[] = []
  const count = (n: number, one: string, two: string, many: string) =>
    n === 1 ? one : n === 2 ? two : `${ar(n)} ${many}`
  const merged = (kind: string) => cascade?.items.filter(i => i.parent === 0 && i.kind === kind && i.status === 'merge').length ?? 0
  const mergedChildren = merged('child'), mergedSpouses = merged('spouse')
  const deeper = (cascade?.items.filter(i => i.parent !== null && i.parent !== 0 && i.status === 'merge').length) ?? 0
  const spouse = (plan.keep.gender ?? plan.drop.gender) === 'female' ? ['زوج واحد متطابق', 'زوجان متطابقان', 'أزواج متطابقين'] as const
    : ['زوجة واحدة متطابقة', 'زوجتان متطابقتان', 'زوجات متطابقات'] as const
  const merging: string[] = []
  if (mergedChildren) merging.push(count(mergedChildren, 'ابن واحد متطابق', 'ابنان متطابقان', 'أبناء متطابقين'))
  if (mergedSpouses) merging.push(count(mergedSpouses, spouse[0], spouse[1], spouse[2]))
  const moving: string[] = []
  const children = m.children - mergedChildren, partners = m.partners - mergedSpouses
  if (children > 0) moving.push(count(children, 'ابن واحد', 'ابنان', 'أبناء'))
  if (m.parents) moving.push(count(m.parents, 'رابط بأحد الوالدين', 'رابطان بالوالدين', 'روابط بالوالدين'))
  if (partners > 0) moving.push(count(partners, 'زواج واحد', 'زواجان', 'زيجات'))
  if (merging.length && moving.length) lines.push(`سيُدمج ${merging.join(' و')}، وينتقل ${moving.join(' و')} إلى ${keepName}.`)
  else if (merging.length) lines.push(`سيُدمج ${merging.join(' و')} مع ${keepName}.`)
  else if (moving.length) lines.push(`سينتقل ${moving.join(' و')} إلى ${keepName}.`)
  if (deeper) lines.push(`وسيُدمج كذلك ${count(deeper, 'شخص آخر متطابق', 'شخصان آخران متطابقان', 'أشخاص آخرون متطابقون')} من الأحفاد وأزواجهم (انظر القائمة).`)
  if (plan.fillsMother) lines.push(`ستُسجَّل الأم من البطاقة المحذوفة.`)
  if (plan.fills.length) lines.push(`ستُكمَل الخانات الفارغة: ${plan.fills.map(f => FIELD_NAMES[f]).join('، ')}.`)
  if (m.shortcuts) lines.push(`${count(m.shortcuts, 'بطاقة اختصار واحدة ستشير', 'بطاقتا اختصار ستشيران', 'بطاقات اختصار ستشير')} إلى ${keepName}.`)
  if (m.savedViews) lines.push(`${count(m.savedViews, 'عرض مختار واحد سيشير', 'عرضان مختاران سيشيران', 'عروض مختارة ستشير')} إلى ${keepName}.`)
  if (plan.duplicates) lines.push(`${count(plan.duplicates, 'رابط مكرر سيُحذف', 'رابطان مكرران سيُحذفان', 'روابط مكررة ستُحذف')} (موجود أصلاً عند ${keepName}).`)
  if (!lines.length) lines.push('لا روابط لتنتقل — ستُحذف البطاقة المكررة فقط.')
  lines.push('لا تُحذف أي صورة، ولا تتغير بيانات الشخص الباقي إلا الخانات الفارغة.')
  return lines
}
