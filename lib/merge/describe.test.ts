import { describe, expect, it } from 'vitest'
import { link, marry, person } from '@/lib/import/fixtures'
import { indexTree, type ExistingTree } from '@/lib/import/match'
import { describeLines, describePerson, describeText, formatNames, longLineage, shortLineage, treeUrl } from './describePerson'
import { findDuplicates } from './findDuplicates'
import { li, lineageReason, sameSpouseReason, sharedReason } from './reasons'

// Made-up family (the repository is public).
// مصطفى فضل الله → سليمان → عبد الرحمن → محمد, هالة, يحيى.
// محمد + ابتهال (بنت سعيد): ten children; + سلمى (from outside): زيد; and ليث (no mother recorded).
function tree(): ExistingTree {
  const people = [
    person('f', 'مصطفى فضل الله', 'male'), person('s', 'سليمان', 'male'), person('ar', 'عبد الرحمن', 'male'),
    person('m', 'محمد', 'male', { nickname: 'أبو أحمد', birth_date: '1950' }),
    person('h', 'هالة', 'female'), person('y', 'يحيى', 'male'),
    person('sa', 'سعيد', 'male'), person('ib', 'ابتهال', 'female'), person('sl', 'سلمى', 'female'),
    person('zaid', 'زيد', 'male', { mother_id: 'sl' }), person('laith', 'ليث', 'male'),
    person('ms', 'محمد', 'male', { is_shortcut: true, original_person_id: 'm', root_id: 'B' }),
  ]
  const parentChild = [link('f', 's'), link('s', 'ar'), link('ar', 'm'), link('ar', 'h'), link('ar', 'y'), link('sa', 'ib'),
    link('m', 'zaid'), link('m', 'laith')]
  const kids = ['أحمد', 'سارة', 'علي', 'منى', 'عمر', 'هدى', 'خالد', 'ريم', 'نور', 'فهد']
  kids.forEach((n, i) => {
    people.push(person(`k${i}`, n, i % 2 ? 'female' : 'male', { mother_id: 'ib' }))
    parentChild.push(link('m', `k${i}`))
  })
  return { people, parentChild, partnerships: [marry('m', 'ib'), marry('sl', 'm')] }
}
const ROOTS = [{ id: 'R', name: 'فرع سليمان' }, { id: 'B', name: 'فرع آخر' }]

describe('describePerson', () => {
  const idx = indexTree(tree())

  it('lineage: up to four generations, the founder in full; «بنت» for a woman', () => {
    expect(longLineage('m', idx)).toBe('محمد بن عبدالرحمن بن سليمان بن مصطفى فضل الله')
    expect(longLineage('h', idx)).toBe('هالة بنت عبدالرحمن بن سليمان بن مصطفى فضل الله')
    expect(longLineage('ar', idx)).toBe('عبد الرحمن بن سليمان بن مصطفى فضل الله')
    expect(longLineage('s', idx)).toBe('سليمان بن مصطفى فضل الله')
    expect(shortLineage('ib', idx)).toBe('ابتهال بنت سعيد')
    expect(longLineage('f', idx)).toBe('مصطفى فضل الله')
  })

  it('who they are: details, parents, spouses, children by their mother, siblings', () => {
    const d = describePerson('m', idx, ROOTS)!
    expect(d).toMatchObject({ name: 'محمد', nickname: 'أبو أحمد', gender: 'male', birthDate: '1950', branch: 'فرع سليمان', childCount: 12, grouped: true })
    expect(d.father?.label).toBe('عبد الرحمن بن سليمان')
    expect(d.mother).toBeNull()
    expect(d.spouses.map(s => s.label)).toEqual(['ابتهال بنت سعيد', 'سلمى (من خارج العائلة)'])
    expect(d.childGroups.map(g => [g.otherParent?.name ?? null, formatNames(g.children)])).toEqual([
      ['ابتهال', 'أحمد، سارة، علي، منى، عمر، هدى، خالد، ريم و ٢ آخران'],
      ['سلمى', 'زيد'],
      [null, 'ليث'],
    ])
    expect(formatNames(d.siblings!)).toBe('هالة، يحيى')
    expect(describeLines(d).map(l => (l.label ? `${l.label}: ${l.text}` : l.text))).toEqual([
      '(أبو أحمد) · مواليد 1950',
      'الفرع: فرع سليمان',
      'الأب: عبد الرحمن بن سليمان — الأم: لا أم مسجّلة',
      'الزوجة: ابتهال بنت سعيد، سلمى (من خارج العائلة)',
      'الأبناء: من ابتهال: أحمد، سارة، علي، منى، عمر، هدى، خالد، ريم و ٢ آخران',
      'الأبناء: من سلمى: زيد',
      'الأبناء: من أم غير مسجّلة: ليث',
      'الإخوة: هالة، يحيى',
    ])
  })

  it('a woman from outside: no parents, no siblings line; one spouse → children not grouped', () => {
    const d = describePerson('sl', idx, ROOTS)!
    expect(d.father).toBeNull()
    expect(d.siblings).toBeNull()
    expect(d.grouped).toBe(false)
    const text = describeText(d)
    expect(text.split('\n')[0]).toBe('سلمى (أنثى)')
    expect(text).toContain('الأب: لا أب مسجّل — الأم: لا أم مسجّلة')
    expect(text).toContain('الزوج: محمد بن عبدالرحمن')
    expect(text).toContain('الأبناء: زيد')
    expect(text).not.toContain('الإخوة')
  })

  it('a shortcut card stands for its person', () => {
    const d = describePerson('ms', idx, ROOTS)!
    expect(d.id).toBe('m')
    expect(d.branch).toBe('فرع سليمان')
    expect(treeUrl(d)).toBe('/edit?root=R&focus=m')
  })

  it('caps: one or many more', () => {
    expect(formatNames({ names: ['أ'], more: 1 })).toBe('أ و ١ آخر')
    expect(formatNames({ names: ['أ'], more: 4 })).toBe('أ و ٤ آخرون')
  })
})

describe('reasons, in family terms', () => {
  it('lineage, male and female', () => {
    expect(lineageReason({ female: false, father: 'عبدالرحمن', branch: 'سليمان', spouses: ['ابتهال'], inLawName: 'محمد عبدالرحمن' }))
      .toBe('يظهر مرتين: مرة ابناً لعبدالرحمن (في فرع سليمان)، ومرة زوجاً لابتهال باسم «محمد عبدالرحمن» بلا والدين.')
    expect(lineageReason({ female: true, father: 'سعيد', branch: '', spouses: ['الطيب', 'خالد'], inLawName: 'ابتهال سعيد' }))
      .toBe('تظهر مرتين: مرة ابنةً لسعيد، ومرة زوجةً للطيب ولخالد باسم «ابتهال سعيد» بلا والدين.')
  })

  it('what is shared, male and female', () => {
    expect(sharedReason('partner', false, 'ابتهال')).toBe('الاثنان متزوجان من ابتهال')
    expect(sharedReason('partner', true, 'محمد')).toBe('الاثنتان متزوجتان من محمد')
    expect(sharedReason('parent', false, 'عبدالرحمن')).toBe('الاثنان أبناء لعبدالرحمن')
    expect(sharedReason('parent', true, 'عبدالرحمن')).toBe('الاثنتان بنات لعبدالرحمن')
    expect(sharedReason('child', false, 'أحمد')).toBe('الاثنان والدان لأحمد')
    expect(sharedReason('child', true, 'أحمد')).toBe('الاثنتان والدتان لأحمد')
  })

  it('same-named spouses: a wife or a husband', () => {
    expect(sameSpouseReason('female', 'ابتهال')).toBe('زوجة كلٍّ منهما اسمها ابتهال (شخصان مختلفان في الشجرة)')
    expect(sameSpouseReason('male', 'محمد')).toBe('زوج كلٍّ منهما اسمه محمد (شخصان مختلفان في الشجرة)')
  })

  it('«ل» before a name with «ال»', () => {
    expect(li('الطيب')).toBe('للطيب')
    expect(li('أحمد')).toBe('لأحمد')
  })

  it('a lineage pair whose spouses or children match too is «قوي», and comes first', () => {
    const t = tree()
    // «محمد عبدالرحمن», from outside, married to another «ابتهال» with a son «زيد».
    t.people.push(person('m2', 'محمد عبدالرحمن', 'male', { root_id: 'B' }), person('ib2', 'ابتهال', 'female', { root_id: 'B' }),
      person('zaid2', 'زيد', 'male', { root_id: 'B', mother_id: 'ib2' }),
      person('h2', 'هالة عبدالرحمن', 'female', { root_id: 'B' }), person('hh', 'باسل', 'male', { root_id: 'B' }))
    t.partnerships.push(marry('m2', 'ib2'), marry('hh', 'h2'))
    t.parentChild.push(link('m2', 'zaid2'))
    const found = findDuplicates(t, undefined, ROOTS)
    expect(found.map(p => [p.dropId, p.strength])).toEqual([['m2', 'strong'], ['h2', 'review']])
    expect(found[0].reason).toBe('يظهر مرتين: مرة ابناً لعبدالرحمن (في فرع فرع سليمان)، ومرة زوجاً لابتهال باسم «محمد عبدالرحمن» بلا والدين.')
    expect(found[1].reason).toBe('تظهر مرتين: مرة ابنةً لعبدالرحمن (في فرع فرع سليمان)، ومرة زوجةً لباسل باسم «هالة عبدالرحمن» بلا والدين.')
  })
})
