# «دمج أشخاص مكررين» — merging two entries of the same person

Sometimes the same real person is in the tree twice. Usually it's a
daughter of one branch («نوال», daughter of «عبد الرحيم») who was entered
again in her husband's branch as a wife from outside, under her full name
(«نوال عبدالرحيم», wife of «محمد», with their children). Editors, imports
(see [IMPORT.md](./IMPORT.md)) and separate branches can all create such
duplicates. The site owner can merge the two into one person. Only the
owner sees any of this; editors never do.

> Before the first merge, run `supabase/migrations/010_merge_people.sql`
> in **both** Supabase projects (see [DEPLOYMENT.md](./DEPLOYMENT.md)).

## Where

- Account menu → **«دمج أشخاص مكررين»**.
  - **«اقتراحات»** — pairs that look like the same person, with the reason.
  - **«اختيار يدوي»** — search for any two people by name.
- A person's profile (edit page) → **«دمج مع شخص آخر»** opens the same
  screen with that person already chosen.

Each entry is shown with their lineage («نوال بنت عبدالرحيم بن سعيد»), their
branch, their husband/wife and how many parents and children they have.

## Suggestions

Strongest first, at most 200:

1. **«الاسم مع اسم الأب»** — a wife/husband from outside (no parents in the
   tree) whose name is someone's name plus their father's first name,
   optionally plus their grandfather's: «نوال عبدالرحيم» = «نوال» daughter of
   «عبد الرحيم»; «فاطمة منصور سعيد» = «فاطمة» daughter of «منصور» son of «سعيد».
2. **The same name, and something shared**: the same husband/wife, the same
   parent, or the same child.
3. **The same name, and each married to someone with the same name.**

Names are compared like everywhere else on the site: hamza forms, ة/ه, ى/ي,
diacritics, «بن/بنت» and the space in compound names don't matter
(«عبد الرحيم» = «عبدالرحيم»).

Never suggested: people of different genders, a person with themselves, a
shortcut card, a married couple, one person and their own ancestor, or
two people with different fathers (or different mothers).

## The preview

- **«سيبقى: …» / «سيُحذف: …»** — by default the one with parents stays (the
  family member, in their own branch). **«تبديل»** swaps them.
- **The name** — the kept one's, the other one's, or one you type.
- **What moves**, in plain words, e.g. «سينتقل ٥ أبناء وزواج واحد إلى نوال».
- **Conflicts in red** — the merge is not allowed while there are any:
  - different genders;
  - the two are married to each other;
  - one is the other's ancestor;
  - two different fathers or two different mothers («الأب مختلف: عبد الرحيم / حسن»);
  - a child would end up with two fathers or two mothers.
- **«دمج»** stays disabled while there are conflicts or unsaved edits
  («احفظ تعديلاتك أولاً»).

## What the merge does

The entry that goes away (D) is deleted only after everything that pointed
at it points at the entry that stays (K):

- D's parent links (as parent and as child) and marriages become K's. A
  link K already has is removed instead of copied twice.
- Children whose mother was D now have K as their mother. Shortcut cards of
  D and saved views showing D now show K.
- K's **empty** fields (nickname, birth date, bio, photo, gender, mother) are
  filled from D. K's own values are never overwritten, and no photo file is
  ever deleted.
- K keeps their branch.

It all happens in one step in the database (`merge_people`): completely,
or — if anything goes wrong — not at all.

## Undo

After a merge, «تم الدمج» is shown with **«تراجع عن الدمج»** until you close
the screen. It puts back exactly what was there: the deleted entry (with
the same id), every moved link, mother, shortcut and saved view, and K's
fields as they were. It refuses, and changes nothing, if K or any of the
moved links has been changed since — then fix it by hand.
