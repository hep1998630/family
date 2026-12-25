// lib/merge/reasons.ts — why two entries look like the same person, said in
// family terms (where each one sits in the tree), with the right Arabic
// gender forms. Pure.

/** «ل» + name, with «ال» → «لل»: «لعبدالرحمن», «للطيب». */
export const li = (name: string) => (name.startsWith('ال') ? `ل${name.slice(1)}` : `ل${name}`)

const joinAnd = (parts: string[]) => parts.join(' و')

/**
 * «يظهر مرتين: مرة ابناً لعبدالرحمن (في فرع سليمان)، ومرة زوجاً لابتهال باسم
 * «محمد عبدالرحمن» بلا والدين.» — female: «تظهر … ابنةً … زوجةً …».
 */
export function lineageReason(o: { female: boolean; father: string; branch: string; spouses: string[]; inLawName: string }): string {
  const where = o.branch ? ` (في فرع ${o.branch})` : ''
  const spouses = o.spouses.length ? ` ${joinAnd(o.spouses.map(li))}` : ''
  return o.female
    ? `تظهر مرتين: مرة ابنةً ${li(o.father)}${where}، ومرة زوجةً${spouses} باسم «${o.inLawName}» بلا والدين.`
    : `يظهر مرتين: مرة ابناً ${li(o.father)}${where}، ومرة زوجاً${spouses} باسم «${o.inLawName}» بلا والدين.`
}

/**
 * One in-law who fits several people: «يظهر «خالد منصور» زوجاً لديما بلا
 * والدين، واسمه يطابق شخصين في الشجرة.» — female: «تظهر … زوجةً … واسمها …».
 */
export function lineageGroupReason(o: { female: boolean; inLawName: string; spouses: string[]; count: number }): string {
  const spouses = o.spouses.length ? ` ${joinAnd(o.spouses.map(li))}` : ''
  const n = o.count === 2 ? 'شخصين' : `${o.count.toLocaleString('ar-EG')} أشخاص`
  return o.female
    ? `تظهر «${o.inLawName}» زوجةً${spouses} بلا والدين، واسمها يطابق ${n} في الشجرة.`
    : `يظهر «${o.inLawName}» زوجاً${spouses} بلا والدين، واسمه يطابق ${n} في الشجرة.`
}

/** What the two share: «الاثنان متزوجان من ابتهال» / «الاثنان أبناء لعبدالرحمن» / «الاثنان والدان لأحمد». */
export function sharedReason(kind: 'partner' | 'parent' | 'child', female: boolean, name: string): string {
  if (kind === 'partner') return female ? `الاثنتان متزوجتان من ${name}` : `الاثنان متزوجان من ${name}`
  if (kind === 'parent') return female ? `الاثنتان بنات ${li(name)}` : `الاثنان أبناء ${li(name)}`
  return female ? `الاثنتان والدتان ${li(name)}` : `الاثنان والدان ${li(name)}`
}

/** «زوجة كلٍّ منهما اسمها ابتهال (شخصان مختلفان في الشجرة)» — «زوج … اسمه …» for a husband. */
export function sameSpouseReason(spouseGender: 'male' | 'female' | null, spouseName: string): string {
  const head = spouseGender === 'female' ? `زوجة كلٍّ منهما اسمها ${spouseName}`
    : spouseGender === 'male' ? `زوج كلٍّ منهما اسمه ${spouseName}`
    : `زوج/زوجة كلٍّ منهما اسمه ${spouseName}`
  return `${head} (شخصان مختلفان في الشجرة)`
}

export type Strength = 'strong' | 'review'
export const STRENGTH_LABEL: Record<Strength, string> = { strong: 'قوي', review: 'يحتاج مراجعة' }
