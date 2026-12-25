import { describe, expect, it } from 'vitest'
import { link, marry, person } from '@/lib/import/fixtures'
import type { ExistingTree } from '@/lib/import/match'
import type { PersonRow } from '@/lib/supabase/types'
import { findDuplicates, MAX_SUGGESTIONS } from './findDuplicates'
import { describeMerge, planMerge, type MergeTree } from './plan'

// Made-up families only (the repository is public).
//
// Branch A: سعيد + حليمة → عبد الرحيم, منصور. عبد الرحيم + زهرة → نوال.
//           منصور → فاطمة.
// Branch B: ياسر → محمد, الطيب. محمد is married to «نوال عبدالرحيم» (entered
//           as a wife from outside, no parents) with five children; الطيب to
//           «فاطمة منصور سعيد».
function families(): ExistingTree {
  const people: PersonRow[] = [
    person('saeed', 'سعيد', 'male'), person('halima', 'حليمة', 'female'),
    person('arahim', 'عبد الرحيم', 'male', { mother_id: 'halima' }),
    person('mansour', 'منصور', 'male', { mother_id: 'halima' }),
    person('zahra', 'زهرة', 'female'),
    person('nawal', 'نوال', 'female', { mother_id: 'zahra' }),
    person('fatima', 'فاطمة', 'female'),
    person('yaser', 'ياسر', 'male', { root_id: 'B' }),
    person('mohammed', 'محمد', 'male', { root_id: 'B' }),
    person('tayeb', 'الطيب', 'male', { root_id: 'B' }),
    person('nawal2', 'نوال عبدالرحيم', 'female', { root_id: 'B' }),
    person('fatima2', 'فاطمة منصور سعيد', 'female', { root_id: 'B' }),
  ]
  const parentChild = [
    link('saeed', 'arahim'), link('saeed', 'mansour'), link('arahim', 'nawal'), link('mansour', 'fatima'),
    link('yaser', 'mohammed'), link('yaser', 'tayeb'),
  ]
  for (let i = 1; i <= 5; i++) {
    people.push(person(`kid${i}`, `ولد ${i}`, i % 2 ? 'male' : 'female', { root_id: 'B', mother_id: 'nawal2' }))
    parentChild.push(link('mohammed', `kid${i}`))
  }
  return {
    people, parentChild,
    partnerships: [marry('saeed', 'halima'), marry('arahim', 'zahra'), marry('mohammed', 'nawal2'), marry('tayeb', 'fatima2')],
  }
}
const pairs = (t: ExistingTree) => findDuplicates(t).map(p => `${p.keepId}<${p.dropId}:${p.rule}`)

describe('findDuplicates', () => {
  it('«نوال عبدالرحيم» is «نوال» + her father «عبد الرحيم»; «فاطمة منصور سعيد» adds the grandfather', () => {
    const found = findDuplicates(families())
    expect(found.map(p => `${p.keepId}<${p.dropId}:${p.rule}`)).toEqual(['nawal<nawal2:lineage', 'fatima<fatima2:lineage'])
    expect(found[0].reason).toBe('تظهر مرتين: مرة ابنةً لعبدالرحيم، ومرة زوجةً لمحمد باسم «نوال عبدالرحيم» بلا والدين.')
    expect(found[1].reason).toBe('تظهر مرتين: مرة ابنةً لمنصور، ومرة زوجةً للطيب باسم «فاطمة منصور سعيد» بلا والدين.')
    expect(found.map(p => p.strength)).toEqual(['review', 'review'])
    // With the branch's name.
    expect(findDuplicates(families(), undefined, [{ id: 'R', name: 'سعيد' }])[0].reason)
      .toBe('تظهر مرتين: مرة ابنةً لعبدالرحيم (في فرع سعيد)، ومرة زوجةً لمحمد باسم «نوال عبدالرحيم» بلا والدين.')
  })

  it('spacing, hamza and «بنت» do not matter', () => {
    for (const name of ['نوال عبد الرحيم', 'نوال  عبدالرحيم', 'نوال بنت عبد الرحيم', 'نوال عبدالرحيم سعيد']) {
      const t = families()
      t.people.find(p => p.id === 'nawal2')!.name = name
      expect(pairs(t)).toContain('nawal<nawal2:lineage')
    }
    const t = families()
    t.people.find(p => p.id === 'arahim')!.name = 'عبدالرحيم'
    t.people.find(p => p.id === 'nawal2')!.name = 'نوال عبد الرحيم'
    expect(pairs(t)).toContain('nawal<nawal2:lineage')
  })

  it('only for a wife/husband from outside: someone with parents, or with no partner, is not suggested', () => {
    const t = families()
    t.parentChild.push(link('yaser', 'nawal2'))
    expect(pairs(t)).not.toContain('nawal<nawal2:lineage')
    const u = families()
    u.partnerships = u.partnerships.filter(r => r.person_b_id !== 'nawal2')
    expect(pairs(u)).not.toContain('nawal<nawal2:lineage')
  })

  it('the same name with a shared partner, parent or child', () => {
    const base = (): ExistingTree => ({
      people: [person('f', 'رائد', 'male'), person('s1', 'سالم', 'male'), person('s2', 'سالم', null), person('w', 'منى', 'female'), person('c', 'زيد', 'male')],
      parentChild: [], partnerships: [],
    })
    const partner = base(); partner.partnerships = [marry('s1', 'w'), marry('w', 's2')]
    expect(findDuplicates(partner)[0]).toMatchObject({ rule: 'sharedLink', reason: 'الاثنان متزوجان من منى', strength: 'strong' })
    const parent = base(); parent.parentChild = [link('f', 's1'), link('f', 's2')]
    expect(findDuplicates(parent)[0]).toMatchObject({ rule: 'sharedLink', reason: 'الاثنان أبناء لرائد', strength: 'strong' })
    const child = base(); child.parentChild = [link('s1', 'c'), link('s2', 'c')]
    expect(findDuplicates(child)[0]).toMatchObject({ rule: 'sharedLink', reason: 'الاثنان والدان لزيد', strength: 'strong' })
    // Same name, nothing in common: not suggested.
    expect(findDuplicates(base())).toEqual([])
  })

  it('the same name, each married to someone with the same name', () => {
    const t: ExistingTree = {
      people: [person('k1', 'خالد', 'male'), person('k2', 'خالد', 'male'), person('h1', 'هدى', 'female'), person('h2', 'هُدى', 'female')],
      parentChild: [], partnerships: [marry('k1', 'h1'), marry('k2', 'h2')],
    }
    const found = findDuplicates(t)
    expect(found.map(p => p.rule)).toEqual(['sameSpouseName', 'sameSpouseName'])
    expect(found[0]).toMatchObject({ reason: 'زوجة كلٍّ منهما اسمها هدى (شخصان مختلفان في الشجرة)', strength: 'review' })
  })

  it('never: different genders, an ancestor, a married couple, a shortcut', () => {
    const t: ExistingTree = {
      people: [
        person('a', 'سالم', 'male'), person('b', 'سالم', 'female'), person('p', 'رائد', 'male'),
        // a grandfather and grandson with the same name, sharing nothing
        person('g', 'سعيد', 'male'), person('gw', 'حليمة', 'female'), person('m', 'مازن', 'male'),
        person('g2', 'سعيد', 'male'), person('g2w', 'سلمى', 'female'),
        // a couple both called «نور», with a shared child
        person('n1', 'نور', null), person('n2', 'نور', null), person('nc', 'ليث', 'male'),
        // a shortcut card of رائد
        person('ps', 'رائد', 'male', { is_shortcut: true, original_person_id: 'p' }),
      ],
      parentChild: [link('p', 'a'), link('p', 'b'), link('g', 'm'), link('m', 'g2'), link('n1', 'nc'), link('n2', 'nc'), link('p', 'ps')],
      partnerships: [marry('g', 'gw'), marry('g2', 'g2w'), marry('n1', 'n2')],
    }
    expect(findDuplicates(t)).toEqual([])
  })

  it('never: two cousins with the same name (different fathers), even with same-named wives', () => {
    const t: ExistingTree = {
      people: [person('f1', 'محمد', 'male'), person('f2', 'أحمد', 'male'),
        person('y1', 'يوسف', 'male'), person('y2', 'يوسف', 'male'), person('r1', 'ريم', 'female'), person('r2', 'ريم', 'female')],
      parentChild: [link('f1', 'y1'), link('f2', 'y2')],
      partnerships: [marry('y1', 'r1'), marry('y2', 'r2')],
    }
    // The two «يوسف» are not suggested; their wives (no parents) still are.
    expect(pairs(t).map(p => p.replace(/<|:.*/g, ' ').trim().split(' ').sort().join(' '))).toEqual(['r1 r2'])
  })

  it(`at most ${MAX_SUGGESTIONS} suggestions, strongest first`, () => {
    const t: ExistingTree = { people: [], parentChild: [], partnerships: [] }
    for (let i = 0; i < 250; i++) {
      t.people.push(person(`p${i}`, `أب ${i}`, 'male'), person(`a${i}`, `ابن ${i}`, 'male'), person(`b${i}`, `ابن ${i}`, 'male'))
      t.parentChild.push(link(`p${i}`, `a${i}`), link(`p${i}`, `b${i}`))
    }
    const fam = families()
    t.people.push(...fam.people); t.parentChild.push(...fam.parentChild); t.partnerships.push(...fam.partnerships)
    const found = findDuplicates(t)
    expect(found).toHaveLength(MAX_SUGGESTIONS)
    // The 250 shared-parent pairs are strong, so they come before the two «يحتاج مراجعة».
    expect(found.every(p => p.strength === 'strong')).toBe(true)
  })
})

describe('planMerge', () => {
  const withViews = (t: ExistingTree): MergeTree => ({
    ...t,
    savedViews: [{ id: 'v1', top_person_id: 'nawal2', partner_id: 'mohammed' }, { id: 'v2', top_person_id: 'mohammed', partner_id: 'nawal2' }],
  })

  it('نوال: her five children and her marriage move to her; nothing conflicts', () => {
    const t = withViews(families())
    t.people.push(person('nawal2s', 'نوال عبدالرحيم', 'female', { is_shortcut: true, original_person_id: 'nawal2' }))
    t.people.find(p => p.id === 'nawal2')!.birth_date = '1960'
    const plan = planMerge(t, 'nawal', 'nawal2')!
    expect(plan.conflicts).toEqual([])
    expect(plan.moves).toEqual({ children: 5, parents: 0, partners: 1, shortcuts: 1, savedViews: 2 })
    expect(plan.fills).toEqual(['birth_date'])
    expect(plan.fillsMother).toBe(false)
    expect(describeMerge(plan, 'نوال')[0]).toBe('سينتقل ٥ أبناء وزواج واحد إلى نوال.')
  })

  it('links K already has are removed, not moved', () => {
    const t = families()
    t.partnerships.push(marry('nawal', 'mohammed'))
    t.parentChild.push(link('nawal2', 'kid1'), link('nawal', 'kid1'))
    const plan = planMerge(t, 'nawal', 'nawal2')!
    expect(plan.duplicates).toBe(2)          // the marriage to محمد, and kid1's parent link
    expect(plan.moves.partners).toBe(0)
    expect(plan.moves.children).toBe(5)      // all five stay her children (through mother_id)
  })

  it('K takes D’s mother and empty fields, never overwrites', () => {
    const t = families()
    const n = t.people.find(p => p.id === 'nawal')!
    n.mother_id = null; n.nickname = 'أم علي'
    const d = t.people.find(p => p.id === 'nawal2')!
    d.mother_id = 'zahra'; d.nickname = 'نوّولة'; d.photo_url = 'x.jpg'
    const plan = planMerge(t, 'nawal', 'nawal2')!
    expect(plan.fillsMother).toBe(true)
    expect(plan.fills).toEqual(['photo_url'])
  })

  it('conflicts: genders, a couple, an ancestor, two fathers', () => {
    const t = families()
    t.people.push(person('hasan', 'حسن', 'male'), person('m2', 'نوال', 'male'))
    expect(planMerge(t, 'nawal', 'm2')!.conflicts).toEqual(['الجنس مختلف: أحدهما ذكر والآخر أنثى.'])
    expect(planMerge(t, 'mohammed', 'nawal2')!.conflicts).toContain('هما زوجان — لا يمكن دمج زوجين.')
    expect(planMerge(t, 'saeed', 'nawal')!.conflicts).toContain('أحدهما من أصول الآخر (أب أو جد…).')
    t.parentChild.push(link('hasan', 'nawal2'))
    expect(planMerge(t, 'nawal', 'nawal2')!.conflicts).toEqual(['الأب مختلف: عبد الرحيم / حسن'])
    const u = families()
    u.people.find(p => p.id === 'nawal2')!.mother_id = 'halima'
    expect(planMerge(u, 'nawal', 'nawal2')!.conflicts).toEqual(['الأم مختلفة: زهرة / حليمة'])
  })

  it('conflict: a child would get two fathers or two mothers', () => {
    const t: ExistingTree = {
      people: [person('k', 'سالم', 'male'), person('d', 'سالم', null), person('f', 'رائد', 'male'), person('c', 'زيد', 'male'),
        person('kw', 'سلمى', 'female'), person('dw', 'سلمى', null), person('m', 'هند', 'female'), person('c2', 'ريم', 'female', { mother_id: 'm' })],
      parentChild: [link('f', 'c'), link('d', 'c'), link('dw', 'c2')],
      partnerships: [],
    }
    expect(planMerge(t, 'k', 'd')!.conflicts).toEqual(['«زيد» سيصبح له أبوان: رائد وسالم.'])
    expect(planMerge(t, 'kw', 'dw')!.conflicts).toEqual(['«ريم» ستصبح له أمّان: هند وسلمى.'])
  })
})

describe('findDuplicates: common names and one in-law with several candidates', () => {
  it('two siblings «محمد» with the same parents are found even among 40 «محمد»', () => {
    const t: ExistingTree = {
      people: [person('sal', 'صالح', 'male'), person('wd', 'وداد', 'female'), person('m1', 'محمد', 'male', { mother_id: 'wd' }), person('m2', 'مُحمّد', 'male', { mother_id: 'wd' })],
      parentChild: [link('sal', 'm1'), link('sal', 'm2')],
      partnerships: [marry('sal', 'wd')],
    }
    for (let i = 0; i < 38; i++) {
      t.people.push(person(`f${i}`, `أب ${i}`, 'male'), person(`x${i}`, 'محمد', 'male'))
      t.parentChild.push(link(`f${i}`, `x${i}`))
    }
    expect(t.people.filter(p => p.name.replace(/[ًٌٍَُِّْ]/g, '') === 'محمد')).toHaveLength(40)
    const found = findDuplicates(t)
    expect(found.map(p => [p.keepId, p.dropId].sort().join())).toEqual(['m1,m2'])
    expect(found[0]).toMatchObject({ rule: 'sharedLink', reason: 'الاثنان أبناء لصالح', strength: 'strong' })
  })

  it('an in-law who fits two different people is ONE suggestion, with both listed', () => {
    const t: ExistingTree = {
      people: [
        person('mn1', 'منصور', 'male'), person('mn2', 'منصور', 'male'),
        person('k1', 'خالد', 'male'), person('k2', 'خالد', 'male'),
        person('kin', 'خالد منصور', 'male', { root_id: 'B' }), person('dima', 'ديما', 'female', { root_id: 'B' }),
      ],
      parentChild: [link('mn1', 'k1'), link('mn2', 'k2')],
      partnerships: [marry('kin', 'dima')],
    }
    const found = findDuplicates(t)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      dropId: 'kin', rule: 'lineage', strength: 'review',
      reason: 'يظهر «خالد منصور» زوجاً لديما بلا والدين، واسمه يطابق شخصين في الشجرة.',
    })
    expect(found[0].candidates!.map(c => c.keepId)).toEqual(['k1', 'k2'])
    expect(found[0].candidates![0].reason).toBe('يظهر مرتين: مرة ابناً لمنصور، ومرة زوجاً لديما باسم «خالد منصور» بلا والدين.')
  })
})
