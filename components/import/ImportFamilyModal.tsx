'use client'

// «استيراد من ملف» (owner only): adds people from a family-tree-import file
// (IMPORT.md). Everything is worked out here first — who is already in the
// tree, who is new — and shown for the owner to check; only then is it
// written, in one go, by import_family() (migration 009). The import can be
// undone until this screen closes.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createClient } from '@/lib/supabase/client'
import { useFamilyExport } from '@/components/edit/FamilyExport'
import { parseImport, type ImportFile } from '@/lib/import/parseImport'
import {
  displayTree, indexTree, lineageName, matchImport, skipImpact,
  type Decision, type Resolution, type TreeIndex,
} from '@/lib/import/match'
import { buildImportPlan } from '@/lib/import/plan'
import { matchesArabic, normalizeArabic } from '@/lib/search/arabic'
import { newUuid } from '@/lib/draft/saveQueue'
import type { Json, ParentChildRow, PartnershipRow, PersonRow } from '@/lib/supabase/types'

interface ImportResult {
  people: number
  parent_child: number
  partnerships: number
  updates: number
  created: Record<string, unknown>
}

const ar = (n: number) => n.toLocaleString('ar-EG')

export default function ImportFamilyModal({ people, parentChild, partnerships, hasPendingChanges, onClose, onImported }: {
  people: PersonRow[]
  parentChild: ParentChildRow[]
  partnerships: PartnershipRow[]
  hasPendingChanges: boolean
  onClose: () => void
  /** After writing (or undoing): refresh the page and show `focusId`. */
  onImported: (focusId: string | null) => void
}) {
  const [file, setFile] = useState<ImportFile | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [fileName, setFileName] = useState<string | null>(null)
  const [decisions, setDecisions] = useState<Map<string, Decision>>(new Map())
  const [picking, setPicking] = useState<string | null>(null)
  const [stage, setStage] = useState<'preview' | 'saving' | 'done' | 'undoing' | 'undone'>('preview')
  const [result, setResult] = useState<ImportResult | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const exporter = useFamilyExport(hasPendingChanges)
  const dialogRef = useRef<HTMLDivElement>(null)
  const busy = stage === 'saving' || stage === 'undoing'

  // The same new ids for the same file, so a retried import writes the same rows.
  const ids = useRef(new Map<string, string>())
  const newId = useCallback((tag: string) => {
    if (!ids.current.has(tag)) ids.current.set(tag, newUuid())
    return ids.current.get(tag)!
  }, [])

  // Matched against the tree as it was when the file was opened (the page
  // refreshes after the import; the preview must not change under it).
  const [snapshot, setSnapshot] = useState({ people, parentChild, partnerships })
  const idx = useMemo(() => indexTree(snapshot), [snapshot])
  const match = useMemo(() => (file ? matchImport(file, idx, decisions) : null), [file, idx, decisions])
  const plan = useMemo(() => (file && match ? buildImportPlan(file, match, idx, newId) : null), [file, match, idx, newId])
  const tree = useMemo(() => (file ? displayTree(file) : null), [file])

  useEffect(() => {
    dialogRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, onClose])

  const openFile = async (f: File | undefined) => {
    if (!f) return
    const parsed = parseImport(await f.text())
    setMessage(null)
    if (!parsed.ok) { setErrors(parsed.errors); setFile(null); return }
    ids.current = new Map()
    setErrors([])
    setDecisions(new Map())
    setSnapshot({ people, parentChild, partnerships })
    setFile(parsed.file)
    setStage('preview')
    setResult(null)
  }

  const decide = (key: string, d: Decision | null) => {
    setPicking(null)
    setDecisions(prev => {
      const next = new Map(prev)
      if (d) next.set(key, d)
      else next.delete(key)
      return next
    })
  }

  const confirm = async () => {
    if (!plan || !match || !file) return
    setStage('saving')
    setMessage(null)
    const { data, error } = await createClient().rpc('import_family', { p: plan.payload as unknown as Json })
    if (error) {
      setStage('preview')
      setMessage(error.code === 'PGRST202' || /import_family/.test(error.message) && /find|exist/i.test(error.message)
        ? 'لم يتم الاستيراد: الاستيراد غير مفعّل بعد في قاعدة البيانات (الترحيل 009).'
        : `لم يتم الاستيراد: ${error.message}`)
      return
    }
    setResult(data as unknown as ImportResult)
    setStage('done')
    const top = match.order.find(k => match.byKey.get(k)!.status !== 'skipped')
    const r = top ? match.byKey.get(top)! : null
    onImported(r ? (r.existingId ?? newId(`person:${r.key}`)) : null)
  }

  const undo = async () => {
    if (!result) return
    setStage('undoing')
    setMessage(null)
    const { error } = await createClient().rpc('undo_import', { p: result.created as Json })
    if (error) { setStage('done'); setMessage(`تعذّر التراجع: ${error.message}`); return }
    setStage('undone')
    onImported(null)
  }

  const counts = match?.counts
  const toAdd = plan?.payload.people.length ?? 0
  const blockedBy = !plan ? null
    : hasPendingChanges ? 'احفظ تعديلاتك أولاً، ثم استورد.'
    : counts!.needsDecision > 0 ? `بقي ${ar(counts!.needsDecision)} يحتاج قرارك (⚠) قبل الإضافة.`
    : plan.problems.length ? plan.problems[0]
    : plan.empty ? 'كل من في الملف موجود في الشجرة — لا شيء جديد لإضافته.'
    : null

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-title"
      dir="rtl"
      data-testid="import-dialog"
      className="fixed inset-0 z-[60] flex flex-col bg-parchment outline-none"
      onKeyDown={e => e.stopPropagation()}
    >
      <header className="flex items-center gap-3 px-4 py-3 bg-white border-b-2 border-slate-200">
        <h2 id="import-title" className="flex-1 font-sans text-2xl font-bold text-charcoal">استيراد من ملف</h2>
        <button
          onClick={onClose}
          disabled={busy}
          className="min-h-12 px-5 rounded-xl border-2 border-slate-300 font-sans text-lg font-bold text-walnut disabled:opacity-50"
        >
          إغلاق
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl flex flex-col gap-4">
          {stage !== 'done' && stage !== 'undone' && (
            <div className="flex flex-col gap-3 bg-white rounded-2xl border-2 border-slate-200 p-4">
              <p className="font-sans text-lg font-bold text-charcoal">
                {file ? 'ملف آخر' : 'اختر ملف الاستيراد (family-tree-import، بصيغة ‎.json)'}
              </p>
              {/* The browser's own picker says «Choose File» in English — it is
                  hidden, and this Arabic button opens it. */}
              <div className="flex flex-wrap items-center gap-3">
                <label
                  className={`min-h-14 px-6 inline-flex items-center rounded-2xl bg-walnut font-sans text-xl font-bold text-white cursor-pointer hover:bg-walnut-dark focus-within:ring-4 focus-within:ring-walnut/40 ${busy ? 'opacity-50 pointer-events-none' : ''}`}
                >
                  اختر ملفاً…
                  <input
                    type="file"
                    accept=".json,application/json"
                    data-testid="import-file"
                    disabled={busy}
                    onChange={e => { const f = e.target.files?.[0]; setFileName(f?.name ?? null); void openFile(f); e.target.value = '' }}
                    className="sr-only"
                  />
                </label>
                <span className="font-sans text-lg text-walnut-light break-all" data-testid="import-file-name" dir="auto">
                  {fileName ?? 'لم يُختر ملف بعد'}
                </span>
              </div>
            </div>
          )}

          {errors.length > 0 && (
            <div role="alert" className="bg-red-50 border-2 border-red-300 rounded-2xl p-4 font-sans text-base text-red-800">
              <p className="font-bold text-lg mb-2">لم يُستورد شيء — في الملف مشكلات:</p>
              <ul className="list-disc pr-6 flex flex-col gap-1">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </div>
          )}

          {file && match && counts && tree && (stage === 'preview' || stage === 'saving') && (
            <>
              <div className="bg-white rounded-2xl border-2 border-slate-200 p-4 flex flex-col gap-1" data-testid="import-summary">
                <p className="font-sans text-xl font-bold text-charcoal">
                  <span className="text-green-800">موجود ✓ {ar(counts.existing)}</span>
                  {' · '}<span className="text-blue-800">جديد + {ar(counts.new)}</span>
                  {' · '}<span className="text-amber-800">يحتاج قرارك ⚠ {ar(counts.needsDecision)}</span>
                  {counts.skipped > 0 && <>{' · '}<span className="text-slate-600">تخطي {ar(counts.skipped)}</span></>}
                </p>
                {file.source && <p className="font-sans text-base text-walnut-light">المصدر: {file.source}</p>}
              </div>

              <ul className="flex flex-col gap-2" aria-label="الأشخاص في الملف">
                {tree.roots.map(k => (
                  <Row key={k} k={k} depth={0} ctx={{ file, match, idx, tree, decisions, picking, setPicking, decide, busy }} />
                ))}
              </ul>

              {plan && plan.warnings.length > 0 && (
                <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 font-sans text-base text-amber-900">
                  <p className="font-bold mb-1">لن تُضاف هذه الروابط لأنها تخالف ما في الشجرة:</p>
                  <ul className="list-disc pr-6">{plan.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                </div>
              )}
            </>
          )}

          {(stage === 'done' || stage === 'undoing' || stage === 'undone') && result && (
            <div role="status" className="bg-white rounded-2xl border-2 border-green-300 p-5 flex flex-col gap-3" data-testid="import-result">
              {stage === 'undone' ? (
                <p className="font-sans text-xl font-bold text-charcoal">تم التراجع عن الاستيراد.</p>
              ) : (
                <>
                  <p className="font-sans text-xl font-bold text-green-800">
                    تمت إضافة {ar(result.people)} شخصاً و{ar(result.partnerships)} زواجاً.
                  </p>
                  <button
                    onClick={undo}
                    disabled={busy}
                    className="self-start min-h-12 px-5 rounded-xl border-2 border-red-400 font-sans text-lg font-bold text-red-700 hover:bg-red-600 hover:text-white disabled:opacity-50"
                  >
                    {stage === 'undoing' ? 'جارٍ التراجع…' : 'تراجع عن هذا الاستيراد'}
                  </button>
                  <p className="font-sans text-base text-walnut-light">يمكن التراجع حتى إغلاق هذه النافذة.</p>
                </>
              )}
            </div>
          )}

          {message && (
            <p role="alert" className="bg-red-50 border-2 border-red-300 rounded-2xl p-4 font-sans text-lg font-semibold text-red-700">{message}</p>
          )}
        </div>
      </div>

      {file && plan && (stage === 'preview' || stage === 'saving') && (
        <footer className="bg-white border-t-2 border-slate-200 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto max-w-3xl flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <p className="flex-1 font-sans text-base text-walnut-light">ننصح بتنزيل نسخة احتياطية أولاً.</p>
              {exporter.button}
            </div>
            {blockedBy && <p className="font-sans text-base font-semibold text-amber-800" data-testid="import-blocked">{blockedBy}</p>}
            <button
              onClick={confirm}
              disabled={!!blockedBy || busy}
              className="min-h-14 rounded-2xl bg-walnut text-white font-sans text-xl font-bold disabled:opacity-50"
            >
              {stage === 'saving' ? 'جارٍ الإضافة…' : `إضافة ${ar(toAdd)} شخصاً`}
            </button>
          </div>
        </footer>
      )}
      {exporter.panel}
    </div>,
    document.body,
  )
}

interface RowCtx {
  file: ImportFile
  match: NonNullable<ReturnType<typeof matchImport>>
  idx: TreeIndex
  tree: NonNullable<ReturnType<typeof displayTree>>
  decisions: Map<string, Decision>
  picking: string | null
  setPicking: (k: string | null) => void
  decide: (key: string, d: Decision | null) => void
  busy: boolean
}

const CHIP: Record<Resolution['status'], [string, string]> = {
  existing: ['موجود ✓', 'bg-green-100 text-green-900 border-green-300'],
  probable: ['ربما موجود', 'bg-amber-100 text-amber-900 border-amber-400'],
  pick: ['يحتاج قرارك ⚠', 'bg-amber-100 text-amber-900 border-amber-400'],
  new: ['جديد +', 'bg-blue-100 text-blue-900 border-blue-300'],
  skipped: ['تم التخطي', 'bg-slate-100 text-slate-600 border-slate-300'],
}

function Row({ k, depth, ctx }: { k: string; depth: number; ctx: RowCtx }) {
  const children = ctx.tree.childrenOf.get(k) ?? []
  const spouses = ctx.tree.spousesOf.get(k) ?? []
  return (
    <li style={{ marginInlineStart: `${Math.min(depth, 6) * 1.25}rem` }} className="flex flex-col gap-2">
      <div className="bg-white rounded-2xl border-2 border-slate-200 p-3 flex flex-col gap-2">
        <Person k={k} ctx={ctx} />
        {spouses.map(s => (
          <div key={s} className="border-t-2 border-dashed border-slate-200 pt-2 pr-3">
            <Person k={s} ctx={ctx} spouse />
          </div>
        ))}
      </div>
      {children.length > 0 && (
        <ul className="flex flex-col gap-2">
          {children.map(c => <Row key={c} k={c} depth={depth + 1} ctx={ctx} />)}
        </ul>
      )}
    </li>
  )
}

function Person({ k, ctx, spouse = false }: { k: string; ctx: RowCtx; spouse?: boolean }) {
  const p = ctx.file.people.find(x => x.key === k)!
  const r = ctx.match.byKey.get(k)!
  const [label, chipClass] = CHIP[r.status]
  const needs = r.status === 'pick' || (r.status === 'probable' && !r.decided)
  const linked = r.existingId && (r.status === 'existing' || r.status === 'probable')
  const btn = 'min-h-11 px-4 rounded-xl border-2 font-sans text-base font-bold disabled:opacity-50'
  const impact = r.status === 'new' ? skipImpact(ctx.file, ctx.idx, ctx.decisions, k) : 0

  return (
    <div data-testid={`import-row-${k}`} data-status={r.status} className={`flex flex-col gap-2 ${needs ? 'bg-amber-50 -m-1 p-1 rounded-xl' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        {spouse && <span className="font-sans text-sm text-walnut-light">زوج/زوجة:</span>}
        <span className="name-text font-sans text-xl font-bold text-charcoal">{p.name}</span>
        <span className={`px-3 py-1 rounded-full border-2 font-sans text-sm font-bold ${chipClass}`}>{label}</span>
        {r.status === 'skipped' && r.skippedBecause !== 'self' && (
          <span className="font-sans text-sm text-slate-600">{r.skippedBecause === 'parent' ? '(لأن أحد والديه تُخطّي)' : '(لأن زوجه تُخطّي)'}</span>
        )}
      </div>
      {p.note && <p className="font-sans text-base text-walnut-light">{p.note}</p>}
      {linked && (
        <p className="font-sans text-base text-charcoal">مرتبط بـ: <span className="name-text font-semibold">{lineageName(r.existingId!, ctx.idx)}</span></p>
      )}
      {r.status === 'pick' && r.candidates.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {r.candidates.map(id => (
            <button key={id} disabled={ctx.busy} onClick={() => ctx.decide(k, { kind: 'link', personId: id })} className={`${btn} border-walnut/40 text-walnut`}>
              هو: {lineageName(id, ctx.idx)}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {r.status === 'probable' && !r.decided && (
          <button disabled={ctx.busy} onClick={() => ctx.decide(k, { kind: 'link', personId: r.existingId! })} className={`${btn} bg-walnut border-walnut text-white`}>
            تأكيد الربط
          </button>
        )}
        {(r.status === 'existing' || r.status === 'probable' || r.status === 'pick') && (
          <button disabled={ctx.busy} onClick={() => ctx.setPicking(ctx.picking === k ? null : k)} className={`${btn} border-walnut/40 text-walnut`}>
            {r.status === 'pick' ? 'بحث عن الشخص' : 'تغيير'}
          </button>
        )}
        {(r.status === 'existing' || r.status === 'probable') && !p.matchOnly && (
          <button disabled={ctx.busy} onClick={() => ctx.decide(k, { kind: 'new' })} className={`${btn} border-blue-300 text-blue-800`}>
            إضافة كشخص جديد
          </button>
        )}
        {r.status === 'new' && (
          <>
            <button disabled={ctx.busy} onClick={() => ctx.setPicking(ctx.picking === k ? null : k)} className={`${btn} border-walnut/40 text-walnut`}>
              ربط بشخص موجود
            </button>
            <button disabled={ctx.busy} onClick={() => ctx.decide(k, { kind: 'skip' })} className={`${btn} border-slate-300 text-slate-700`}>
              تخطي{impact > 1 ? ` (مع ${ar(impact - 1)} من ذريته وأزواجهم)` : ''}
            </button>
          </>
        )}
        {r.decided && (
          <button disabled={ctx.busy} onClick={() => ctx.decide(k, null)} className={`${btn} border-slate-300 text-slate-700`}>
            {r.status === 'skipped' ? 'إلغاء التخطي' : 'إلغاء قراري'}
          </button>
        )}
      </div>
      {ctx.picking === k && <Picker k={k} ctx={ctx} />}
    </div>
  )
}

/** Search the existing people (Arabic-aware) and link this file person to one. */
function Picker({ k, ctx }: { k: string; ctx: RowCtx }) {
  const p = ctx.file.people.find(x => x.key === k)!
  const [q, setQ] = useState(p.name.split(' ')[0])
  const results = useMemo(() => {
    if (!normalizeArabic(q)) return []
    return ctx.idx.realPeople
      .map(x => ({ id: x.id, label: lineageName(x.id, ctx.idx) }))
      .filter(x => matchesArabic(x.label, q))
      .slice(0, 8)
  }, [q, ctx.idx])
  return (
    <div className="flex flex-col gap-2 bg-parchment rounded-xl p-3 border-2 border-slate-200">
      <label className="flex flex-col gap-1">
        <span className="font-sans text-base font-semibold text-charcoal">ابحث عن «{p.name}» في الشجرة</span>
        <input
          value={q}
          onChange={e => setQ(e.target.value)}
          autoFocus
          className="min-h-12 px-4 rounded-xl border-2 border-slate-300 font-sans text-lg bg-white"
        />
      </label>
      {results.length === 0 ? (
        <p className="font-sans text-base text-walnut-light">لا توجد نتائج.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {results.map(x => (
            <li key={x.id}>
              <button
                onClick={() => ctx.decide(k, { kind: 'link', personId: x.id })}
                className="w-full text-right min-h-12 px-4 rounded-xl bg-white border-2 border-slate-200 font-sans text-lg hover:border-walnut name-text"
              >
                {x.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button onClick={() => ctx.setPicking(null)} className="self-start min-h-11 px-4 rounded-xl border-2 border-slate-300 font-sans text-base font-bold text-slate-700">
        إلغاء
      </button>
    </div>
  )
}
