'use client'

// «دمج أشخاص مكررين» (owner only, see MERGE.md): two entries of the same
// real person become one. Suggested pairs come from findDuplicates(); any
// two can also be picked by hand. The preview says exactly what moves and
// shows blocking conflicts in red; merge_people() (migration 010) does it
// in one step, and it can be undone until this screen closes.

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createClient } from '@/lib/supabase/client'
import { indexTree, lineageName, type TreeIndex } from '@/lib/import/match'
import { findDuplicates, type DuplicatePair } from '@/lib/merge/findDuplicates'
import { defaultKeep, describeMerge, planMerge } from '@/lib/merge/plan'
import { matchesArabic, normalizeArabic } from '@/lib/search/arabic'
import type { Json, ParentChildRow, PartnershipRow, PersonRow, RootRow, SavedViewRow } from '@/lib/supabase/types'

const ar = (n: number) => n.toLocaleString('ar-EG')

/** The part of merge_people()'s snapshot the page uses: saved views as they were. */
interface MergeSnapshot { saved_views: { id: string; top_person_id: string; partner_id: string | null }[] }
const btn = 'min-h-12 px-5 rounded-xl border-2 font-sans text-lg font-bold disabled:opacity-50'

export default function MergeModal({
  people, parentChild, partnerships, roots, savedViews, hasPendingChanges, initialPersonId = null, onClose, onMerged, onViewsChanged,
}: {
  people: PersonRow[]
  parentChild: ParentChildRow[]
  partnerships: PartnershipRow[]
  roots: RootRow[]
  savedViews: Pick<SavedViewRow, 'id' | 'top_person_id' | 'partner_id'>[]
  hasPendingChanges: boolean
  /** From the profile popup: this person is already chosen. */
  initialPersonId?: string | null
  onClose: () => void
  /** After a merge (or its undo): refresh the page and show `focusId`. */
  onMerged: (focusId: string | null) => void
  /** The saved views the database just changed, as they are now. */
  onViewsChanged?: (rows: Pick<SavedViewRow, 'id' | 'top_person_id' | 'partner_id'>[]) => void
}) {
  const tree = useMemo(() => ({ people, parentChild, partnerships, savedViews }), [people, parentChild, partnerships, savedViews])
  const idx = useMemo(() => indexTree(tree), [tree])
  const suggestions = useMemo(() => findDuplicates(tree, idx), [tree, idx])

  const [tab, setTab] = useState<'suggest' | 'manual'>(initialPersonId ? 'manual' : 'suggest')
  const [manual, setManual] = useState<[string | null, string | null]>([initialPersonId, null])
  const [pair, setPair] = useState<{ keepId: string; dropId: string; reason?: string } | null>(null)
  const [nameChoice, setNameChoice] = useState<'keep' | 'drop' | 'typed'>('keep')
  const [typedName, setTypedName] = useState('')
  const [stage, setStage] = useState<'choose' | 'saving' | 'done' | 'undoing' | 'undone'>('choose')
  const [snapshot, setSnapshot] = useState<Json | null>(null)
  const [mergedNames, setMergedNames] = useState<[string, string] | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const busy = stage === 'saving' || stage === 'undoing'

  useEffect(() => {
    dialogRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, onClose])

  const plan = useMemo(() => (pair ? planMerge(tree, pair.keepId, pair.dropId, idx) : null), [pair, tree, idx])

  const choose = (keepId: string, dropId: string, reason?: string) => {
    setPair({ keepId, dropId, reason })
    setNameChoice('keep')
    setTypedName('')
    setMessage(null)
  }
  const chooseManual = (which: 0 | 1, id: string | null) => {
    const next: [string | null, string | null] = which === 0 ? [id, manual[1]] : [manual[0], id]
    setManual(next)
    const a = next[0] && idx.byId.get(next[0]), b = next[1] && idx.byId.get(next[1])
    if (a && b && a.id !== b.id) { const [k, d] = defaultKeep(a, b, idx); choose(k.id, d.id) }
    else setPair(null)
  }

  const finalName = !plan ? '' : nameChoice === 'keep' ? plan.keep.name : nameChoice === 'drop' ? plan.drop.name : typedName.trim()
  const blockedBy = !plan ? null
    : plan.conflicts.length ? 'لا يمكن الدمج — انظر السبب بالأحمر.'
    : hasPendingChanges ? 'احفظ تعديلاتك أولاً، ثم ادمج.'
    : !finalName ? 'اكتب الاسم الذي سيبقى.'
    : finalName.length > 120 ? 'الاسم أطول من 120 حرفاً.'
    : null

  const merge = async () => {
    if (!plan || blockedBy) return
    setStage('saving')
    setMessage(null)
    const { data, error } = await createClient().rpc('merge_people', {
      p: { keep: plan.keep.id, drop: plan.drop.id, name: finalName },
    })
    if (error) {
      setStage('choose')
      setMessage(/merge_people/.test(error.message) && /find|exist|schema cache/i.test(error.message)
        ? 'لم يتم الدمج: الدمج غير مفعّل بعد في قاعدة البيانات (الترحيل 010).'
        : error.message.startsWith('لا يمكن الدمج') ? error.message
        : `لم يتم الدمج: ${error.message}`)
      return
    }
    const snap = (data as unknown as { snapshot: MergeSnapshot }).snapshot
    setSnapshot(snap as unknown as Json)
    const swap = (v: string | null) => (v === plan.drop.id ? plan.keep.id : v)
    onViewsChanged?.(snap.saved_views.map(v => ({ id: v.id, top_person_id: swap(v.top_person_id)!, partner_id: swap(v.partner_id) })))
    setMergedNames([finalName, plan.drop.name])
    setStage('done')
    setPair(null)
    setManual([null, null])
    onMerged(plan.keep.id)
  }

  const undo = async () => {
    if (!snapshot) return
    setStage('undoing')
    setMessage(null)
    const { error } = await createClient().rpc('undo_merge', { s: snapshot })
    if (error) { setStage('done'); setMessage(`تعذّر التراجع: ${error.message}`); return }
    setStage('undone')
    onViewsChanged?.((snapshot as unknown as MergeSnapshot).saved_views)
    setSnapshot(null)
    onMerged(null)
  }

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="merge-title"
      dir="rtl"
      data-testid="merge-dialog"
      className="fixed inset-0 z-[60] flex flex-col bg-parchment outline-none"
      onKeyDown={e => e.stopPropagation()}
    >
      <header className="flex items-center gap-3 px-4 py-3 bg-white border-b-2 border-slate-200">
        <h2 id="merge-title" className="flex-1 font-sans text-2xl font-bold text-charcoal">دمج أشخاص مكررين</h2>
        <button onClick={onClose} disabled={busy} className={`${btn} border-slate-300 text-walnut`}>إغلاق</button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl flex flex-col gap-4">
          {(stage === 'done' || stage === 'undoing' || stage === 'undone') && mergedNames && (
            <div role="status" data-testid="merge-result" className="bg-white rounded-2xl border-2 border-green-300 p-5 flex flex-col gap-3">
              {stage === 'undone' ? (
                <p className="font-sans text-xl font-bold text-charcoal">تم التراجع عن الدمج.</p>
              ) : (
                <>
                  <p className="font-sans text-xl font-bold text-green-800">
                    تم الدمج: «{mergedNames[1]}» أصبح «{mergedNames[0]}».
                  </p>
                  <button onClick={undo} disabled={busy} className={`${btn} self-start border-red-400 text-red-700 hover:bg-red-600 hover:text-white`}>
                    {stage === 'undoing' ? 'جارٍ التراجع…' : 'تراجع عن الدمج'}
                  </button>
                  <p className="font-sans text-base text-walnut-light">يمكن التراجع حتى إغلاق هذه النافذة.</p>
                </>
              )}
            </div>
          )}

          {message && (
            <p role="alert" className="bg-red-50 border-2 border-red-300 rounded-2xl p-4 font-sans text-lg font-semibold text-red-700">{message}</p>
          )}

          {plan && pair ? (
            <section data-testid="merge-preview" className="bg-white rounded-2xl border-2 border-slate-200 p-4 flex flex-col gap-4">
              {pair.reason && <p className="font-sans text-base text-walnut-light">{pair.reason}</p>}
              <div className="grid gap-3 sm:grid-cols-2">
                <PersonCard title="سيبقى:" tone="keep" id={plan.keep.id} idx={idx} roots={roots} />
                <PersonCard title="سيُحذف:" tone="drop" id={plan.drop.id} idx={idx} roots={roots} />
              </div>
              <button
                disabled={busy}
                onClick={() => choose(plan.drop.id, plan.keep.id, pair.reason)}
                className={`${btn} self-start border-walnut/40 text-walnut`}
              >
                ⇄ تبديل: أبقِ «{plan.drop.name}» بدلاً منه
              </button>

              <fieldset className="flex flex-col gap-2">
                <legend className="font-sans text-lg font-bold text-charcoal mb-1">الاسم الذي سيبقى</legend>
                {([['keep', plan.keep.name], ['drop', plan.drop.name]] as const)
                  .filter(([k, n]) => k === 'keep' || n !== plan.keep.name)
                  .map(([k, n]) => (
                    <label key={k} className="flex items-center gap-3 min-h-12 font-sans text-lg cursor-pointer">
                      <input type="radio" name="merge-name" checked={nameChoice === k} onChange={() => setNameChoice(k)} className="w-6 h-6 accent-walnut" />
                      <span className="name-text">{n}</span>
                    </label>
                  ))}
                <label className="flex items-center gap-3 min-h-12 font-sans text-lg cursor-pointer">
                  <input type="radio" name="merge-name" checked={nameChoice === 'typed'} onChange={() => setNameChoice('typed')} className="w-6 h-6 accent-walnut" />
                  <span>اسم آخر:</span>
                  <input
                    value={typedName}
                    onChange={e => { setTypedName(e.target.value); setNameChoice('typed') }}
                    aria-label="اسم آخر"
                    className="flex-1 min-w-0 min-h-12 px-4 rounded-xl border-2 border-slate-300 font-sans text-lg bg-white"
                  />
                </label>
              </fieldset>

              {plan.conflicts.length > 0 && (
                <ul role="alert" data-testid="merge-conflicts" className="bg-red-50 border-2 border-red-300 rounded-2xl p-4 list-disc pr-8 font-sans text-lg font-semibold text-red-700 flex flex-col gap-1">
                  {plan.conflicts.map((c, i) => <li key={i}>{c}</li>)}
                </ul>
              )}
              <ul data-testid="merge-moves" className="list-disc pr-6 font-sans text-lg text-charcoal flex flex-col gap-1">
                {describeMerge(plan, finalName || plan.keep.name).map((l, i) => <li key={i}>{l}</li>)}
              </ul>

              {blockedBy && <p data-testid="merge-blocked" className="font-sans text-base font-semibold text-amber-800">{blockedBy}</p>}
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={merge}
                  disabled={!!blockedBy || busy}
                  className="min-h-14 px-10 rounded-2xl bg-walnut text-white font-sans text-xl font-bold disabled:opacity-50"
                >
                  {stage === 'saving' ? 'جارٍ الدمج…' : 'دمج'}
                </button>
                <button onClick={() => { setPair(null); setManual([null, null]) }} disabled={busy} className={`${btn} border-slate-300 text-slate-700`}>
                  رجوع
                </button>
              </div>
            </section>
          ) : (
            <>
              <div role="tablist" className="flex gap-2">
                {([['suggest', `اقتراحات (${ar(suggestions.length)})`], ['manual', 'اختيار يدوي']] as const).map(([t, label]) => (
                  <button
                    key={t}
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => setTab(t)}
                    className={`flex-1 min-h-14 rounded-2xl border-2 font-sans text-lg font-bold ${tab === t ? 'bg-walnut border-walnut text-white' : 'bg-white border-slate-300 text-walnut'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab === 'suggest' ? (
                suggestions.length === 0 ? (
                  <p className="bg-white rounded-2xl border-2 border-slate-200 p-5 font-sans text-lg text-charcoal">لا توجد اقتراحات — لم نجد أشخاصاً يبدو أنهم مكررون.</p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {suggestions.map(s => (
                      <Suggestion key={`${s.keepId}|${s.dropId}`} s={s} idx={idx} roots={roots} onReview={() => choose(s.keepId, s.dropId, s.reason)} />
                    ))}
                  </ul>
                )
              ) : (
                <div className="flex flex-col gap-3">
                  <p className="font-sans text-lg text-charcoal">اختر الشخصين اللذين هما الشخص نفسه:</p>
                  <PersonPicker label="الشخص الأول" testId="merge-pick-a" value={manual[0]} onChange={id => chooseManual(0, id)} idx={idx} roots={roots} />
                  <PersonPicker label="الشخص الثاني" testId="merge-pick-b" value={manual[1]} onChange={id => chooseManual(1, id)} idx={idx} roots={roots} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

function details(id: string, idx: TreeIndex, roots: RootRow[]) {
  const p = idx.byId.get(id)!
  return {
    person: p,
    lineage: lineageName(id, idx),
    branch: roots.find(r => r.id === p.root_id)?.name ?? '',
    spouses: idx.partnersOf(id).map(s => s.name),
    parents: idx.parentsOf(id).length,
    children: idx.childrenOf(id).length,
  }
}

function PersonCard({ id, idx, roots, title, tone }: { id: string; idx: TreeIndex; roots: RootRow[]; title?: string; tone?: 'keep' | 'drop' }) {
  const d = details(id, idx, roots)
  const border = tone === 'keep' ? 'border-green-300 bg-green-50' : tone === 'drop' ? 'border-red-200 bg-red-50/50' : 'border-slate-200 bg-parchment'
  return (
    <div className={`rounded-xl border-2 p-3 flex flex-col gap-1 font-sans ${border}`} data-person={id}>
      {title && <span className="text-base font-bold text-walnut-light">{title}</span>}
      <span className="name-text text-xl font-bold text-charcoal">{d.lineage}</span>
      {d.branch && <span className="text-base text-charcoal">الفرع: {d.branch}</span>}
      <span className="text-base text-charcoal">
        {d.spouses.length ? `الزوج/الزوجة: ${d.spouses.join('، ')}` : 'لا زوج/زوجة'}
      </span>
      <span className="text-base text-walnut-light">الوالدان: {ar(d.parents)} · الأبناء: {ar(d.children)}</span>
    </div>
  )
}

function Suggestion({ s, idx, roots, onReview }: { s: DuplicatePair; idx: TreeIndex; roots: RootRow[]; onReview: () => void }) {
  return (
    <li data-testid="merge-suggestion" data-keep={s.keepId} data-drop={s.dropId} className="bg-white rounded-2xl border-2 border-slate-200 p-4 flex flex-col gap-3">
      <p className="font-sans text-lg font-semibold text-amber-900">{s.reason}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <PersonCard id={s.keepId} idx={idx} roots={roots} />
        <PersonCard id={s.dropId} idx={idx} roots={roots} />
      </div>
      <button onClick={onReview} className={`${btn} self-start bg-walnut border-walnut text-white`}>مراجعة الدمج</button>
    </li>
  )
}

/** Search the tree (Arabic-aware) and choose one person. */
function PersonPicker({ label, testId, value, onChange, idx, roots }: {
  label: string; testId: string; value: string | null; onChange: (id: string | null) => void; idx: TreeIndex; roots: RootRow[]
}) {
  const [q, setQ] = useState('')
  const results = useMemo(() => {
    if (!normalizeArabic(q)) return []
    return idx.realPeople
      .map(p => ({ id: p.id, label: lineageName(p.id, idx) }))
      .filter(x => matchesArabic(x.label, q))
      .slice(0, 8)
  }, [q, idx])
  if (value && idx.byId.get(value)) {
    return (
      <div className="flex flex-col gap-2" data-testid={testId}>
        <span className="font-sans text-base font-semibold text-charcoal">{label}</span>
        <PersonCard id={value} idx={idx} roots={roots} />
        <button onClick={() => onChange(null)} className={`${btn} self-start border-slate-300 text-slate-700`}>تغيير</button>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2 bg-white rounded-2xl border-2 border-slate-200 p-3" data-testid={testId}>
      <label className="flex flex-col gap-1">
        <span className="font-sans text-base font-semibold text-charcoal">{label}</span>
        <input
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="ابحث بالاسم…"
          className="min-h-12 px-4 rounded-xl border-2 border-slate-300 font-sans text-lg bg-white"
        />
      </label>
      {normalizeArabic(q) && results.length === 0 && <p className="font-sans text-base text-walnut-light">لا توجد نتائج.</p>}
      <ul className="flex flex-col gap-1">
        {results.map(x => (
          <li key={x.id}>
            <button
              onClick={() => onChange(x.id)}
              className="w-full text-right min-h-12 px-4 rounded-xl bg-parchment border-2 border-slate-200 font-sans text-lg hover:border-walnut name-text"
            >
              {x.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
