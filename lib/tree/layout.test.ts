import { describe, expect, it } from 'vitest'
import {
  computeLayout, childrenElsewhereLabel, computeViewLayout, noteSpace,
  CHILDREN_NOTE_GAP, CHILDREN_NOTE_HEIGHT, LEAF_V_GAP, NODE_HEIGHT,
} from './layout'
import { buildLineage, closeFamilyIds } from './lineage'
import type { PersonRow, PartnershipRow, ParentChildRow, RootRow } from '@/lib/supabase/types'

const t = '2026-01-01T00:00:00.000Z'
const root = (id: string): RootRow => ({ id, name: id, canvas_x: 0, canvas_y: 0, created_at: t, updated_at: t })
const person = (id: string, root_id: string, gender: 'male' | 'female' | null, extra: Partial<PersonRow> = {}): PersonRow => ({
  id, name: id, nickname: null, birth_date: null, bio: null, photo_url: null, mother_id: null,
  root_id, gender, is_shortcut: false, original_person_id: null, canvas_x: 0, canvas_y: 0,
  created_at: t, updated_at: t, ...extra,
})
const marry = (a: string, b: string): PartnershipRow => ({ id: `${a}+${b}`, person_a_id: a, person_b_id: b, created_at: t })
const link = (parent: string, child: string): ParentChildRow => ({ id: `${parent}>${child}`, parent_id: parent, child_id: child, created_at: t })

/** Ids of the real (non-reference) nodes in a laid-out branch. */
function realNodeIds(rootId: string, people: PersonRow[], ps: PartnershipRow[], pc: ParentChildRow[], roots = [root(rootId)]) {
  const [lr] = computeLayout(roots.filter(r => r.id === rootId), people, ps, pc)
  return lr.allNodes.filter(n => !n.isReference).map(n => n.person.id)
}
const count = (ids: string[], id: string) => ids.filter(x => x === id).length

describe('computeLayout with children linked to both parents', () => {
  it('places a child of a couple exactly once, under the couple', () => {
    const people = [person('father', 'A', 'male'), person('mother', 'A', 'female'),
      person('kid', 'A', 'male', { mother_id: 'mother' })]
    const ps = [marry('father', 'mother')]
    const pc = [link('father', 'kid'), link('mother', 'kid')]

    const [lr] = computeLayout([root('A')], people, ps, pc)
    const ids = lr.allNodes.filter(n => !n.isReference).map(n => n.person.id)
    expect(count(ids, 'kid')).toBe(1)
    expect(lr.edges).toHaveLength(1)

    const father = lr.allNodes.find(n => n.person.id === 'father')!
    const kid = lr.allNodes.find(n => n.person.id === 'kid')!
    expect(father.children.map(c => c.person.id)).toEqual(['kid'])
    expect(father.partners.map(p => p.person.id)).toEqual(['mother'])
    expect(kid.y).toBeGreaterThan(father.y)
  })

  it('places each child once when a man has two wives', () => {
    const people = [person('f', 'A', 'male'), person('m1', 'A', 'female'), person('m2', 'A', 'female'),
      person('k1', 'A', null, { mother_id: 'm1' }), person('k2', 'A', null, { mother_id: 'm2' })]
    const ps = [marry('f', 'm1'), marry('f', 'm2')]
    const pc = [link('f', 'k1'), link('m1', 'k1'), link('f', 'k2'), link('m2', 'k2')]
    const ids = realNodeIds('A', people, ps, pc)
    expect(count(ids, 'k1')).toBe(1)
    expect(count(ids, 'k2')).toBe(1)
  })

  it('places a child once when both parents are cousins in the same branch', () => {
    // founder → sons s1, s2 → s1's son marries s2's daughter → their child.
    const people = [person('founder', 'A', 'male'), person('s1', 'A', 'male'), person('s2', 'A', 'male'),
      person('cousinM', 'A', 'male'), person('cousinF', 'A', 'female'),
      person('kid', 'A', 'female', { mother_id: 'cousinF' })]
    const ps = [marry('cousinM', 'cousinF')]
    const pc = [link('founder', 's1'), link('founder', 's2'), link('s1', 'cousinM'), link('s2', 'cousinF'),
      link('cousinM', 'kid'), link('cousinF', 'kid')]
    const ids = realNodeIds('A', people, ps, pc)
    for (const id of ['founder', 's1', 's2', 'cousinM', 'cousinF', 'kid']) expect(count(ids, id)).toBe(1)
  })

  it("doesn't draw a married-in mother's children in her birth family's branch", () => {
    // mother belongs to branch B (her parents are there) and married into A.
    const people = [person('bFounder', 'B', 'male'), person('mother', 'B', 'female'),
      person('aFounder', 'A', 'male'), person('kid', 'A', 'male', { mother_id: 'mother' })]
    const ps = [marry('aFounder', 'mother')]
    const pc = [link('bFounder', 'mother'), link('aFounder', 'kid'), link('mother', 'kid')]
    const roots = [root('A'), root('B')]

    expect(count(realNodeIds('A', people, ps, pc, roots), 'kid')).toBe(1)
    expect(count(realNodeIds('B', people, ps, pc, roots), 'kid')).toBe(0)
  })

  it('still places a legacy child linked to only one parent', () => {
    const people = [person('father', 'A', 'male'), person('mother', 'A', 'female'), person('kid', 'A', 'male')]
    const ids = realNodeIds('A', people, [marry('father', 'mother')], [link('father', 'kid')])
    expect(count(ids, 'kid')).toBe(1)
  })
})

describe('buildLineage', () => {
  const people = [person('مصطفى', 'A', 'male'), person('فاطمة', 'A', 'female'),
    person('محمد', 'A', 'male', { mother_id: 'فاطمة' }), person('تهاني', 'A', 'female')]
  const pc = [link('مصطفى', 'محمد'), link('فاطمة', 'محمد'), link('فاطمة', 'تهاني')]
  const lineage = buildLineage(people, pc)

  it('labels a person with their father', () => {
    expect(lineage.label(people[2])).toBe('محمد مصطفى')
  })
  it('uses just the name when the father is unknown', () => {
    expect(lineage.label(people[0])).toBe('مصطفى')
    expect(lineage.label(people[3])).toBe('تهاني') // only her mother is linked
  })
  it('finds the mother via mother_id or a female parent', () => {
    expect(lineage.motherOf('محمد')?.id).toBe('فاطمة')
    expect(lineage.motherOf('تهاني')?.id).toBe('فاطمة')
    expect(lineage.fatherOf('تهاني')).toBeUndefined()
  })
})

describe('closeFamilyIds', () => {
  it('returns parents, children and siblings — the people never offered as a partner', () => {
    const pc = [link('dad', 'me'), link('mum', 'me'), link('dad', 'brother'), link('mum', 'sister'),
      link('me', 'kid'), link('uncle', 'cousin')]
    expect([...closeFamilyIds('me', pc)].sort()).toEqual(['brother', 'dad', 'kid', 'mum', 'sister'])
  })
})

// ── Children of two blood members: drawn under the father ─────────────────
//
// Branch A: G (founder) → X, Y. X's daughter D marries Y's son S (both have
// their own place in the branch); their children k1, k2 are linked to both.

function cousins(fatherFirst = false) {
  const people = [
    person('G', 'A', 'male'), person('X', 'A', 'male'), person('Y', 'A', 'male'),
    person('D', 'A', 'female'), person('S', 'A', 'male'), person('D2', 'A', 'female'),
    person('k1', 'A', 'male', { mother_id: 'D' }), person('k2', 'A', 'female', { mother_id: 'D' }),
  ]
  // G's children in this order decide who the walk reaches first.
  const pc = [...(fatherFirst ? [link('G', 'Y'), link('G', 'X')] : [link('G', 'X'), link('G', 'Y')]),
    link('X', 'D'), link('X', 'D2'), link('Y', 'S'),
    link('S', 'k1'), link('D', 'k1'), link('D', 'k2'), link('S', 'k2')]
  return { people, ps: [marry('D', 'S')], pc }
}
const nodeOf = (lr: ReturnType<typeof computeLayout>[number], id: string) => lr.allNodes.find(n => n.person.id === id && !n.isReference)!
const refOf = (lr: ReturnType<typeof computeLayout>[number], ownerId: string, id: string) =>
  lr.allNodes.find(n => n.isReference && n.ownerPersonId === ownerId && n.person.id === id)!

describe('both parents with their own place: the children are drawn under the father', () => {
  it('the mother reached first: still under the father, with a note on her side', () => {
    const { people, ps, pc } = cousins()
    const [lr] = computeLayout([root('A')], people, ps, pc)
    // The walk reaches D (under X) before S (under Y)…
    expect(lr.allNodes.findIndex(n => n.person.id === 'D')).toBeLessThan(lr.allNodes.findIndex(n => n.person.id === 'S' && !n.isReference))
    // …but the children are S's.
    expect(nodeOf(lr, 'S').children.map(c => c.person.id)).toEqual(['k1', 'k2'])
    expect(nodeOf(lr, 'D').children).toEqual([])
    expect(refOf(lr, 'D', 'S').childrenElsewhere).toEqual({ count: 2, allFemale: false, fatherId: 'S' })
    // Her husband's card on her side has room for the note below it.
    expect(noteSpace(nodeOf(lr, 'D'))).toBe(CHILDREN_NOTE_GAP + CHILDREN_NOTE_HEIGHT)
    expect(lr.edges.map(e => e.id)).toContain('S->k1')
    expect(lr.edges.map(e => e.id)).not.toContain('D->k1')
  })

  it('the father reached first: the same result', () => {
    const { people, ps, pc } = cousins(true)
    const [lr] = computeLayout([root('A')], people, ps, pc)
    expect(nodeOf(lr, 'S').children.map(c => c.person.id)).toEqual(['k1', 'k2'])
    expect(nodeOf(lr, 'D').children).toEqual([])
    expect(refOf(lr, 'D', 'S').childrenElsewhere?.count).toBe(2)
    expect(refOf(lr, 'S', 'D').childrenElsewhere).toBeUndefined()
  })

  it('each child once; the next sibling below the mother leaves room for the note', () => {
    const { people, ps, pc } = cousins()
    const [lr] = computeLayout([root('A')], people, ps, pc)
    const ids = lr.allNodes.filter(n => !n.isReference).map(n => n.person.id)
    expect(count(ids, 'k1')).toBe(1)
    expect(count(ids, 'k2')).toBe(1)
    // D and D2 are leaves stacked under X: D2 starts below D's note.
    expect(nodeOf(lr, 'D2').y - nodeOf(lr, 'D').y).toBe(NODE_HEIGHT + LEAF_V_GAP + CHILDREN_NOTE_GAP + CHILDREN_NOTE_HEIGHT)
  })

  it('a husband from outside (no place of his own): the children stay under her, no note', () => {
    const { people, pc } = cousins()
    people.push(person('O', 'A', 'male'))
    const pc2 = pc.filter(r => r.parent_id !== 'S').concat([link('O', 'k1'), link('O', 'k2')])
    const [lr] = computeLayout([root('A')], people, [marry('D', 'O')], pc2)
    expect(nodeOf(lr, 'D').children.map(c => c.person.id)).toEqual(['k1', 'k2'])
    expect(nodeOf(lr, 'D').partners.map(p => [p.person.id, !!p.isReference, p.childrenElsewhere])).toEqual([['O', false, undefined]])
  })

  it('a child with only a mother, or only a father, is unchanged', () => {
    const { people, ps, pc } = cousins()
    const onlyMother = pc.filter(r => !(r.parent_id === 'S' && r.child_id === 'k2'))
    const [lr] = computeLayout([root('A')], people.map(p => (p.id === 'k2' ? { ...p, mother_id: null } : p)), ps, onlyMother)
    expect(nodeOf(lr, 'D').children.map(c => c.person.id)).toEqual(['k2'])
    expect(nodeOf(lr, 'S').children.map(c => c.person.id)).toEqual(['k1'])
    expect(refOf(lr, 'D', 'S').childrenElsewhere?.count).toBe(1)
  })

  it('different branches: the children stay in their own branch; the other side gets the note', () => {
    // S's family is branch B; the children belong to B too.
    const people = [
      person('G', 'A', 'male'), person('D', 'A', 'female'),
      person('H', 'B', 'male'), person('S', 'B', 'male'),
      person('k1', 'B', 'male', { mother_id: 'D' }),
    ]
    const pc = [link('G', 'D'), link('H', 'S'), link('S', 'k1'), link('D', 'k1')]
    const ps = [marry('D', 'S')]
    const [a, b] = computeLayout([root('A'), root('B')], people, ps, pc)
    expect(nodeOf(b, 'S').children.map(c => c.person.id)).toEqual(['k1'])
    expect(nodeOf(a, 'D').children).toEqual([])
    expect(refOf(a, 'D', 'S').childrenElsewhere).toEqual({ count: 1, allFemale: false, fatherId: 'S' })
    // Children of branch A with a father in branch B: under their mother in A, as before.
    const peopleA = people.map(p => (p.id === 'k1' ? { ...p, root_id: 'A' } : p))
    const [a2] = computeLayout([root('A'), root('B')], peopleA, ps, pc)
    expect(nodeOf(a2, 'D').children.map(c => c.person.id)).toEqual(['k1'])
    expect(refOf(a2, 'D', 'S').childrenElsewhere).toBeUndefined()
  })

  it('a saved view of the mother (father outside the view) keeps the children; of the whole family, under the father', () => {
    const { people, ps, pc } = cousins()
    const roots = [root('A')]
    const ofMother = computeViewLayout('D', roots, people, ps, pc)!.layout
    expect(nodeOf(ofMother, 'D').children.map(c => c.person.id)).toEqual(['k1', 'k2'])
    const filtered = computeViewLayout('D', roots, people, ps, pc, { partnerFilterId: 'S' })!.layout
    expect(nodeOf(filtered, 'D').children.map(c => c.person.id)).toEqual(['k1', 'k2'])
    const ofAll = computeViewLayout('G', roots, people, ps, pc)!.layout
    expect(nodeOf(ofAll, 'S').children.map(c => c.person.id)).toEqual(['k1', 'k2'])
    expect(nodeOf(ofAll, 'D').children).toEqual([])
  })

  it('truncation: the father shows «more», the mother doesn’t, and the note stays', () => {
    const { people, ps, pc } = cousins()
    const [lr] = computeLayout([root('A')], people, ps, pc, 2)
    expect(nodeOf(lr, 'S').truncated).toBe(true)
    expect(nodeOf(lr, 'S').children).toEqual([])
    expect(nodeOf(lr, 'D').truncated).toBe(false)
    expect(refOf(lr, 'D', 'S').childrenElsewhere?.count).toBe(2)
    // «show more generations» then draws them under the father.
    const [all] = computeLayout([root('A')], people, ps, pc, 3)
    expect(nodeOf(all, 'S').children.map(c => c.person.id)).toEqual(['k1', 'k2'])
  })
})

describe('childrenElsewhereLabel', () => {
  it('Arabic numbers and gender forms', () => {
    expect(childrenElsewhereLabel(1, false, 'أحمد')).toBe('ابن واحد — عند والده أحمد ↗')
    expect(childrenElsewhereLabel(2, false, 'أحمد')).toBe('ابنان — عند والدهما أحمد ↗')
    expect(childrenElsewhereLabel(3, false, 'أحمد')).toBe('٣ أبناء — عند والدهم أحمد ↗')
    expect(childrenElsewhereLabel(5, false, 'أحمد')).toBe('٥ أبناء — عند والدهم أحمد ↗')
    expect(childrenElsewhereLabel(11, false, 'أحمد')).toBe('١١ ابناً — عند والدهم أحمد ↗')
    expect(childrenElsewhereLabel(1, true, 'أحمد')).toBe('بنت واحدة — عند والدها أحمد ↗')
    expect(childrenElsewhereLabel(2, true, 'أحمد')).toBe('بنتان — عند والدهما أحمد ↗')
    expect(childrenElsewhereLabel(4, true, 'أحمد')).toBe('٤ بنات — عند والدهن أحمد ↗')
  })
})
