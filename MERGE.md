# «دمج أشخاص مكررين» — merging two entries of the same person

Sometimes the same real person is in the tree twice. Usually it's a
daughter of one branch («نوال», daughter of «عبد الرحيم») who was entered
again in her husband's branch as a wife from outside, under her full name
(«نوال عبدالرحيم», wife of «محمد», with their children). Editors, imports
(see [IMPORT.md](./IMPORT.md)) and separate branches can all create such
duplicates. The site owner can merge the two into one person. Only the
owner sees any of this; editors never do.

> Before the first merge, run `supabase/migrations/010_merge_people.sql`
> and `011_merge_cascade.sql` in **both** Supabase projects (see
> [DEPLOYMENT.md](./DEPLOYMENT.md)). The screen uses 011's
> `merge_people_many`, so without it nothing can be merged.

## Where

- Account menu → **«دمج أشخاص مكررين»**.
  - **«اقتراحات»** — pairs that look like the same person, with the reason.
  - **«اختيار يدوي»** — search for any two people by name.
- A person's profile (edit page) → **«دمج مع شخص آخر»** opens the same
  screen with that person already chosen.

Every candidate is shown as a card, so you can tell who they are at a
glance (two cards side by side; one under the other on a phone):

- photo, name, nickname, ♂/♀, birth date;
- the lineage, up to four generations, the founder in full
  («محمد بن عبدالرحمن بن سليمان بن مصطفى فضل الله»); a shortcut card stands for
  its person;
- the branch;
- «الأب: … — الأم: …», each with their own father («لا أب مسجّل» when unknown);
- every husband/wife, with their father, or «(من خارج العائلة)»;
- the children by name, grouped by their other parent when there are several
  («من ابتهال: أحمد، سارة …»), and the siblings; after 8 names «و ٤ آخرون»;
- **«عرض في الشجرة ↗»** — opens the tree on that person in a new tab
  (`/edit?root=…&focus=…`), so this screen stays open.

## Suggestions

At most 200. Each one says where the two entries sit, in family terms, and
is tagged **«قوي»** or **«يحتاج مراجعة»** (strong ones first):

1. **«الاسم مع اسم الأب»** — a wife/husband from outside (no parents in the
   tree) whose name is someone's name plus their father's first name,
   optionally plus their grandfather's: «نوال عبدالرحيم» = «نوال» daughter of
   «عبد الرحيم»; «فاطمة منصور سعيد» = «فاطمة» daughter of «منصور» son of «سعيد».
   — «تظهر مرتين: مرة ابنةً لعبدالرحيم (في فرع …)، ومرة زوجةً لمحمد باسم «نوال
   عبدالرحيم» بلا والدين.» «قوي» when the two also have a husband/wife or
   children of the same names, otherwise «يحتاج مراجعة».
2. **The same name, and something shared** («قوي»): «الاثنان متزوجان من …»,
   «الاثنان أبناء لـ…», «الاثنان والدان لـ…».
3. **The same name, each married to someone with the same name** («يحتاج
   مراجعة»): «زوجة كلٍّ منهما اسمها … (شخصان مختلفان في الشجرة)».

The list has a **name search** (any name on either card), a **branch filter**
and the count («١٢ اقتراحاً»). **«ليسا نفس الشخص»** hides a suggestion (in this
browser only); **«إظهار المخفية»** brings them all back. **«نسخ للمراجعة»**
copies the remaining suggestions with both cards as plain Arabic text, to
send to someone who knows the family; **«تنزيل ملف نصي»** saves the same text
as a `.txt` file.

An in-law whose name fits more than one person (a son of either of two
people with the same name) is **one** suggestion: «قد يكون أحد هؤلاء:», each
candidate with their own card and «مراجعة الدمج». The rules with a shared
husband/wife, parent or child work for any name, however common.

Names are compared like everywhere else on the site: hamza forms, ة/ه, ى/ي,
diacritics, «بن/بنت» and the space in compound names don't matter
(«عبد الرحيم» = «عبدالرحيم»).

Never suggested: people of different genders, a person with themselves, a
shortcut card, a married couple, one person and their own ancestor, or
two people with different fathers (or different mothers).

## The preview

- **«سيبقى» / «سيُحذف»** — both cards; by default the one with parents stays
  (the family member, in their own branch). **«اعكس»** swaps them.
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

### «سيُدمج معه أيضاً» — the same children and spouses too

When both entries have their own copy of the same family, merging only the
two would leave the kept one with every child twice (two «علاء الدين», two
«سارة»…). So a merge cascades:

- each child of D with the same name as a child of K (spaces ignored,
  same or unknown gender) is merged into K's child — and so on, down to
  their children;
- each husband/wife of D with the same name as one of K's is merged into
  K's (their children then cascade the same way). Spouses go first, so the
  children's mothers are one before the children are compared.

The preview lists every such pair under **«سيُدمج معه أيضاً»** with both
entries («(الأبناء)» / «(الزوجة)», and each child's mother), ticked. Untick
a pair that isn't really the same person: it stays as two people, and so
does everything below it. A pair that can't be merged (e.g. two different
fathers) is shown unticked with the reason. The text under it says what will
really happen, e.g. «سيُدمج ٤ أبناء متطابقين، وينتقل ابنان إلى نوال».

It all happens in one step in the database (`merge_people_many`, which
runs `merge_people` for each pair in order and re-checks each one):
completely, or — if any pair is refused — not at all, and the message names
the pair.

## Undo

After a merge, «تم الدمج» is shown with **«تراجع عن الدمج»** until you close
the screen. It undoes the whole cascade, last merge first, and puts back
exactly what was there: every deleted entry (with the same id), every moved
link, mother, shortcut and saved view, and the kept people's fields as they
were. It refuses as a whole, and changes nothing, if any of them has been
changed since — then fix it by hand.

Right after a merge or an undo the list is refreshed from the database;
until the fresh list arrives (a few seconds on the real site) it shows
«جارٍ تحديث القائمة…», leaves out every pair naming someone who was just
merged away, and the review buttons wait.
