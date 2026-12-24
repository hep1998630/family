'use client'

// «دمج أشخاص مكررين» (owner only, see MERGE.md): two entries of the same
// real person become one. Suggested pairs come from findDuplicates(); any
// two can also be picked by hand. The preview says exactly what moves and
// shows blocking conflicts in red; merge_people() (migration 010) does it
// in one step, and it can be undone until this screen closes.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { indexTree, lineageName, type TreeIndex } from '@/lib/import/match'
import { describePerson, describeText, type PersonDescription } from '@/lib/merge/describePerson'
import { findDuplicates, type DuplicatePair } from '@/lib/merge/findDuplicates'
import { defaultKeep, describeMerge, planMerge } from '@/lib/merge/plan'
import { STRENGTH_LABEL } from '@/lib/merge/reasons'
import { countSuggestions, pairKey, reviewText } from '@/lib/merge/review'
import PersonDetails from '@/components/merge/PersonDetails'
import { matchesArabic, normalizeArabic } from '@/lib/search/arabic'
import type { Json, ParentChildRow, PartnershipRow, PersonRow, RootRow, SavedViewRow } from '@/lib/supabase/types'

const ar = (n: number) => n.toLocaleString('ar-EG')

/** The part of merge_people()'s snapshot the page uses: saved views as they were. */
interface MergeSnapshot { saved_views: { id: string; top_person_id: string; partner_id: string | null }[] }
const btn = 'min-h-12 px-5 rounded-xl border-2 font-sans text-lg font-bold disabled:opacity-50'

// «ليسا نفس الشخص»: kept in this browser only (a convenience, no database).
const DISMISSED_KEY = 'family-tree:merge-dismissed'
function loadDismissed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]')) } catch { return new Set() }
}
function saveDismissed(keys: Set<string>) {
  try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...keys])) } catch { /* private window: forget on close */ }
}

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
  const suggestions = useMemo(() => findDuplicates(tree, idx, roots), [tree, idx, roots])
  const basePath = usePathname() || '/edit'
  // One description per person, worked out when first shown.
  const describe = useMemo(() => {
    const cache = new Map<string, PersonDescription | null>()
    return (id: string) => {
      if (!cache.has(id)) cache.set(id, describePerson(id, idx, roots))
      return cache.get(id) ?? null
    }
  }, [idx, roots])

  // ── The suggestion list: search, branch filter, dismissals ──
  const [query, setQuery] = useState('')
  const [branch, setBranch] = useState('')
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  useEffect(() => { setDismissed(loadDismissed()) }, [])
  const dismiss = useCallback((s: DuplicatePair) => setDismissed(prev => {
    const next = new Set(prev).add(pairKey(s.keepId, s.dropId))
    saveDismissed(next)
    return next
  }), [])
  const showDismissed = () => { setDismissed(new Set()); saveDismissed(new Set()) }
  const pending = useMemo(() => suggestions.filter(s => !dismissed.has(pairKey(s.keepId, s.dropId))), [suggestions, dismissed])
  const hiddenCount = suggestions.length - pending.length
  const visible = useMemo(() => pending.filter(s => {
    const a = describe(s.keepId), b = describe(s.dropId)
    if (!a || !b) return false
    if (branch && a.rootId !== branch && b.rootId !== branch) return false
    return !normalizeArabic(query) || matchesArabic(`${describeText(a)}\n${describeText(b)}`, query)
  }), [pending, describe, branch, query])
  const branchesInList = useMemo(() => {
    const ids = new Set(suggestions.flatMap(s => [describe(s.keepId)?.rootId, describe(s.dropId)?.rootId]))
    return roots.filter(r => ids.has(r.id))
  }, [suggestions, describe, roots])

  // «نسخ للمراجعة»: the pending suggestions (not the dismissed ones) as plain text.
  const [copied, setCopied] = useState<string | null>(null)
  const reviewItems = () => pending.flatMap(pair => {
    const keep = describe(pair.keepId), drop = describe(pair.dropId)
    return keep && drop ? [{ pair, keep, drop }] : []
  })
  const copyForReview = async () => {
    const text = reviewText(reviewItems())
    try {
      await navigator.clipboard.writeText(text)
      setCopied('تم النسخ — الصقه في رسالة لمن سيراجع.')
    } catch {
      setCopied('تعذّر النسخ — استخدم «تنزيل ملف نصي».')
    }
  }
  const downloadForReview = () => {
    const url = URL.createObjectURL(new Blob([reviewText(reviewItems())], { type: 'text/plain;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'اقتراحات-الدمج.txt'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const [tab, setTab] = useState<'suggest' | 'manual'>(initialPersonId ? 'manual' : 'suggest')
  const [manual, setManual] = useState<[string | null, string | null]>([initialPersonId, null])
  const [pair, setPair] = useState<{ keepId: string; dropId: string; reason?: string } | null>(null)
  const keepD = pair ? describe(pair.keepId) : null
  const dropD = pair ? describe(pair.dropId) : null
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
        <div className="mx-auto max-w-5xl flex flex-col gap-4">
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
              <div className="grid gap-3 md:grid-cols-2">
                {keepD && <PersonDetails d={keepD} title="سيبقى" tone="keep" basePath={basePath} />}
                {dropD && <PersonDetails d={dropD} title="سيُحذف" tone="drop" basePath={basePath} />}
              </div>
              <button
                disabled={busy}
                onClick={() => choose(plan.drop.id, plan.keep.id, pair.reason)}
                className={`${btn} self-start border-walnut/40 text-walnut`}
              >
                ⇄ اعكس: أبقِ «{plan.drop.name}» بدلاً منه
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
                  <>
                    <div className="bg-white rounded-2xl border-2 border-slate-200 p-4 flex flex-col gap-3">
                      <div className="flex flex-col md:flex-row gap-3">
                        <label className="flex-1 flex flex-col gap-1">
                          <span className="font-sans text-base font-semibold text-charcoal">بحث بالاسم</span>
                          <input
                            type="search"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder="أي اسم في البطاقتين…"
                            data-testid="merge-search"
                            className="min-h-12 px-4 rounded-xl border-2 border-slate-300 font-sans text-lg bg-white"
                          />
                        </label>
                        <label className="md:w-64 flex flex-col gap-1">
                          <span className="font-sans text-base font-semibold text-charcoal">الفرع</span>
                          <select
                            value={branch}
                            onChange={e => setBranch(e.target.value)}
                            data-testid="merge-branch"
                            className="min-h-12 px-3 rounded-xl border-2 border-slate-300 font-sans text-lg bg-white"
                          >
                            <option value="">كل الفروع</option>
                            {branchesInList.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                          </select>
                        </label>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <p className="flex-1 font-sans text-lg font-bold text-charcoal" data-testid="merge-count">{countSuggestions(visible.length)}</p>
                        {hiddenCount > 0 && (
                          <button onClick={showDismissed} className={`${btn} border-slate-300 text-slate-700`}>
                            إظهار المخفية ({ar(hiddenCount)})
                          </button>
                        )}
                        <button onClick={copyForReview} disabled={!pending.length} className={`${btn} border-walnut/40 text-walnut`}>نسخ للمراجعة</button>
                        <button onClick={downloadForReview} disabled={!pending.length} className={`${btn} border-walnut/40 text-walnut`}>تنزيل ملف نصي</button>
                      </div>
                      {copied && <p role="status" className="font-sans text-base text-green-800">{copied}</p>}
                    </div>
                    {visible.length === 0 ? (
                      <p className="bg-white rounded-2xl border-2 border-slate-200 p-5 font-sans text-lg text-charcoal">لا اقتراحات تطابق البحث.</p>
                    ) : (
                      <ul className="flex flex-col gap-4">
                        {visible.map(s => {
                          const a = describe(s.keepId), b = describe(s.dropId)
                          return a && b ? (
                            <Suggestion key={pairKey(s.keepId, s.dropId)} s={s} a={a} b={b} basePath={basePath}
                              onReview={() => choose(s.keepId, s.dropId, s.reason)} onDismiss={() => dismiss(s)} />
                          ) : null
                        })}
                      </ul>
                    )}
                  </>
                )
              ) : (
                <div className="flex flex-col gap-3">
                  <p className="font-sans text-lg text-charcoal">اختر الشخصين اللذين هما الشخص نفسه:</p>
                  <div className="grid gap-3 md:grid-cols-2">
                    <PersonPicker label="الشخص الأول" testId="merge-pick-a" value={manual[0]} onChange={id => chooseManual(0, id)} idx={idx} describe={describe} basePath={basePath} />
                    <PersonPicker label="الشخص الثاني" testId="merge-pick-b" value={manual[1]} onChange={id => chooseManual(1, id)} idx={idx} describe={describe} basePath={basePath} />
                  </div>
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

function Suggestion({ s, a, b, basePath, onReview, onDismiss }: {
  s: DuplicatePair; a: PersonDescription; b: PersonDescription; basePath: string; onReview: () => void; onDismiss: () => void
}) {
  return (
    <li data-testid="merge-suggestion" data-keep={s.keepId} data-drop={s.dropId} className="bg-white rounded-2xl border-2 border-slate-200 p-4 flex flex-col gap-3">
      <div className="flex flex-col sm:flex-row sm:items-start gap-2">
        <span className={`self-start shrink-0 px-3 py-1 rounded-full border-2 font-sans text-base font-bold ${s.strength === 'strong' ? 'bg-green-100 border-green-300 text-green-900' : 'bg-amber-100 border-amber-300 text-amber-900'}`}>
          {STRENGTH_LABEL[s.strength]}
        </span>
        <p className="flex-1 min-w-0 font-sans text-lg font-semibold text-charcoal leading-relaxed" data-testid="merge-reason">{s.reason}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <PersonDetails d={a} basePath={basePath} />
        <PersonDetails d={b} basePath={basePath} />
      </div>
      <div className="flex flex-wrap gap-3">
        <button onClick={onReview} className={`${btn} bg-walnut border-walnut text-white`}>مراجعة الدمج</button>
        <button onClick={onDismiss} className={`${btn} border-slate-300 text-slate-700`}>ليسا نفس الشخص</button>
      </div>
    </li>
  )
}

/** Search the tree (Arabic-aware) and choose one person. */
function PersonPicker({ label, testId, value, onChange, idx, describe, basePath }: {
  label: string; testId: string; value: string | null; onChange: (id: string | null) => void
  idx: TreeIndex; describe: (id: string) => PersonDescription | null; basePath: string
}) {
  const [q, setQ] = useState('')
  const results = useMemo(() => {
    if (!normalizeArabic(q)) return []
    return idx.realPeople
      .map(p => ({ id: p.id, label: lineageName(p.id, idx) }))
      .filter(x => matchesArabic(x.label, q))
      .slice(0, 8)
  }, [q, idx])
  const d = value ? describe(value) : null
  if (d) {
    return (
      <div className="min-w-0 flex flex-col gap-2" data-testid={testId}>
        <span className="font-sans text-base font-semibold text-charcoal">{label}</span>
        <PersonDetails d={d} basePath={basePath} />
        <button onClick={() => onChange(null)} className={`${btn} self-start border-slate-300 text-slate-700`}>تغيير</button>
      </div>
    )
  }
  return (
    <div className="min-w-0 flex flex-col gap-2 bg-white rounded-2xl border-2 border-slate-200 p-3" data-testid={testId}>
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
