import { describe, expect, it } from 'vitest'
import { parseImport } from './parseImport'
import { displayTree, indexTree, lineageName, matchImport, processingOrder, skipImpact, type Decision, type ExistingTree } from './match'
import { buildImportPlan, type ImportPayload } from './plan'
import { firstName, firstNameKey, nameWords, sameName } from './names'
import { FILE, link, marry, person, tree } from './fixtures'

const parse = (obj: unknown) => parseImport(JSON.stringify(obj))
const file = () => {
  const r = parse(FILE)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.file
}
const status = (m: ReturnType<typeof matchImport>, key: string) => m.byKey.get(key)!.status
const linked = (m: ReturnType<typeof matchImport>, key: string) => m.byKey.get(key)!.existingId
/** Stable ids per tag, like the preview keeps them for a file. */
const ids = () => {
  const m = new Map<string, string>()
  return (tag: string) => m.get(tag) ?? (m.set(tag, `new:${tag}`), m.get(tag)!)
}
/** The tree after a payload was written (what import_family does). */
function apply(t: ExistingTree, p: ImportPayload): ExistingTree {
  const people = t.people.map(x => ({ ...x }))
  for (const n of p.people) people.push(person(n.id, n.name, n.gender, { root_id: n.root_id, mother_id: n.mother_id }))
  for (const u of p.updates) {
    const row = people.find(x => x.id === u.id)!
    if (u.mother_id && !row.mother_id) row.mother_id = u.mother_id
    if (u.gender && !row.gender) row.gender = u.gender
  }
  return {
    people,
    parentChild: [...t.parentChild, ...p.parent_child.map(r => link(r.parent_id, r.child_id))],
    partnerships: [...t.partnerships, ...p.partnerships.map(r => marry(r.person_a_id, r.person_b_id))],
  }
}

describe('parseImport', () => {
  it('accepts a valid file', () => {
    const f = file()
    expect(f.source).toBe('ملف تجريبي')
    expect(f.people).toHaveLength(11)
    expect(f.people[0]).toMatchObject({ key: 'p0', matchOnly: true, father: null })
    expect(f.marriages).toHaveLength(3)
  })

  it('lists every problem, in Arabic', () => {
    const r = parse({
      format: 'something-else', version: 2,
      people: [
        { key: 'a', name: 'أب', gender: 'female' },
        { key: 'x', name: 'س' },
        { key: 'x', name: 'مكرر' },
        { key: 'b', name: '   ', father: 'a' },
        { key: 'c', name: 'ج'.repeat(121), mother: 'zz' },
        { key: 'd', name: 'د', gender: 'other' },
      ],
      marriages: [['a', 'a'], ['a', 'b'], ['b', 'a'], ['a', 'nope']],
    })
    expect(r.ok).toBe(false)
    const errors = (r as { errors: string[] }).errors.join('\n')
    for (const bit of ['صيغة الملف', 'إصدار الملف', 'مكرر', 'الاسم فارغ', 'أطول من 120', '«zz» غير موجود',
      'الجنس يجب', 'مسجَّل أنثى', 'نفسه', 'زواج', '«nope» غير موجود']) {
      expect(errors).toContain(bit)
    }
  })

  it('finds ancestry cycles', () => {
    const r = parse({ format: 'family-tree-import', version: 1, people: [
      { key: 'a', name: 'أ', father: 'c' }, { key: 'b', name: 'ب', father: 'a' }, { key: 'c', name: 'ج', father: 'b' },
    ], marriages: [] })
    expect(r.ok).toBe(false)
    expect((r as { errors: string[] }).errors.join()).toContain('حلقة في النسب')
  })

  it('limits: not JSON, too many people, too big', () => {
    expect(parseImport('{nope')).toMatchObject({ ok: false, errors: ['الملف ليس بصيغة JSON صحيحة.'] })
    const many = { format: 'family-tree-import', version: 1, people: Array.from({ length: 2001 }, (_, i) => ({ key: `k${i}`, name: 'س' })) }
    expect((parse(many) as { errors: string[] }).errors[0]).toContain('الحد الأقصى 2000')
    expect((parseImport(' '.repeat(2 * 1024 * 1024 + 1)) as { errors: string[] }).errors[0]).toContain('كبير جداً')
  })
})

describe('matchImport', () => {
  it('matches what is already in the tree, and only where it can be', () => {
    const m = matchImport(file(), tree())
    expect(status(m, 'p0')).toBe('existing')            // the anchor: parentless «سالم…»
    expect(linked(m, 'p0')).toBe('salem')
    expect([status(m, 'p1'), linked(m, 'p1')]).toEqual(['existing', 'noura'])  // نوره احمد = نورة أحمد
    expect([status(m, 'p2'), linked(m, 'p2')]).toEqual(['existing', 'khaled'])
    expect([status(m, 'p3'), linked(m, 'p3')]).toEqual(['existing', 'hind'])   // خالد's wife
    expect([status(m, 'p4'), linked(m, 'p4')]).toEqual(['existing', 'ziad'])
    expect([status(m, 'p5'), linked(m, 'p5')]).toEqual(['probable', 'fahd'])   // «فهد الكبير»: same first word
    expect([status(m, 'p6'), linked(m, 'p6')]).toEqual(['existing', 'mona'])   // منى = مُنى
    for (const k of ['p7', 'p8', 'p9', 'p10']) expect(status(m, k)).toBe('new')
    expect(m.counts).toEqual({ existing: 6, new: 4, needsDecision: 1, skipped: 0 })
  })

  it('parents come before children, in-laws after their partner', () => {
    const order = processingOrder(file())
    const at = (k: string) => order.indexOf(k)
    expect(at('p0')).toBeLessThan(at('p1'))   // نورة after سالم
    expect(at('p2')).toBeLessThan(at('p3'))   // هند after خالد
    expect(at('p3')).toBeLessThan(at('p4'))   // زياد after his mother
    expect(at('p7')).toBeLessThan(at('p8'))
    expect(at('p8')).toBeLessThan(at('p9'))
  })

  it('confirming a probable match clears the decision; «new» makes it new', () => {
    expect(matchImport(file(), tree(), new Map([['p5', { kind: 'link', personId: 'fahd' }]])).counts.needsDecision).toBe(0)
    const asNew = matchImport(file(), tree(), new Map([['p5', { kind: 'new' }]]))
    expect(status(asNew, 'p5')).toBe('new')
    expect(asNew.counts.needsDecision).toBe(0)
  })

  it('a different first word is new; two children with that first word need a choice? no — new', () => {
    const t = tree()
    t.people.push(person('fahd2', 'فهد الصغير', 'male'))
    t.parentChild.push(link('salem', 'fahd2'))
    // «فهد الكبير» now has two «فهد…» siblings and no exact one: not "the only such child".
    expect(status(matchImport(file(), t), 'p5')).toBe('new')
  })

  it('two exact matches: the owner must pick', () => {
    const t = tree()
    t.people.push(person('khaled2', 'خالد', 'male'))
    t.parentChild.push(link('salem', 'khaled2'))
    const m = matchImport(file(), t)
    expect(status(m, 'p2')).toBe('pick')
    expect(m.byKey.get('p2')!.candidates.sort()).toEqual(['khaled', 'khaled2'])
    // Until then, his wife and children can't be looked for: they're tentatively new.
    expect(status(m, 'p4')).toBe('new')
  })

  it('re-matches descendants when a decision changes', () => {
    const t = tree()
    t.people.push(person('other', 'خالد العم', 'male'), person('ziad2', 'زياد', 'male'))
    t.parentChild.push(link('other', 'ziad2'))
    const m = matchImport(file(), t, new Map([['p2', { kind: 'link', personId: 'other' }]]))
    expect([status(m, 'p2'), linked(m, 'p2')]).toEqual(['existing', 'other'])
    expect(linked(m, 'p4')).toBe('ziad2')        // زياد found under the newly chosen خالد
    expect(status(m, 'p3')).toBe('new')          // هند isn't that خالد's wife
  })

  it('the anchor: exact name first; several parentless candidates → pick', () => {
    const exact = matchImport({ ...file(), people: file().people.map(p => p.key === 'p0' ? { ...p, name: 'سالم' } : p) }, tree())
    expect(linked(exact, 'p0')).toBe('salem')
    const t = tree()
    t.people.push(person('salem2', 'سالم الآخر', 'male'))
    const m = matchImport(file(), t)
    expect(status(m, 'p0')).toBe('pick')
    expect(m.byKey.get('p0')!.candidates.sort()).toEqual(['salem', 'salem2'])
    expect(m.counts.needsDecision).toBeGreaterThan(0)
    // An anchor can't be made new.
    expect(status(matchImport(file(), t, new Map([['p0', { kind: 'new' }]])), 'p0')).toBe('pick')
  })

  it('skipping cascades to descendants and to in-laws left alone', () => {
    const decisions = new Map<string, Decision>([['p7', { kind: 'skip' }]])
    const m = matchImport(file(), tree(), decisions)
    expect(m.byKey.get('p7')).toMatchObject({ status: 'skipped', skippedBecause: 'self' })
    expect(m.byKey.get('p8')).toMatchObject({ status: 'skipped', skippedBecause: 'partner' }) // her husband
    expect(m.byKey.get('p9')).toMatchObject({ status: 'skipped', skippedBecause: 'parent' })  // their son
    expect(m.counts.skipped).toBe(3)
    expect(skipImpact(file(), tree(), new Map(), 'p7')).toBe(3)
    expect(skipImpact(file(), tree(), new Map(), 'p2')).toBe(4) // خالد, هند, زياد, جود
  })

  it('an in-law whose partner is in the tree is looked for among that person’s spouses', () => {
    const f = file()
    f.people.find(p => p.key === 'p3')!.name = 'هند'   // first word only → probable
    expect([status(matchImport(f, tree()), 'p3'), linked(matchImport(f, tree()), 'p3')]).toEqual(['probable', 'hind'])
    f.people.find(p => p.key === 'p3')!.name = 'سعاد'
    expect(status(matchImport(f, tree()), 'p3')).toBe('new')
  })

  it('shortcut rows stand for their person', () => {
    const t = tree()
    t.people.push(person('hind-copy', 'هند علي', null, { root_id: 'B', is_shortcut: true, original_person_id: 'hind' }))
    t.partnerships = [marry('salem', 'noura'), marry('khaled', 'hind-copy')]
    expect(linked(matchImport(file(), t), 'p3')).toBe('hind')
  })

  it('display tree: children under their father, in-laws beside their partner', () => {
    const d = displayTree(file())
    expect(d.roots).toEqual(['p0'])
    expect(d.spousesOf.get('p0')).toEqual(['p1'])
    expect(d.childrenOf.get('p0')).toEqual(['p2', 'p5', 'p6', 'p7'])
    expect(d.spousesOf.get('p7')).toEqual(['p8'])
    expect(d.childrenOf.get('p7')).toEqual(['p9']) // in-law father → shown under the mother
  })
})

describe('buildImportPlan', () => {
  const plan = (t = tree(), decisions = new Map<string, Decision>()) => {
    const m = matchImport(file(), t, decisions)
    return buildImportPlan(file(), m, indexTree(t), ids())
  }

  it('adds the new people with their branch and mother, and only what is missing for the others', () => {
    const { payload, problems, warnings } = plan()
    expect(problems).toEqual([])
    expect(warnings).toEqual([])
    expect(payload.people.map(p => [p.name, p.root_id, p.mother_id])).toEqual([
      ['ريم', 'R', 'noura'],
      ['سامي حسن', 'R', null],              // an in-law: their spouse's branch
      ['ليث', 'R', 'new:person:p7'],
      ['جود', 'R', null],
    ])
    expect(payload.parent_child.map(r => `${r.parent_id}>${r.child_id}`).sort()).toEqual([
      'new:person:p7>new:person:p9', 'new:person:p8>new:person:p9',
      'noura>mona',                         // مُنى had no link to her mother
      'noura>new:person:p7', 'salem>new:person:p7',
      'ziad>new:person:p10',
    ])
    // Existing people: only empty fields filled — never the name.
    expect(payload.updates).toEqual([
      { id: 'hind', gender: 'female' },
      { id: 'ziad', mother_id: 'hind' },     // زياد's mother_id was empty
      { id: 'mona', mother_id: 'noura' },
    ])
    expect(payload.partnerships.map(r => [r.person_a_id, r.person_b_id])).toEqual([['new:person:p7', 'new:person:p8']])
  })

  it('importing the same file again writes nothing', () => {
    const first = plan()
    const after = apply(tree(), first.payload)
    const again = plan(after)
    expect(again.empty).toBe(true)
    expect(again.payload).toEqual({ people: [], parent_child: [], partnerships: [], updates: [] })
    // …and a third time.
    expect(plan(apply(after, again.payload)).empty).toBe(true)
  })

  it('a probable match taken as new adds a new person', () => {
    const { payload } = plan(tree(), new Map([['p5', { kind: 'new' }]]))
    expect(payload.people.map(p => p.name)).toContain('فهد الكبير')
  })

  it('skipped people, their descendants and marriages are not written', () => {
    const { payload } = plan(tree(), new Map([['p7', { kind: 'skip' }]]))
    expect(payload.people.map(p => p.name)).toEqual(['جود'])
    expect(payload.partnerships).toEqual([])
  })

  it('never gives someone a second father or mother', () => {
    const t = tree()
    t.people.push(person('other-mum', 'سلمى', 'female'))
    t.parentChild.push(link('other-mum', 'mona'))
    const { payload, warnings } = plan(t)
    expect(payload.parent_child.some(r => r.child_id === 'mona')).toBe(false)
    expect(payload.updates.some(u => u.id === 'mona')).toBe(false)
    expect(warnings.join()).toContain('«مُنى»')
  })

  it('the same ids for the same file, so a retry writes the same rows', () => {
    const newId = ids()
    const m = matchImport(file(), tree())
    const a = buildImportPlan(file(), m, indexTree(tree()), newId)
    const b = buildImportPlan(file(), m, indexTree(tree()), newId)
    expect(b.payload).toEqual(a.payload)
  })
})

describe('compound names («عبد الله» ≡ «عبدالله»)', () => {
  const PAIRS: [string, string][] = [
    ['عبد الله', 'عبدالله'], ['عبد الرحمن', 'عبدالرحمن'], ['علاء الدين', 'علاءالدين'],
    ['أبو هريرة', 'أبوهريرة'], ['شرف الدين', 'شرفالدين'], ['مجد الدين', 'مجدالدين'], ['فضل الله', 'فضلالله'],
  ]

  it.each(PAIRS)('«%s» and «%s» are the same name', (spaced, joined) => {
    expect(sameName(spaced, joined)).toBe(true)
    expect(sameName(`${spaced} محمد`, `${joined}  محمد`)).toBe(true)
    expect(firstNameKey(`${spaced} محمد`)).toBe(firstNameKey(joined))
  })

  it('the first name keeps a compound whole', () => {
    expect(firstName('عبد الله محمد')).toBe('عبدالله')
    expect(firstName('علاء الدين')).toBe('علاءالدين')
    expect(firstName('أبو بكر سالم')).toBe('أبوبكر')
    expect(firstName('أم كلثوم')).toBe('أمكلثوم')
    expect(firstName('محمد عبد الله')).toBe('محمد')
    expect(nameWords('محمد عبد الله شرف الدين')).toEqual(['محمد', 'عبدالله', 'شرفالدين'])
    expect(firstName('عبد')).toBe('عبد')
    expect(sameName('عبد الله', 'عبد الرحمن')).toBe(false)
  })

  // The spaced form in the tree, the joined form in the file (and vice versa).
  const compoundTree = (): ExistingTree => ({
    people: [
      person('abd', 'عبد الله', 'male'),
      person('amna', 'آمنة', 'female'),
      person('alaa', 'علاء الدين', 'male', { mother_id: 'amna' }),
      person('abo', 'أبو هريرة', 'male', { mother_id: 'amna' }),
      person('fadl', 'فضلالله', 'male', { mother_id: 'amna' }),
    ],
    parentChild: [link('abd', 'alaa'), link('abd', 'abo'), link('abd', 'fadl')],
    partnerships: [marry('abd', 'amna')],
  })
  const compoundFile = () => {
    const r = parse({
      format: 'family-tree-import', version: 1,
      people: [
        { key: 'm', name: 'آمنة', gender: 'female', match_only: true },
        { key: 'h', name: 'عبدالله', gender: 'male' },
        { key: 'c1', name: 'علاءالدين', father: 'h', mother: 'm' },
        { key: 'c2', name: 'أبوهريرة', father: 'h', mother: 'm' },
        { key: 'c3', name: 'فضل الله', father: 'h', mother: 'm' },
        { key: 'c4', name: 'عبد الرحمن', father: 'h', mother: 'm' },
      ],
      marriages: [['h', 'm']],
    })
    if (!r.ok) throw new Error(r.errors.join('\n'))
    return r.file
  }

  it('her husband «عبدالله» is the existing «عبد الله», and so are their children', () => {
    const m = matchImport(compoundFile(), compoundTree())
    expect(status(m, 'h')).toBe('existing')
    expect(linked(m, 'h')).toBe('abd')
    expect([status(m, 'c1'), status(m, 'c2'), status(m, 'c3')]).toEqual(['existing', 'existing', 'existing'])
    expect(status(m, 'c4')).toBe('new')
  })

  it('a different second word, same compound first name → «ربما موجود»', () => {
    const t = compoundTree()
    t.people.find(p => p.id === 'alaa')!.name = 'علاء الدين سالم'
    const m = matchImport(compoundFile(), t)
    expect(status(m, 'c1')).toBe('probable')
    expect(linked(m, 'c1')).toBe('alaa')
  })

  it('re-importing the joined spelling over the spaced one writes nothing', () => {
    const f = compoundFile()
    f.people = f.people.filter(p => p.key !== 'c4')
    const t = compoundTree()
    const m = matchImport(f, t)
    const p = buildImportPlan(f, m, indexTree(t), ids())
    expect(p.empty).toBe(true)
    expect(p.payload).toEqual({ people: [], parent_child: [], partnerships: [], updates: [] })
  })

  it('the lineage label keeps compound names whole', () => {
    const t: ExistingTree = {
      people: [
        person('g', 'شرف الدين', 'male'),
        person('f', 'عبد الله', 'male'),
        person('s', 'مجد الدين', 'male'),
        person('d', 'سارة', 'female'),
        person('x', 'فضل الله', 'male'),
        person('y', 'ليلى', 'female'),
      ],
      parentChild: [link('g', 'f'), link('f', 's'), link('f', 'd'), link('x', 'y')],
      partnerships: [],
    }
    const idx = indexTree(t)
    expect(lineageName('s', idx)).toBe('مجد الدين بن عبدالله بن شرفالدين')
    expect(lineageName('d', idx)).toBe('سارة بنت عبدالله بن شرفالدين')
    expect(lineageName('y', idx)).toBe('ليلى بنت فضلالله')
    expect(lineageName('g', idx)).toBe('شرف الدين')
  })
})
