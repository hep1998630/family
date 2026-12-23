// lib/import/parseImport.ts — reads and checks a family-tree-import v1
// file (see IMPORT.md). Pure: no database, no React.
//
// Every problem found is listed, in Arabic, so the whole file can be fixed
// in one go — nothing is imported from a file with any problem.

export const IMPORT_FORMAT = 'family-tree-import'
export const MAX_IMPORT_PEOPLE = 2000
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024
export const MAX_NAME_LENGTH = 120

export interface ImportPerson {
  key: string
  name: string
  gender: 'male' | 'female' | null
  father: string | null
  mother: string | null
  /** Must be linked to someone already in the tree; never created. */
  matchOnly: boolean
  note: string | null
}

export interface ImportFile {
  source: string
  people: ImportPerson[]
  marriages: [string, string][]
}

export type ParseResult = { ok: true; file: ImportFile } | { ok: false; errors: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseImport(text: string): ParseResult {
  const bytes = new TextEncoder().encode(text).length
  if (bytes > MAX_IMPORT_BYTES) {
    return { ok: false, errors: [`الملف كبير جداً (${Math.ceil(bytes / 1024)} كيلوبايت). الحد الأقصى 2 ميغابايت.`] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, errors: ['الملف ليس بصيغة JSON صحيحة.'] }
  }
  if (!isObj(raw)) return { ok: false, errors: ['الملف ليس بالصيغة المتوقعة.'] }

  const errors: string[] = []
  if (raw.format !== IMPORT_FORMAT) errors.push(`صيغة الملف يجب أن تكون «${IMPORT_FORMAT}».`)
  if (raw.version !== 1) errors.push('إصدار الملف يجب أن يكون 1.')
  if (!Array.isArray(raw.people)) {
    errors.push('قائمة الأشخاص (people) مفقودة.')
    return { ok: false, errors }
  }
  if (raw.people.length > MAX_IMPORT_PEOPLE) {
    errors.push(`عدد الأشخاص ${raw.people.length} — الحد الأقصى ${MAX_IMPORT_PEOPLE} في الملف الواحد.`)
    return { ok: false, errors }
  }
  if (raw.marriages !== undefined && !Array.isArray(raw.marriages)) errors.push('قائمة الزيجات (marriages) يجب أن تكون قائمة.')

  const people: ImportPerson[] = []
  const keys = new Set<string>()
  raw.people.forEach((entry, i) => {
    const at = `الشخص رقم ${i + 1}`
    if (!isObj(entry)) { errors.push(`${at}: ليس بالصيغة المتوقعة.`); return }
    const key = typeof entry.key === 'string' ? entry.key.trim() : ''
    const label = key ? `«${key}»` : at
    if (!key) errors.push(`${at}: المفتاح (key) مفقود.`)
    else if (keys.has(key)) errors.push(`المفتاح ${label} مكرر.`)
    keys.add(key)

    const name = typeof entry.name === 'string' ? entry.name.trim().replace(/\s+/g, ' ') : ''
    if (!name) errors.push(`${label}: الاسم فارغ.`)
    else if (name.length > MAX_NAME_LENGTH) errors.push(`${label}: الاسم أطول من ${MAX_NAME_LENGTH} حرفاً.`)

    const g = entry.gender ?? null
    if (g !== null && g !== 'male' && g !== 'female') errors.push(`${label}: الجنس يجب أن يكون male أو female أو null.`)
    const ref = (v: unknown, field: string) => {
      if (v === undefined || v === null) return null
      if (typeof v !== 'string' || !v.trim()) { errors.push(`${label}: ${field} يجب أن يكون مفتاحاً أو null.`); return null }
      return v.trim()
    }
    people.push({
      key,
      name,
      gender: g === 'male' || g === 'female' ? g : null,
      father: ref(entry.father, 'father'),
      mother: ref(entry.mother, 'mother'),
      matchOnly: entry.match_only === true,
      note: typeof entry.note === 'string' && entry.note.trim() ? entry.note.trim() : null,
    })
  })

  const byKey = new Map(people.map(p => [p.key, p]))
  const label = (key: string) => `«${byKey.get(key)?.name ?? key}» (${key})`

  // References, and father/mother genders.
  for (const p of people) {
    for (const [field, role, gender] of [['father', 'الأب', 'male'], ['mother', 'الأم', 'female']] as const) {
      const k = p[field]
      if (!k) continue
      const parent = byKey.get(k)
      if (!parent) errors.push(`${label(p.key)}: ${role} «${k}» غير موجود في الملف.`)
      else if (k === p.key) errors.push(`${label(p.key)}: لا يمكن أن يكون الشخص ${role} نفسه.`)
      else if (parent.gender && parent.gender !== gender) {
        errors.push(`${label(p.key)}: ${role} ${label(k)} مسجَّل ${parent.gender === 'male' ? 'ذكراً' : 'أنثى'}.`)
      }
    }
    if (p.father && p.father === p.mother) errors.push(`${label(p.key)}: الأب والأم نفس الشخص.`)
  }

  // Ancestry cycles (someone their own ancestor).
  const state = new Map<string, 1 | 2>() // 1 = on the current path, 2 = done
  const reported = new Set<string>()
  const visit = (key: string): void => {
    state.set(key, 1)
    const p = byKey.get(key)
    for (const parent of [p?.father, p?.mother]) {
      if (!parent || !byKey.has(parent)) continue
      if (state.get(parent) === 1) {
        if (!reported.has(parent)) errors.push(`حلقة في النسب: ${label(parent)} يظهر كجدٍّ لنفسه.`)
        reported.add(parent)
      } else if (!state.has(parent)) visit(parent)
    }
    state.set(key, 2)
  }
  for (const p of people) if (!state.has(p.key)) visit(p.key)

  // Marriages.
  const marriages: [string, string][] = []
  const seenPairs = new Set<string>()
  for (const [i, m] of (Array.isArray(raw.marriages) ? raw.marriages : []).entries()) {
    const at = `الزواج رقم ${i + 1}`
    if (!Array.isArray(m) || m.length !== 2 || typeof m[0] !== 'string' || typeof m[1] !== 'string') {
      errors.push(`${at}: يجب أن يكون زوجاً من مفتاحين ["a","b"].`)
      continue
    }
    const [a, b] = [m[0].trim(), m[1].trim()]
    const missing = [a, b].filter(k => !byKey.has(k))
    if (missing.length) { errors.push(`${at}: ${missing.map(k => `«${k}»`).join(' و')} غير موجود في الملف.`); continue }
    if (a === b) { errors.push(`${at}: لا يمكن أن يتزوج ${label(a)} نفسه.`); continue }
    const pair = [a, b].sort().join('|')
    if (seenPairs.has(pair)) { errors.push(`${at}: زواج ${label(a)} و${label(b)} مكرر.`); continue }
    seenPairs.add(pair)
    marriages.push([a, b])
  }

  if (errors.length) return { ok: false, errors }
  return {
    ok: true,
    file: { source: typeof raw.source === 'string' ? raw.source.trim() : '', people, marriages },
  }
}
