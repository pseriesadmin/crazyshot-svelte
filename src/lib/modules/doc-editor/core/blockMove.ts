/**
 * blockMove.ts — 문서 최상위 요소(사진·표·구분선)의 위·아래 순서 바꾸기 (doc-editor core, 호스트 무관)
 */
import type { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, Selection, type EditorState, type Transaction } from '@tiptap/pm/state'

/** 이동 버튼을 붙이는 요소 — 글(문단·제목·목록)에는 붙이지 않는다 */
const MOVABLE = new Set(['image', 'table', 'horizontalRule'])

/** 겹치기 사진은 문서 순서와 무관한 자리(x·y)에 떠 있다 — 순서를 바꿔도 화면이 달라지지 않는다 */
function isOverlayImage(node: PMNode): boolean {
  return node.type.name === 'image' && node.attrs['overlay'] === true
}

export function isMovableBlock(node: PMNode): boolean {
  return MOVABLE.has(node.type.name) && !isOverlayImage(node)
}

const isEmptyLine = (node: PMNode): boolean => node.type.name === 'paragraph' && node.childCount === 0

/** index 요소가 dir(-1 위 · 1 아래)로 자리를 바꿀 상대의 순번. 옮겨도 달라질 것이 없으면 -1 */
export function moveTargetIndex(doc: PMNode, index: number, dir: -1 | 1): number {
  let target = index + dir
  while (target >= 0 && target < doc.childCount && isOverlayImage(doc.child(target))) target += dir
  if (target < 0 || target >= doc.childCount) return -1
  if (dir === 1) {
    // 뒤에 빈 줄만 있으면 그 뒤로 옮겨 봐야 달라지는 것이 없다
    let meaningful = false
    for (let i = target; i < doc.childCount; i++) {
      const node = doc.child(i)
      if (!isEmptyLine(node) && !isOverlayImage(node)) { meaningful = true; break }
    }
    if (!meaningful) return -1
  }
  return target
}

/** 최상위 pos 의 요소를 옮기는 트랜잭션. at = 옮긴 뒤 위치. 실행취소 한 번으로 돌아온다 */
export function moveBlockTransaction(state: EditorState, pos: number, dir: -1 | 1): { tr: Transaction; at: number } | null {
  const { doc } = state
  const index = doc.resolve(pos).index(0)
  const targetIndex = moveTargetIndex(doc, index, dir)
  if (targetIndex < 0) return null
  const node = doc.child(index)
  let targetPos = 0
  for (let i = 0; i < targetIndex; i++) targetPos += doc.child(i).nodeSize
  const at = dir < 0 ? targetPos : targetPos + doc.child(targetIndex).nodeSize - node.nodeSize
  const tr = state.tr.delete(pos, pos + node.nodeSize).insert(at, node)
  // 무엇이 옮겨졌는지 보이게 그 요소를 선택해 둔다(표는 첫 칸에 커서)
  tr.setSelection(node.type.name === 'table' ? Selection.near(tr.doc.resolve(at + 1)) : NodeSelection.create(tr.doc, at))
  return { tr, at }
}
