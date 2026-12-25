'use client'

import { CHILDREN_NOTE_HEIGHT, NODE_WIDTH, childrenElsewhereLabel } from '@/lib/tree/layout'

/**
 * Under a husband's reference card beside his wife, when their children are
 * drawn under him in his own place in the branch: «٥ أبناء — عند والدهم أحمد ↗».
 * Tapping it goes to him (centred and highlighted).
 */
export default function ChildrenElsewhereNote({ x, y, count, allFemale, fatherName, onClick }: {
  x: number
  y: number
  count: number
  allFemale: boolean
  fatherName: string
  onClick: () => void
}) {
  const label = childrenElsewhereLabel(count, allFemale, fatherName)
  const [what, where] = label.split(' — ')
  return (
    <button
      type="button"
      onClick={e => { e.stopPropagation(); onClick() }}
      data-testid="children-elsewhere"
      aria-label={label.replace(' ↗', '')}
      title={label.replace(' ↗', '')}
      style={{ left: x, top: y, width: NODE_WIDTH, minHeight: CHILDREN_NOTE_HEIGHT - 16, maxHeight: CHILDREN_NOTE_HEIGHT }}
      className="
        absolute flex flex-col items-center justify-center gap-0.5 px-2 py-1.5
        rounded-xl bg-amber-50 border-2 border-amber-300
        text-amber-900 hover:border-amber-500 hover:bg-amber-100
        font-sans text-center leading-tight overflow-hidden
        transition-colors duration-150
      "
    >
      <span className="node-text font-bold">{what}</span>
      <span className="node-text font-semibold name-text line-clamp-2 w-full">{where}</span>
    </button>
  )
}
