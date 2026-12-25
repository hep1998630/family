// lib/tree/layout.ts
//
// Pure layout engine: takes raw DB rows and returns fully-positioned TreeNodes.
//
// Layout rules (from design spec):
//  - Tree grows top-down
//  - Partners sit side-by-side horizontally, connected by a marriage line
//  - Multiple partners all laid out horizontally
//  - All children listed below the person regardless of which partner is their mother
//  - When both parents have their own place in the branch (a daughter of the
//    family married to a son of the family), the children are drawn under
//    the FATHER — decided per child up front (childSides), never by which
//    parent the traversal happens to reach first — and the mother's side
//    shows a note on the husband's reference card («٥ أبناء — عند والدهم …»)
//  - Children are centered under their parent group
//
// Two entry points share the same node/edge/position logic:
//  - computeLayout: a whole branch, starting at its founder (the full tree)
//  - computeViewLayout: a saved view, starting at any person, optionally
//    limited to one of their marriages

import type { PersonRow, PartnershipRow, ParentChildRow } from '@/lib/supabase/types'
import type { TreeNode, Edge, PartnershipEdge, LayoutedRoot } from '@/types'
import type { RootRow } from '@/lib/supabase/types'

// ── Constants ─────────────────────────────────────────────────────────────────

export const NODE_WIDTH = 150
export const NODE_HEIGHT = 160
export const H_GAP = 50    // horizontal gap between nodes on same level
export const V_GAP = 100   // vertical gap between generations
export const PARTNER_GAP = 24    // tight gap between a person and their partner(s)
export const LEAF_V_GAP = 30     // vertical gap between vertically-stacked leaf siblings
export const ROOT_OFFSET_X = 180  // base X offset between separate family roots
/** The «عرض أجيال إضافية» button under a node cut off by maxDepth. */
export const SHOW_MORE_GAP = 16      // between the node and the button
export const SHOW_MORE_HEIGHT = 88   // the button's (fixed) height
/** The «… عند والدهم …» note under a husband's reference card (see childrenElsewhere). */
export const CHILDREN_NOTE_GAP = 10
export const CHILDREN_NOTE_HEIGHT = 72
/** Extra room below a couple whose reference partner carries that note. */
export const noteSpace = (node: TreeNode) =>
  node.partners.some(p => p.childrenElsewhere) ? CHILDREN_NOTE_GAP + CHILDREN_NOTE_HEIGHT : 0

const ar = (n: number) => n.toLocaleString('ar-EG')

/**
 * «٥ أبناء — عند والدهم أحمد ↗»: how many of a couple's children are drawn
 * under the father elsewhere in the tree. «ابن واحد», «ابنان», «٣ أبناء»,
 * «١١ ابناً»; all daughters: «بنت واحدة», «بنتان», «٣ بنات».
 */
export function childrenElsewhereLabel(count: number, allFemale: boolean, fatherName: string): string {
  const many = count % 100 >= 3 && count % 100 <= 10
  const what = allFemale
    ? count === 1 ? 'بنت واحدة' : count === 2 ? 'بنتان' : `${ar(count)} ${many ? 'بنات' : 'بنتاً'}`
    : count === 1 ? 'ابن واحد' : count === 2 ? 'ابنان' : `${ar(count)} ${many ? 'أبناء' : 'ابناً'}`
  const their = count === 1 ? (allFemale ? 'والدها' : 'والده') : count === 2 ? 'والدهما' : allFemale ? 'والدهن' : 'والدهم'
  return `${what} — عند ${their} ${fatherName} ↗`
}

// ── Public entry point ────────────────────────────────────────────────────────

/**
 * Given raw DB data, compute layout for all roots.
 * Returns one LayoutedRoot per root, each with fully-positioned nodes and edges.
 */
export function computeLayout(
  roots: RootRow[],
  people: PersonRow[],
  partnerships: PartnershipRow[],
  parentChildRows: ParentChildRow[],
  maxDepth: number = Infinity,
): LayoutedRoot[] {
  const base = buildContext(people, partnerships, parentChildRows)

  // People drawn as someone's child have their own place in the tree, so
  // as a partner they're shown as a reference. Only a parent in the SAME
  // branch draws them: a founder later linked to a father in another
  // branch is still drawn in full in their own.
  const childIdsSet = childrenInOwnBranch(people, parentChildRows)

  const results: LayoutedRoot[] = []
  let canvasOffsetX = 100 // starting X for the first root

  for (const root of roots) {
    const rootPerson = findRootPerson(root.id, people, parentChildRows)

    if (!rootPerson) continue

    // Build tree recursively, starting with a temporary position
    const childSides = computeChildSides(people, base, childIdsSet, rootPerson.id)
    const rootNode = buildTreeNode(rootPerson, { ...base, childIdsSet, childSides, visited: new Set<string>(), maxDepth }, 0)
    const subtreeWidth = computeSubtreeWidth(rootNode)
    results.push(positionTree(root, rootNode, canvasOffsetX))

    // Next root starts after this one with a gap
    canvasOffsetX += subtreeWidth + ROOT_OFFSET_X
  }

  return results
}

export interface ViewLayoutOptions {
  /** Generations below the top person (1 = children only); null/undefined = all. */
  maxDepth?: number | null
  /** Show only this partner of the top person, and only that couple's children. */
  partnerFilterId?: string | null
}

export interface ViewLayout {
  layout: LayoutedRoot
  /**
   * Children of the top couple left out of a partner-filtered view because
   * their other parent isn't recorded, so it can't be told which marriage
   * they belong to. An admin should fix their parents.
   */
  ambiguousChildIds: string[]
}

/**
 * Lays out a saved view: the tree below `topPersonId`, with the same
 * node/edge/position rules as the full branch. Only the top level differs:
 *  - `partnerFilterId` keeps just that partner beside the top person and just
 *    the children of that couple (children with an unrecorded other parent
 *    are left out and reported in `ambiguousChildIds`);
 *  - the top person's children are included whichever branch they belong to
 *    (so a view can start at a woman who married into another family).
 * Everyone below the top level shows with all their partners, as usual.
 */
export function computeViewLayout(
  topPersonId: string,
  roots: RootRow[],
  people: PersonRow[],
  partnerships: PartnershipRow[],
  parentChildRows: ParentChildRow[],
  { maxDepth, partnerFilterId }: ViewLayoutOptions = {},
): ViewLayout | null {
  const base = buildContext(people, partnerships, parentChildRows)
  const top = base.peopleById.get(topPersonId)
  const root = top && roots.find(r => r.id === top.root_id)
  if (!top || !root) return null

  const ambiguous = new Set<string>()
  // Only people drawn as someone's child *inside this view* are shown as
  // a reference when they appear as a partner; a wife whose parents are
  // outside the view gets a normal node.
  const childIdsSet = descendantIds(top.id, base)
  const ctx: BuildContext = {
    ...base,
    childIdsSet,
    // A father outside the view doesn't take the children away from it.
    childSides: computeChildSides(people, base, childIdsSet, top.id),
    visited: new Set<string>(),
    maxDepth: maxDepth ?? Infinity,
    top: { partnerFilterId: partnerFilterId ?? null, ambiguous },
  }

  const rootNode = buildTreeNode(top, ctx, 0)
  return { layout: positionTree(root, rootNode, 100), ambiguousChildIds: [...ambiguous] }
}

/** Everyone who can be drawn as a child below `personId` (children of them and their partners, recursively). */
function descendantIds(personId: string, ctx: BaseContext): Set<string> {
  const result = new Set<string>()
  const queue = [personId]
  const seen = new Set(queue)
  while (queue.length > 0) {
    const id = queue.shift()!
    for (const pid of [id, ...(ctx.partnerMap.get(id) ?? [])]) {
      for (const cid of ctx.childrenMap.get(pid) ?? []) {
        result.add(cid)
        if (!seen.has(cid)) { seen.add(cid); queue.push(cid) }
      }
    }
  }
  result.delete(personId)
  return result
}

/** Positions a built tree and derives its flat node list and edges. */
function positionTree(root: RootRow, rootNode: TreeNode, offsetX: number): LayoutedRoot {
  // Compute subtree widths bottom-up, then assign x/y positions top-down
  assignPositions(rootNode, offsetX, 100)
  const allNodes = flattenTree(rootNode)
  return {
    root,
    rootNode,
    allNodes,
    edges: buildEdges(allNodes),
    partnershipEdges: buildPartnershipEdges(allNodes),
  }
}

/**
 * Finds the founder of a root: the person in this root with no parent in
 * parent_child, who is also not a shortcut. Used both by computeLayout and
 * by the branch picker (which needs a founder to show without running full
 * layout).
 *
 * Wives who married in have no parents either, so the founder is the
 * *earliest-created* parentless person (the add-family flow creates the
 * founder together with the branch, before any spouse). Never rely on the
 * order of `people`: the database returns rows in no fixed order, and an
 * edit can move a row. People added in this session (not saved yet) carry
 * the current time, so they sort after everyone already saved.
 */
export function findRootPerson(
  rootId: string,
  people: PersonRow[],
  parentChildRows: ParentChildRow[],
): PersonRow | undefined {
  // "Parentless" within this branch: a parent in another branch (the
  // founder's own father, linked later) doesn't stop them being founder.
  const childIdsSet = childrenInOwnBranch(people, parentChildRows)
  const rootPeople = people.filter(p => p.root_id === rootId && !p.is_shortcut)
  const parentless = rootPeople.filter(p => !childIdsSet.has(p.id))
  return earliestCreated(parentless.length > 0 ? parentless : rootPeople)
}

/** Ids of people who have a parent in their own branch (root). */
function childrenInOwnBranch(people: PersonRow[], parentChildRows: ParentChildRow[]): Set<string> {
  const rootOf = new Map(people.map(p => [p.id, p.root_id]))
  const ids = new Set<string>()
  for (const pc of parentChildRows) {
    const childRoot = rootOf.get(pc.child_id)
    if (childRoot !== undefined && rootOf.get(pc.parent_id) === childRoot) ids.add(pc.child_id)
  }
  return ids
}

/** Earliest `created_at`, ties broken by id — the same answer whatever the input order. */
function earliestCreated(people: PersonRow[]): PersonRow | undefined {
  let best: PersonRow | undefined
  for (const p of people) {
    if (!best || isCreatedBefore(p, best)) best = p
  }
  return best
}

function isCreatedBefore(a: PersonRow, b: PersonRow): boolean {
  const byMs = Date.parse(a.created_at) - Date.parse(b.created_at)
  if (byMs !== 0) return byMs < 0
  // Same millisecond: Postgres timestamps (same format) still differ in
  // their microseconds, which compare correctly as text.
  if (a.created_at !== b.created_at) return a.created_at < b.created_at
  return a.id < b.id
}

/**
 * The generation `personId` is drawn at in their branch's tree (the founder
 * = 0). Used to make sure a search/navigation target is never hidden behind
 * a `maxDepth` cap.
 *
 * A child is drawn under a parent in its own branch (a mother who married
 * in has no parents there), so only those parents are followed — and with
 * more than one (both parents from the branch), the deepest one counts.
 */
export function computeDepthFromRoot(
  personId: string,
  people: PersonRow[],
  parentChildRows: ParentChildRow[],
): number {
  const rootOf = new Map(people.map(p => [p.id, p.root_id]))
  const parentsOf = new Map<string, string[]>()
  for (const pc of parentChildRows) {
    if (rootOf.get(pc.parent_id) !== rootOf.get(pc.child_id)) continue
    parentsOf.set(pc.child_id, [...(parentsOf.get(pc.child_id) ?? []), pc.parent_id])
  }
  const memo = new Map<string, number>()
  const depth = (id: string, path: Set<string>): number => {
    const known = memo.get(id)
    if (known !== undefined) return known
    let d = 0
    for (const parent of parentsOf.get(id) ?? []) {
      if (path.has(parent)) continue // a loop in bad data — stop there
      path.add(parent)
      d = Math.max(d, depth(parent, path) + 1)
      path.delete(parent)
    }
    memo.set(id, d)
    return d
  }
  return depth(personId, new Set([personId]))
}

// ── Tree building ─────────────────────────────────────────────────────────────

interface BaseContext {
  peopleById: Map<string, PersonRow>
  partnerMap: Map<string, string[]>
  childrenMap: Map<string, string[]>
  /** child id → ids of their parents in parent_child */
  parentsMap: Map<string, string[]>
  /** mother id → ids of the people whose mother_id she is */
  mothersMap: Map<string, string[]>
}

interface BuildContext extends BaseContext {
  childIdsSet: Set<string>
  /** child id → the father they're drawn under (see computeChildSides). */
  childSides: Map<string, string>
  visited: Set<string>
  maxDepth: number
  /** Saved-view rules for the top person (depth 0) only. */
  top?: { partnerFilterId: string | null; ambiguous: Set<string> }
}

function buildContext(
  people: PersonRow[],
  partnerships: PartnershipRow[],
  parentChildRows: ParentChildRow[],
): BaseContext {
  const parentsMap = new Map<string, string[]>()
  for (const pc of parentChildRows) {
    if (!parentsMap.has(pc.child_id)) parentsMap.set(pc.child_id, [])
    parentsMap.get(pc.child_id)!.push(pc.parent_id)
  }
  const mothersMap = new Map<string, string[]>()
  for (const p of people) {
    if (!p.mother_id) continue
    if (!mothersMap.has(p.mother_id)) mothersMap.set(p.mother_id, [])
    mothersMap.get(p.mother_id)!.push(p.id)
  }
  return {
    peopleById: new Map<string, PersonRow>(people.map(p => [p.id, p])),
    partnerMap: buildPartnerMap(partnerships),
    childrenMap: buildChildrenMap(parentChildRows),
    parentsMap,
    mothersMap,
  }
}

/**
 * Which children are drawn under their father, decided once per child, so
 * the side never depends on the order the tree is walked in: a child whose
 * father has his own full place in the same branch (he's drawn as someone's
 * child there, or he's the founder / the view's top person) is drawn under
 * him — never under the mother, even when she's reached first. A father with
 * no place of his own (a husband from outside, drawn beside her) isn't in
 * the map: the children stay under the couple at her node, as before.
 */
function computeChildSides(people: PersonRow[], ctx: BaseContext, childIdsSet: Set<string>, topId: string): Map<string, string> {
  const sides = new Map<string, string>()
  for (const c of people) {
    if (c.is_shortcut) continue
    const fatherId = (ctx.parentsMap.get(c.id) ?? []).find(pid => {
      const p = ctx.peopleById.get(pid)
      return !!p && pid !== c.mother_id && (p.gender === 'male' || (p.gender === null && !!c.mother_id))
    })
    const father = fatherId ? ctx.peopleById.get(fatherId) : undefined
    if (!father || father.is_shortcut || father.root_id !== c.root_id) continue
    if (childIdsSet.has(father.id) || father.id === topId) sides.set(c.id, father.id)
  }
  return sides
}

function buildTreeNode(person: PersonRow, ctx: BuildContext, depth: number): TreeNode {
  const { peopleById, partnerMap, childrenMap, childIdsSet, visited, maxDepth } = ctx
  const topRules = depth === 0 ? ctx.top : undefined
  const partnerFilterId = topRules?.partnerFilterId ?? null
  visited.add(person.id)

  // Build partner nodes (laid out horizontally, never recursed into)
  const partnerIds = (partnerMap.get(person.id) ?? [])
    .filter(pid => !partnerFilterId || pid === partnerFilterId)
  const partnerNodes: TreeNode[] = []
  for (const pid of partnerIds) {
    const p = peopleById.get(pid)
    if (!p) continue

    if (childIdsSet.has(p.id) || visited.has(p.id)) {
      // This person is someone's child (has a natural parent-child position in the tree),
      // or was already placed during this traversal.
      // Either way, they appear in their own spot — show a reference node here instead
      // of claiming them as a full partner and losing their original position.
      partnerNodes.push({ person: p, x: 0, y: 0, partners: [], children: [], isReference: true, ownerPersonId: person.id })
    } else if (p.root_id !== person.root_id && !p.is_shortcut) {
      // Real person from a different family — they will have their own full node
      // in their own root. Show a reference node here instead of duplicating.
      partnerNodes.push({ person: p, x: 0, y: 0, partners: [], children: [], isReference: true, ownerPersonId: person.id })
    } else {
      // Genuinely unplaced partner (new person, no parent, same family): place normally.
      visited.add(p.id)
      partnerNodes.push({ person: p, x: 0, y: 0, partners: [], children: [] })
    }
  }

  // Build children nodes recursively.
  // Include children of same-root partners so that a child added through
  // the mother (parent_child.parent_id = mother.id) still appears under
  // the original/father node rather than going orphaned.
  const ownChildIds = childrenMap.get(person.id) ?? []
  const partnerChildIds = partnerFilterId
    // A partner-filtered top couple: the filtered partner's children too,
    // whatever their branch — the couple filter below sorts them out.
    ? childrenMap.get(partnerFilterId) ?? []
    : partnerNodes
      .filter(pn => !pn.isReference && pn.person.root_id === person.root_id)
      .flatMap(pn => childrenMap.get(pn.person.id) ?? [])
  let allChildIds = [...new Set([...ownChildIds, ...partnerChildIds])]
  if (partnerFilterId && topRules) {
    allChildIds = allChildIds.filter(cid =>
      isChildOfCouple(cid, person.id, partnerFilterId, ctx, topRules.ambiguous))
  }

  // A child is linked to both parents, so it can be reached from either one.
  // Only draw it in its own branch (a mother who married in from another
  // family must not pull her children into her birth family's tree), and
  // only once (the visited check below runs per child, right before it is
  // built, so a sibling's subtree that already placed it wins). A saved
  // view's top person is the exception: it shows their children wherever
  // those belong.
  //
  // A child whose father has his own place in the branch is drawn under him
  // (childSides), so the mother's node leaves it out — whichever is reached
  // first. Her husband's reference card says where they are instead.
  const drawnUnderFather = (cid: string) => {
    const f = ctx.childSides.get(cid)
    return !!f && f !== person.id
  }
  const unvisitedChildren = allChildIds
    .map(cid => peopleById.get(cid))
    .filter((p): p is PersonRow =>
      !!p && !visited.has(p.id) && (!!topRules || p.root_id === person.root_id) && !drawnUnderFather(p.id))

  for (const pn of partnerNodes) {
    if (!pn.isReference) continue
    const fatherId = pn.person.id
    const kids = [...new Set([...ownChildIds, ...(ctx.mothersMap.get(person.id) ?? [])])]
      .map(cid => peopleById.get(cid))
      .filter((c): c is PersonRow => !!c && ctx.childSides.get(c.id) === fatherId && c.root_id === pn.person.root_id)
    if (kids.length) pn.childrenElsewhere = { count: kids.length, allFemale: kids.every(k => k.gender === 'female'), fatherId }
  }

  // Depth cap reached and there's real children below: stop recursing and
  // flag this node so the UI can offer a "show more generations" action
  // instead of silently dropping people from the tree.
  const truncated = unvisitedChildren.length > 0 && depth >= maxDepth

  const childNodes: TreeNode[] = []
  if (!truncated) {
    for (const p of unvisitedChildren) {
      if (visited.has(p.id)) continue
      childNodes.push(buildTreeNode(p, ctx, depth + 1))
    }
  }

  return { person, x: 0, y: 0, partners: partnerNodes, children: childNodes, truncated }
}

/**
 * Whether `childId` is a child of the couple `aId` + `bId`: linked to both
 * (through parent_child or mother_id). A child linked to only one of them,
 * with no other parent recorded at all, can't be placed in a marriage —
 * it's added to `ambiguous` and left out.
 */
function isChildOfCouple(
  childId: string,
  aId: string,
  bId: string,
  ctx: BaseContext,
  ambiguous: Set<string>,
): boolean {
  const child = ctx.peopleById.get(childId)
  const parents = new Set(ctx.parentsMap.get(childId) ?? [])
  if (child?.mother_id) parents.add(child.mother_id)
  const linkedA = parents.has(aId)
  const linkedB = parents.has(bId)
  if (linkedA && linkedB) return true
  if (parents.size === 1 && (linkedA || linkedB)) ambiguous.add(childId)
  return false
}

// ── Width computation (bottom-up) ─────────────────────────────────────────────

function computeSubtreeWidth(node: TreeNode): number {
  // Width of the couple group: person + all partners
  const coupleCount = 1 + node.partners.length
  const coupleWidth = coupleCount * NODE_WIDTH + (coupleCount - 1) * PARTNER_GAP

  if (node.children.length === 0) return coupleWidth

  // If all children are leaf nodes (no grandchildren), they stack vertically —
  // no horizontal expansion needed, just the widest child couple.
  const allChildrenAreLeaves = node.children.every(c => c.children.length === 0)
  if (allChildrenAreLeaves) {
    const maxChildCoupleWidth = Math.max(...node.children.map(c => {
      const cc = 1 + c.partners.length
      return cc * NODE_WIDTH + (cc - 1) * PARTNER_GAP
    }))
    return Math.max(coupleWidth, maxChildCoupleWidth)
  }

  // Width of all children subtrees (normal horizontal layout)
  const childrenTotalWidth = node.children.reduce((sum, child) => {
    return sum + computeSubtreeWidth(child)
  }, 0) + (node.children.length - 1) * H_GAP

  return Math.max(coupleWidth, childrenTotalWidth)
}

// ── Position assignment (top-down) ────────────────────────────────────────────

function assignPositions(node: TreeNode, x: number, y: number): void {
  const coupleCount = 1 + node.partners.length
  const coupleWidth = coupleCount * NODE_WIDTH + (coupleCount - 1) * PARTNER_GAP

  // Center the couple within the allocated subtree space so that children
  // (which may be wider than the couple) don't bleed into sibling territory.
  const subtreeW = computeSubtreeWidth(node)
  const coupleX = x + Math.max(0, subtreeW - coupleWidth) / 2

  // Place the main person
  node.x = coupleX
  node.y = y

  // Place partners immediately to the right
  let partnerX = coupleX + NODE_WIDTH + PARTNER_GAP
  for (const partner of node.partners) {
    partner.x = partnerX
    partner.y = y
    partnerX += NODE_WIDTH + PARTNER_GAP
  }

  if (node.children.length === 0) return

  const coupleMidX = coupleX + coupleWidth / 2
  const childY = y + NODE_HEIGHT + noteSpace(node) + V_GAP

  // If all children are leaf nodes, stack them vertically to reduce horizontal sprawl
  const allChildrenAreLeaves = node.children.every(c => c.children.length === 0)
  if (allChildrenAreLeaves) {
    const maxChildCoupleWidth = Math.max(...node.children.map(c => {
      const cc = 1 + c.partners.length
      return cc * NODE_WIDTH + (cc - 1) * PARTNER_GAP
    }))
    const stackLeft = coupleMidX - maxChildCoupleWidth / 2
    let stackY = childY
    for (const child of node.children) {
      assignPositions(child, stackLeft, stackY)
      // A cut-off child has the «عرض أجيال إضافية» button below it, and a
      // mother whose children are under their father has a note below her husband's card.
      stackY += NODE_HEIGHT + LEAF_V_GAP + noteSpace(child) + (child.truncated ? SHOW_MORE_GAP + SHOW_MORE_HEIGHT : 0)
    }
    return
  }

  // Normal horizontal layout for children who have their own children
  const childrenWidths = node.children.map(computeSubtreeWidth)
  const totalChildrenWidth =
    childrenWidths.reduce((a, b) => a + b, 0) +
    (node.children.length - 1) * H_GAP

  let childX = coupleMidX - totalChildrenWidth / 2

  for (let i = 0; i < node.children.length; i++) {
    assignPositions(node.children[i], childX, childY)
    childX += childrenWidths[i] + H_GAP
  }
}

// ── Flatten ───────────────────────────────────────────────────────────────────

export function flattenTree(node: TreeNode, result: TreeNode[] = []): TreeNode[] {
  result.push(node)
  for (const p of node.partners) result.push(p)
  for (const c of node.children) flattenTree(c, result)
  return result
}

// ── Edge building ─────────────────────────────────────────────────────────────

function buildEdges(nodes: TreeNode[]): Edge[] {
  const edges: Edge[] = []
  const nodeById = new Map(nodes.map(n => [n.person.id, n]))

  for (const node of nodes) {
    for (const child of node.children) {
      edges.push({
        id: `${node.person.id}->${child.person.id}`,
        fromX: node.x + NODE_WIDTH / 2,
        fromY: node.y + NODE_HEIGHT,
        toX: child.x + NODE_WIDTH / 2,
        toY: child.y,
      })
    }
  }

  return edges
}

function buildPartnershipEdges(nodes: TreeNode[]): PartnershipEdge[] {
  const edges: PartnershipEdge[] = []

  for (const node of nodes) {
    for (const partner of node.partners) {
      edges.push({
        id: `${node.person.id}--${partner.person.id}`,
        personAX: node.x + NODE_WIDTH,
        personAY: node.y + NODE_HEIGHT / 2,
        personBX: partner.x,
        personBY: partner.y + NODE_HEIGHT / 2,
      })
    }
  }

  return edges
}

// ── Helper maps ───────────────────────────────────────────────────────────────

function buildPartnerMap(partnerships: PartnershipRow[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const ps of partnerships) {
    if (!map.has(ps.person_a_id)) map.set(ps.person_a_id, [])
    if (!map.has(ps.person_b_id)) map.set(ps.person_b_id, [])
    map.get(ps.person_a_id)!.push(ps.person_b_id)
    map.get(ps.person_b_id)!.push(ps.person_a_id)
  }
  return map
}

function buildChildrenMap(parentChild: ParentChildRow[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const pc of parentChild) {
    if (!map.has(pc.parent_id)) map.set(pc.parent_id, [])
    map.get(pc.parent_id)!.push(pc.child_id)
  }
  return map
}