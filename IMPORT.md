# «استيراد من ملف» — adding people from a file

The site owner can add many people at once from a file, instead of typing
them one by one: account menu → **«استيراد من ملف»** (only the owner sees
it; editors never do). Before anything is written you see the whole file
as a tree, with who is already in the family tree and who is new, and you
decide. Importing the same file again adds **nothing** — people who are
already there are recognised, not added twice.

> Before the first import, run `supabase/migrations/009_import_family.sql`
> in **both** Supabase projects (see [DEPLOYMENT.md](./DEPLOYMENT.md)).

## The file

A UTF-8 `.json` file, at most 2 MB and 2000 people:

```json
{
  "format": "family-tree-import",
  "version": 1,
  "source": "دفتر العم سالم، ٢٠٢٦",
  "people": [
    { "key": "p1", "name": "سالم", "gender": "male", "match_only": true },
    { "key": "p2", "name": "نورة", "gender": "female" },
    { "key": "p3", "name": "خالد", "gender": "male", "father": "p1", "mother": "p2" },
    { "key": "p4", "name": "ريم", "father": "p3", "note": "الابنة الكبرى" }
  ],
  "marriages": [["p1", "p2"]]
}
```

| Field | Meaning |
|---|---|
| `format`, `version` | Always `"family-tree-import"` and `1`. |
| `source` | Optional: where the information came from; shown in the preview. |
| `key` | Any short text, unique in the file. Only used inside the file. |
| `name` | Required, at most 120 characters. |
| `gender` | `"male"`, `"female"`, or left out if unknown. |
| `father`, `mother` | The `key` of the person's father / mother in the same file. |
| `match_only` | `true` = this person must already be in the tree (the anchor that ties the file to the tree); never added. |
| `note` | Optional, shown in the preview only. |
| `marriages` | Pairs of keys: `[husband, wife]` (either order). |

The file is checked first and nothing happens if something is wrong; the
problems are listed in Arabic: wrong format or version, repeated keys,
a `father`/`mother` that isn't in the file, a father who is a woman or a
mother who is a man, someone being their own ancestor, someone married to
themselves or the same marriage twice, empty or too long names, too many
people, a file that is too big.

## How people are matched

Names are compared the way the site's search compares them (hamza forms,
ة/ه, ى/ي, diacritics and extra spaces don't matter), and compound names
match with or without their space: «عبد الله» = «عبدالله», «علاء الدين» =
«علاءالدين», «أبو هريرة» = «أبوهريرة». The «first name» keeps a compound
whole: «عبد …», «أبو …», «أم …» are joined to the next word, and «… الدين»,
«… الله», «… الرحمن» to the word before. Parents are looked at
before their children; a person who only appears as someone's husband or
wife is looked at after that partner.

- **`match_only` people** — an exact name match in the tree; if there is
  none, people with no parents in the tree who share the first name. Exactly
  one → linked automatically. Otherwise you must choose who it is (**⚠**);
  the import waits for you.
- **Children of someone already in the tree** — among that person's
  children: the same name → **موجود ✓**; only one child with the same first
  name → **ربما موجود** (amber, pre-selected — confirm it or choose another);
  otherwise **جديد +**.
- **Children of a new person** are new.
- **A husband or wife only** — looked for among the partner's existing
  husbands/wives, with the same rules.
- Changing a decision re-checks everyone below that person.

In the preview, each linked row says «مرتبط بـ: …» with the person's
lineage. You can:

- **تغيير** — search the tree and link to someone else;
- **إضافة كشخص جديد** — treat them as a new person;
- **ربط بشخص موجود** (new rows) — link to someone already in the tree;
- **تخطي** — leave them out; their descendants and their husbands/wives
  (who only appear through them) are left out too; the button says how many.

The button «إضافة N شخصاً» stays disabled while a decision is pending or
while you have unsaved edits («احفظ تعديلاتك أولاً»). Downloading a backup
first is recommended — the button is right there.

## What is written

- **New people** are added with their parent links and mother. Their
  branch is the father's, else the mother's, else their partner's.
- **People already in the tree are never changed** — not their name nor
  anything else. Only what's missing is added: a missing link to a parent,
  their mother if empty, their gender if empty, a marriage if it isn't
  there yet (in either order). A link that would contradict the tree (a
  second father, a different mother) is not added; the preview lists it.
- Everything is written in one step by the database (`import_family`), so
  an import is either complete or not done at all.

## Undo

After an import, «تمت إضافة X شخصاً وY زواجاً» is shown with the button
**«تراجع عن هذا الاستيراد»**. It removes exactly what that import added
and empties the fields it filled. It is available until you close the
import window. It refuses (and changes nothing) if, in the meantime,
someone was linked to the imported people, or a saved view uses them —
remove those first, or tidy up by hand.

If an import (or anything else) left the same person in the tree twice,
the two entries can be merged: see [MERGE.md](./MERGE.md).
