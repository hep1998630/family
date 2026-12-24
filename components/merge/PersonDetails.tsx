'use client'

// Who one candidate of «دمج أشخاص مكررين» is, at a glance: photo, name,
// lineage, branch, parents, spouses, children and siblings (see
// lib/merge/describePerson.ts), with a link to them in the tree.

import Avatar from '@/components/ui/Avatar'
import { describeLines, treeUrl, type PersonDescription } from '@/lib/merge/describePerson'

export default function PersonDetails({ d, title, tone, basePath = '/edit' }: {
  d: PersonDescription
  /** «سيبقى» / «سيُحذف» in the preview. */
  title?: string
  tone?: 'keep' | 'drop'
  basePath?: string
}) {
  const box = tone === 'keep' ? 'border-green-400 bg-green-50' : tone === 'drop' ? 'border-red-300 bg-red-50/60' : 'border-slate-200 bg-parchment'
  const lines = describeLines(d)
  // The first line (nickname · gender · birth date) goes in the header.
  const header = lines[0]?.label === '' && !lines[0].text.startsWith('الأب') ? lines.shift()!.text : null
  return (
    <article data-testid="person-details" data-person={d.id} className={`min-w-0 rounded-2xl border-2 p-4 flex flex-col gap-2 font-sans ${box}`}>
      {title && <span className={`self-start px-3 py-1 rounded-full text-base font-bold ${tone === 'drop' ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-900'}`}>{title}</span>}
      <div className="flex items-center gap-3">
        <Avatar name={d.name} photoUrl={d.photoUrl} size={56} />
        <div className="min-w-0 flex flex-col">
          <span className="name-text text-xl font-bold text-charcoal">
            {d.name}
            {d.gender && (
              <span aria-label={d.gender === 'male' ? 'ذكر' : 'أنثى'} title={d.gender === 'male' ? 'ذكر' : 'أنثى'}
                className={`ms-2 text-lg ${d.gender === 'male' ? 'text-blue-700' : 'text-pink-700'}`}>
                {d.gender === 'male' ? '♂' : '♀'}
              </span>
            )}
          </span>
          {header && <span className="text-base text-walnut-light">{header}</span>}
        </div>
      </div>
      {d.lineage !== d.name && (
        <p className="name-text text-lg font-semibold text-charcoal leading-relaxed" data-testid="person-lineage">{d.lineage}</p>
      )}
      <dl className="flex flex-col gap-1 text-base text-charcoal leading-relaxed">
        {lines.map((l, i) => (
          <div key={i} className="min-w-0">
            {l.label && <dt className="inline font-bold">{l.label}: </dt>}
            <dd className="inline name-text">{l.text}</dd>
          </div>
        ))}
      </dl>
      <a
        href={treeUrl(d, basePath)}
        target="_blank"
        rel="noopener"
        className="self-start min-h-12 px-4 inline-flex items-center rounded-xl border-2 border-walnut/40 text-lg font-bold text-walnut hover:border-walnut"
      >
        عرض في الشجرة ↗
      </a>
    </article>
  )
}
