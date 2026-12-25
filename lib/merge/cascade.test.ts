import { describe, expect, it } from 'vitest'
import { link, marry, person } from '@/lib/import/fixtures'
import { compactName } from '@/lib/import/names'
import { indexTree, type ExistingTree } from '@/lib/import/match'
import { computeCascade, simulateMerge } from './cascade'
import { describeMerge, planMerge } from './plan'
import { pairKey } from './review'

// Made-up families (the repository is public).
//
// محمد had two wives: «نوال» (daughter of عبد الرحيم) and «نوال عبدالرحيم» (the
// same woman, entered again from outside). Each copy has the same four
// children; the second copy also has «سلمى», who isn't anywhere else.
function twoNawals(): ExistingTree {
  const people = [
    person('ar', 'عبد الرحيم', 'male'), person('m', 'محمد', 'male'),
    person('n1', 'نوال', 'female'), person('n2', 'نوال عبدالرحيم', 'female'),
  ]
  const parentChild = [link('ar', 'n1')]
  const kids: [string, 'male' | 'female'][] = [['علاء الدين', 'male'], ['سارة', 'female'], ['نور الدين', 'male'], ['لينا', 'female']]
  kids.forEach(([name, g], i) => {
    people.push(person(`a${i}`, name, g, { mother_id: 'n1' }), person(`b${i}`, name.replace(' ', ''), g, { mother_id: 'n2' }))
    parentChild.push(link('m', `a${i}`), link('m', `b${i}`))
  })
  people.push(person('b9', 'سلمى', 'female', { mother_id: 'n2' }))
  parentChild.push(link('m', 'b9'))
  return { people, parentChild, partnerships: [marry('m', 'n1'), marry('m', 'n2')] }
}

// «سامي» twice, each married to a «رحاب», each couple with a son «تامر»; each
// «تامر» has a son «يزن».
function twoSamis(): ExistingTree {
  return {
    people: [
      person('s1', 'سامي', 'male'), person('s2', 'سامي', 'male'),
      person('r1', 'رحاب', 'female'), person('r2', 'رحاب', 'female'),
      person('t1', 'تامر', 'male', { mother_id: 'r1' }), person('t2', 'تامر', 'male', { mother_id: 'r2' }),
      person('y1', 'يزن', 'male'), person('y2', 'يزن', 'male'),
    ],
    parentChild: [link('s1', 't1'), link('s2', 't2'), link('t1', 'y1'), link('t2', 'y2')],
    partnerships: [marry('s1', 'r1'), marry('s2', 'r2')],
  }
}
const childNames = (t: ExistingTree, id: string) => indexTree(t).childrenOf(id).map(p => p.name).sort()
const summary = (c: ReturnType<typeof computeCascade>) => c.items.map(i => `${i.kind}:${i.keepId}<${i.dropId}:${i.status}`)

describe('computeCascade', () => {
  it('نوال: the same children under both copies are merged too; the extra one moves', () => {
    const t = twoNawals()
    const c = computeCascade(t, 'n1', 'n2')
    expect(summary(c)).toEqual([
      'root:n1<n2:merge',
      'child:a0<b0:merge', 'child:a1<b1:merge', 'child:a2<b2:merge', 'child:a3<b3:merge',
    ])
    expect(c.pairs[0]).toEqual({ keep: 'n1', drop: 'n2' })
    // Afterwards: one نوال, each child once, plus سلمى.
    expect(c.after.people.some(p => p.id === 'n2')).toBe(false)
    // (K's copies keep their own spelling.)
    const five = ['سارة', 'سلمى', 'علاء الدين', 'لينا', 'نور الدين'].sort()
    expect(childNames(c.after, 'n1')).toEqual(five)
    expect(childNames(c.after, 'm')).toEqual(five)
    expect(new Set(childNames(c.after, 'm').map(compactName)).size).toBe(5)
    expect(describeMerge(planMerge(t, 'n1', 'n2')!, 'نوال', c)[0]).toBe('سيُدمج ٤ أبناء متطابقين، وينتقل ابن واحد إلى نوال.')
  })

  it('سامي: his wife «رحاب» is merged first, then their son, then the grandson', () => {
    const t = twoSamis()
    const c = computeCascade(t, 's1', 's2')
    expect(summary(c)).toEqual(['root:s1<s2:merge', 'spouse:r1<r2:merge', 'child:t1<t2:merge', 'child:y1<y2:merge'])
    expect(c.items.map(i => i.depth)).toEqual([0, 1, 1, 2])
    const idx = indexTree(c.after)
    expect(idx.partnersOf('s1').map(p => p.name)).toEqual(['رحاب'])
    expect(childNames(c.after, 's1')).toEqual(['تامر'])
    expect(childNames(c.after, 't1')).toEqual(['يزن'])
    expect(c.after.people.map(p => p.id).sort()).toEqual(['r1', 's1', 't1', 'y1'])
    expect(describeMerge(planMerge(t, 's1', 's2')!, 'سامي', c).slice(0, 2)).toEqual([
      'سيُدمج ابن واحد متطابق وزوجة واحدة متطابقة مع سامي.',
      'وسيُدمج كذلك شخص آخر متطابق من الأحفاد وأزواجهم (انظر القائمة).',
    ])
  })

  it('unticking a pair leaves it (and everything below it) as two people', () => {
    const c = computeCascade(twoSamis(), 's1', 's2', new Set([pairKey('t1', 't2')]))
    expect(summary(c)).toEqual(['root:s1<s2:merge', 'spouse:r1<r2:merge', 'child:t1<t2:unticked', 'child:y1<y2:parentOff'])
    expect(c.pairs).toEqual([{ keep: 's1', drop: 's2' }, { keep: 'r1', drop: 'r2' }])
    expect(childNames(c.after, 's1')).toEqual(['تامر', 'تامر'])
  })

  it('without merging the wives first, the sons would have two mothers: unticking her makes them a conflict', () => {
    const c = computeCascade(twoSamis(), 's1', 's2', new Set([pairKey('r1', 'r2')]))
    expect(summary(c)).toEqual(['root:s1<s2:merge', 'spouse:r1<r2:unticked', 'child:t1<t2:conflict', 'child:y1<y2:parentOff'])
    expect(c.items[2].conflicts).toEqual(['الأم مختلفة: رحاب / رحاب'])
  })

  it('a sub-pair with a conflict is not merged, nor anything below it', () => {
    const t = twoNawals()
    t.people.push(person('rami', 'رامي', 'male'))
    // The second copy of «سارة» has another father recorded.
    t.parentChild = t.parentChild.map(r => (r.child_id === 'b1' ? link('rami', 'b1') : r))
    t.people.push(person('g1', 'هادي', 'male', { mother_id: 'a1' }), person('g2', 'هادي', 'male', { mother_id: 'b1' }))
    const c = computeCascade(t, 'n1', 'n2')
    expect(summary(c)).toContain('child:a1<b1:conflict')
    expect(summary(c)).toContain('child:g1<g2:parentOff')
    expect(c.items.find(i => i.keepId === 'a1')!.conflicts).toEqual(['الأب مختلف: محمد / رامي'])
    expect(c.pairs.map(p => p.drop)).toEqual(['n2', 'b0', 'b2', 'b3'])
  })

  it('different genders are not matched; a shared child is not a pair', () => {
    const t = twoNawals()
    t.people = t.people.map(p => (p.id === 'b1' ? { ...p, gender: 'male' } : p))
    t.parentChild.push(link('n2', 'a3'))
    const c = computeCascade(t, 'n1', 'n2')
    expect(c.items.some(i => i.dropId === 'b1')).toBe(false)
    expect(c.items.some(i => i.keepId === 'a3' && i.dropId === 'a3')).toBe(false)
  })
})

describe('simulateMerge', () => {
  it('moves D’s links to K like merge_people(), without duplicates', () => {
    const t = twoNawals()
    t.partnerships.push(marry('n2', 'x'))
    t.people.push(person('x', 'زيد', 'male'))
    const after = simulateMerge(t, 'n1', 'n2')
    expect(after.people.find(p => p.id === 'b0')!.mother_id).toBe('n1')
    expect(after.partnerships.filter(r => [r.person_a_id, r.person_b_id].includes('m')).length).toBe(1)
    expect(after.partnerships.some(r => [r.person_a_id, r.person_b_id].sort().join() === 'n1,x')).toBe(true)
    expect(after.parentChild.some(r => r.parent_id === 'n2' || r.child_id === 'n2')).toBe(false)
  })
})
