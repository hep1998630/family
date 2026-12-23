// Synthetic test data for the import tests (made-up names only — the
// repository is public; never put a real family file here).

import type { ParentChildRow, PartnershipRow, PersonRow } from '@/lib/supabase/types'
import type { ExistingTree } from './match'

const t = '2026-01-01T00:00:00.000Z'

export function person(id: string, name: string, gender: 'male' | 'female' | null, extra: Partial<PersonRow> = {}): PersonRow {
  return {
    id, name, nickname: null, birth_date: null, bio: null, photo_url: null, mother_id: null,
    root_id: 'R', gender, is_shortcut: false, original_person_id: null, canvas_x: 0, canvas_y: 0,
    created_at: t, updated_at: t, ...extra,
  }
}
export const link = (parent: string, child: string): ParentChildRow => ({ id: `${parent}>${child}`, parent_id: parent, child_id: child, created_at: t })
export const marry = (a: string, b: string): PartnershipRow => ({ id: `${a}+${b}`, person_a_id: a, person_b_id: b, created_at: t })

/**
 * Branch R: سالم (founder) married to نورة أحمد; their children خالد, فهد,
 * مُنى; خالد married to هند علي (an in-law), their son زياد.
 */
export function tree(): ExistingTree {
  return {
    people: [
      person('salem', 'سالم', 'male'),
      person('noura', 'نورة أحمد', 'female'),
      person('khaled', 'خالد', 'male', { mother_id: 'noura' }),
      person('fahd', 'فهد', 'male', { mother_id: 'noura' }),
      person('mona', 'مُنى', 'female'),
      person('hind', 'هند علي', null),
      person('ziad', 'زياد', 'male'),
    ],
    parentChild: [
      link('salem', 'khaled'), link('noura', 'khaled'),
      link('salem', 'fahd'), link('noura', 'fahd'),
      link('salem', 'mona'),
      link('khaled', 'ziad'), link('hind', 'ziad'),
    ],
    partnerships: [marry('salem', 'noura'), marry('hind', 'khaled')],
  }
}

/** A file for branch R: some of it already in the tree, some new. */
export const FILE = {
  format: 'family-tree-import',
  version: 1,
  source: 'ملف تجريبي',
  people: [
    { key: 'p0', name: 'سالم بن عبيد', gender: 'male', match_only: true },
    { key: 'p1', name: 'نوره احمد', gender: 'female' },                    // = نورة أحمد (spelling)
    { key: 'p2', name: 'خالد', gender: 'male', father: 'p0', mother: 'p1' },
    { key: 'p3', name: 'هند علي', gender: 'female' },                      // خالد's wife
    { key: 'p4', name: 'زياد', gender: 'male', father: 'p2', mother: 'p3' },
    { key: 'p5', name: 'فهد الكبير', gender: 'male', father: 'p0' },       // probably فهد
    { key: 'p6', name: 'منى', gender: 'female', father: 'p0', mother: 'p1' }, // = مُنى (tashkeel)
    { key: 'p7', name: 'ريم', gender: 'female', father: 'p0', mother: 'p1' }, // new
    { key: 'p8', name: 'سامي حسن', gender: 'male' },                       // ريم's husband (new in-law)
    { key: 'p9', name: 'ليث', gender: 'male', father: 'p8', mother: 'p7' },  // new
    { key: 'p10', name: 'جود', gender: 'female', father: 'p4' },           // new, under زياد
  ],
  marriages: [['p0', 'p1'], ['p2', 'p3'], ['p7', 'p8']],
}
