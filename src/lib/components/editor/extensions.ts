/**
 * 새 콘텐츠 에디터의 확장 목록.
 *  - createRichExtensions(): 문서 ↔ HTML 변환(contentBlocksTiptap.ts)과 에디터가 함께 쓰는 "스키마" 확장
 *  - createEditorOnlyExtensions(): 에디터 화면에서만 필요한 확장(플레이스홀더·끝 문단 유지)
 */
import { Extension } from '@tiptap/core'
import type { Extensions } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorView } from '@tiptap/pm/view'
import { normalizeTableHeight, normalizeImageWidth, type ImageAlign } from '$lib/types/content-editor'
import { CellSelection, TableMap } from '@tiptap/pm/tables'
import StarterKit from '@tiptap/starter-kit'
import TextAlign from '@tiptap/extension-text-align'
import { TextStyle, Color, BackgroundColor, FontFamily, FontSize } from '@tiptap/extension-text-style'
import { Table } from '@tiptap/extension-table'
import TableRow from '@tiptap/extension-table-row'
import TableHeader from '@tiptap/extension-table-header'
import TableCell from '@tiptap/extension-table-cell'
import { Placeholder } from '@tiptap/extensions'
import { ImageGroup } from './nodes/ImageGroup'
import { YoutubeEmbed } from './nodes/YoutubeEmbed'
import { LegacyHtml } from './nodes/LegacyHtml'

export const MAX_INDENT = 6

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    indent: {
      indentBlock: () => ReturnType
      outdentBlock: () => ReturnType
    }
  }
}

/** 문단·제목 들여쓰기 — padding-left: N em (서버 정화 허용 값과 동일 형식). */
const Indent = Extension.create({
  name: 'indent',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          indent: {
            default: 0,
            parseHTML: (el: HTMLElement) => {
              const m = /^(\d+(?:\.\d+)?)em$/.exec(el.style.paddingLeft || '')
              return m ? Math.min(MAX_INDENT, Math.round(parseFloat(m[1]) / 2)) : 0
            },
            renderHTML: (attrs: Record<string, unknown>) => {
              const n = Number(attrs.indent) || 0
              return n > 0 ? { style: `padding-left: ${n * 2}em` } : {}
            },
          },
        },
      },
    ]
  },
  addCommands() {
    const shift =
      (delta: number) =>
      () =>
      ({ state, tr, dispatch }: { state: import('@tiptap/pm/state').EditorState; tr: import('@tiptap/pm/state').Transaction; dispatch?: (tr: import('@tiptap/pm/state').Transaction) => void }) => {
        const { from, to } = state.selection
        let changed = false
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return true
          const cur = Number(node.attrs.indent) || 0
          const next = Math.max(0, Math.min(MAX_INDENT, cur + delta))
          if (next !== cur) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: next })
            changed = true
          }
          return false
        })
        if (changed && dispatch) dispatch(tr)
        return changed
      }
    return { indentBlock: shift(1), outdentBlock: shift(-1) }
  },
})

/** 문서 끝이 문단이 아니면(이미지·동영상 등으로 끝나면) 빈 문단을 붙여 커서를 둘 자리를 유지한다. */
const TrailingParagraph = Extension.create({
  name: 'trailingParagraph',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('trailingParagraph'),
        appendTransaction: (_trs, _old, state) => {
          const last = state.doc.lastChild
          const para = state.schema.nodes.paragraph
          if (!last || last.type === para || !para) return null
          return state.tr.insert(state.doc.content.size, para.create())
        },
      }),
    ]
  },
})

/** DOM 의 표 칸(td·th)이 문서에서 차지하는 위치(칸 노드 바로 앞). 찾지 못하면 null */
function cellPosOfDom(view: EditorView, cell: Element): number | null {
  try {
    const $p = view.state.doc.resolve(view.posAtDOM(cell, 0))
    for (let d = $p.depth; d > 0; d--) {
      const t = $p.node(d).type.name
      if (t === 'tableCell' || t === 'tableHeader') return $p.before(d)
    }
  } catch {
    return null
  }
  return null
}

const EDGE_PX = 5 // 칸 가장자리로 보는 두께
const CORNER_PX = 12 // 표 왼쪽 위 모서리로 보는 크기

type EdgeZone = 'cell' | 'table' | null

/** 마우스가 칸 경계(가장자리 EDGE_PX 안)나 표 왼쪽 위 모서리에 있는지 판정한다 */
function edgeZoneAt(view: EditorView, e: MouseEvent): { zone: EdgeZone; cell: Element | null } {
  const t = e.target
  if (!(t instanceof HTMLElement)) return { zone: null, cell: null }
  const cell = t.closest('td, th')
  if (!cell || !view.dom.contains(cell)) return { zone: null, cell: null }
  const r = cell.getBoundingClientRect()
  const table = cell.closest('table')
  if (table) {
    const tr = table.getBoundingClientRect()
    if (e.clientX - tr.left <= CORNER_PX && e.clientY - tr.top <= CORNER_PX) return { zone: 'table', cell }
  }
  const near = e.clientX - r.left <= EDGE_PX || r.right - e.clientX <= EDGE_PX || e.clientY - r.top <= EDGE_PX || r.bottom - e.clientY <= EDGE_PX
  return { zone: near ? 'cell' : null, cell }
}

/** 시작 칸에서 누른 채 다른 칸으로 움직이면 시작 칸~지금 칸을 칸 선택으로 만든다. 끝나면 onDone 호출 */
function trackCellDrag(view: EditorView, startEl: Element, startPos: number, sx: number, sy: number, onDone: () => void): void {
  let lastHover: number | null = null
  let dragged = false
  const apply = () => {
    if (lastHover === null) return
    const doc = view.state.doc
    if (startPos >= doc.content.size || lastHover >= doc.content.size) return
    view.dispatch(view.state.tr.setSelection(CellSelection.create(doc, startPos, lastHover)))
  }
  const move = (m: MouseEvent) => {
    if (!dragged && Math.hypot(m.clientX - sx, m.clientY - sy) < 5) return
    const el = document.elementFromPoint(m.clientX, m.clientY)?.closest('td, th')
    if (!el || el === startEl || !view.dom.contains(el)) return
    const pos = cellPosOfDom(view, el)
    if (pos === null || pos === lastHover) return
    dragged = true
    lastHover = pos
    apply()
  }
  const up = () => {
    window.removeEventListener('mousemove', move, true)
    window.removeEventListener('mouseup', up, true)
    onDone()
    // 누름을 뗄 때 편집기 기본 동작이 사진을 다시 선택하므로, 칸 선택을 한 틱 뒤에 다시 확정한다
    if (dragged) setTimeout(apply, 0)
  }
  window.addEventListener('mousemove', move, true)
  window.addEventListener('mouseup', up, true)
}

/**
 * 표 선택 보조(에디터 전용).
 *  ① 칸 경계·표 왼쪽 위 모서리에 마우스를 올리면 커서가 바뀌고(data-rc-edge), 누르면 그 칸(모서리는 표 전체)이 선택된다. Shift+누름은 지금 선택을 그 칸까지 넓힌다.
 *  ② 사진·동영상이 든 칸에서도 끌어서 여러 칸을 선택한다 — 칸 안 사진은 끌기(dragstart)가 먼저 일어나 칸 선택 드래그가 끊겼으므로 칸 안에서 누른 동안은 사진 끌기를 막는다.
 *     같은 칸 안에서 누르고 떼기(클릭)는 기존대로 사진 선택이다.
 */
const CellDragSelect = Extension.create({
  name: 'cellDragSelect',
  addProseMirrorPlugins() {
    let suppressDrag = false
    const setEdge = (view: EditorView, zone: EdgeZone) => {
      if (zone) view.dom.setAttribute('data-rc-edge', zone)
      else view.dom.removeAttribute('data-rc-edge')
    }
    return [
      new Plugin({
        key: new PluginKey('cellDragSelect'),
        props: {
          handleDOMEvents: {
            dragstart: (_view, ev) => {
              if (!suppressDrag) return false
              ev.preventDefault()
              return true
            },
            mousemove: (view, ev) => {
              if (!view.editable) return false
              setEdge(view, edgeZoneAt(view, ev as MouseEvent).zone)
              return false
            },
            mouseleave: (view) => {
              setEdge(view, null)
              return false
            },
            mousedown: (view, ev) => {
              const e = ev as MouseEvent
              if (e.button !== 0 || !view.editable) return false
              const { zone, cell } = edgeZoneAt(view, e)
              if (zone && cell) {
                const pos = cellPosOfDom(view, cell)
                if (pos === null) return false
                e.preventDefault()
                const doc = view.state.doc
                if (zone === 'table') {
                  const $p = doc.resolve(pos)
                  let tablePos = -1
                  let tableNode = null as null | ReturnType<typeof doc.nodeAt>
                  for (let d = $p.depth; d > 0; d--) {
                    if ($p.node(d).type.name === 'table') {
                      tablePos = $p.start(d)
                      tableNode = $p.node(d)
                      break
                    }
                  }
                  if (!tableNode || tablePos < 0) return false
                  const map = TableMap.get(tableNode)
                  view.dispatch(view.state.tr.setSelection(CellSelection.create(doc, tablePos + map.map[0], tablePos + map.map[map.map.length - 1])))
                  view.focus()
                  return true
                }
                const cur = view.state.selection
                const anchor = e.shiftKey && cur instanceof CellSelection ? cur.$anchorCell.pos : pos
                view.dispatch(view.state.tr.setSelection(CellSelection.create(doc, anchor, pos)))
                view.focus()
                if (!e.shiftKey) trackCellDrag(view, cell, pos, e.clientX, e.clientY, () => {})
                return true
              }
              if (e.shiftKey) return false
              const t = e.target
              if (!(t instanceof HTMLElement)) return false
              const startEl = t.closest('td, th')
              if (!startEl || !view.dom.contains(startEl) || !t.closest('[data-rc-image-group], [data-rc-youtube]')) return false
              const startPos = cellPosOfDom(view, startEl)
              if (startPos === null) return false
              suppressDrag = true
              trackCellDrag(view, startEl, startPos, e.clientX, e.clientY, () => {
                suppressDrag = false
              })
              return false
            },
          },
        },
      }),
    ]
  },
})

export const RICH_HEADING_LEVELS: (1 | 2 | 3)[] = [1, 2, 3]

/** 표 셀 배경색 — 안전한 색 값(#hex·rgb·rgba)만 인정한다. 저장 형식은 셀의 style="background-color: …" */
const CELL_COLOR = /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\))$/i

const cellBackground = {
  backgroundColor: {
    default: null as string | null,
    parseHTML: (el: HTMLElement): string | null => {
      const v = el.style.backgroundColor?.trim() ?? ''
      return v && CELL_COLOR.test(v) ? v : null
    },
    renderHTML: (attrs: Record<string, unknown>): Record<string, string> => {
      const v = typeof attrs.backgroundColor === 'string' ? attrs.backgroundColor : ''
      return v && CELL_COLOR.test(v) ? { style: `background-color: ${v}` } : {}
    },
  },
}

/** 표 칸 세로 정렬 — 위·가운데·아래. 저장 형식은 셀의 style="vertical-align: …" */
export type CellVAlign = 'top' | 'middle' | 'bottom'
const cellVerticalAlign = {
  verticalAlign: {
    default: null as CellVAlign | null,
    parseHTML: (el: HTMLElement): CellVAlign | null => {
      const v = el.style.verticalAlign?.trim() ?? ''
      return v === 'top' || v === 'middle' || v === 'bottom' ? v : null
    },
    renderHTML: (attrs: Record<string, unknown>): Record<string, string> => {
      const v = attrs.verticalAlign
      return v === 'top' || v === 'middle' || v === 'bottom' ? { style: `vertical-align: ${v}` } : {}
    },
  },
}

/** 표 정렬 — 사진 묶음과 같은 왼쪽·가운데·오른쪽. 표는 왼쪽이 기본(꽉 찬 폭일 때는 의미 없음) */
export function normalizeTableAlign(v: unknown): ImageAlign {
  return v === 'center' || v === 'right' ? v : 'left'
}

/** 표 폭(%)·정렬 스타일. 기본값(100%·왼쪽)이면 빈 문자열. margin 단축 속성 대신 왼·오른쪽만 써서 저장 형식을 단순하게 둔다 */
export function tableBoxStyle(width: unknown, align: unknown): string {
  const w = normalizeImageWidth(width)
  const a = normalizeTableAlign(align)
  if (w >= 100 && a === 'left') return ''
  const ml = a === 'left' ? '0' : 'auto'
  const mr = a === 'right' ? '0' : 'auto'
  return `width: ${w}%; margin-left: ${ml}; margin-right: ${mr}`
}

const RichTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: 100,
        parseHTML: (el: HTMLElement): number => {
          const m = /^(\d{1,3})%$/.exec(el.style.width?.trim() ?? '')
          return m ? normalizeImageWidth(Number(m[1])) : 100
        },
        renderHTML: (attrs: Record<string, unknown>): Record<string, string> => {
          const style = tableBoxStyle(attrs.width, attrs.align)
          return style ? { style } : {}
        },
      },
      height: {
        default: 0,
        parseHTML: (el: HTMLElement): number => {
          const m = /^(\d{1,4})px$/.exec(el.style.height?.trim() ?? '')
          return m ? normalizeTableHeight(Number(m[1])) : 0
        },
        renderHTML: (attrs: Record<string, unknown>): Record<string, string> => {
          const h = normalizeTableHeight(attrs.height)
          return h ? { style: `height: ${h}px` } : {}
        },
      },
      align: {
        default: 'left',
        rendered: false,
        parseHTML: (el: HTMLElement): ImageAlign => {
          const l = el.style.marginLeft?.trim()
          const r = el.style.marginRight?.trim()
          if (l === 'auto' && r === 'auto') return 'center'
          if (l === 'auto') return 'right'
          return 'left'
        },
      },
    }
  },
})

const RichTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellBackground, ...cellVerticalAlign }
  },
})

const RichTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellBackground, ...cellVerticalAlign }
  },
})

export function createRichExtensions(): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: RICH_HEADING_LEVELS },
      link: {
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow ugc' },
      },
    }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    TextStyle,
    Color,
    BackgroundColor,
    FontFamily,
    FontSize,
    Indent,
    RichTable.configure({ resizable: false }),
    TableRow,
    RichTableHeader,
    RichTableCell,
    ImageGroup,
    YoutubeEmbed,
    LegacyHtml,
  ]
}

/** 에디터 화면의 표 바깥 상자(.tableWrapper)에 폭·정렬을 입힌다 — 표 노드의 width·align 값을 화면에 그대로 반영 */
const TableBoxDecor = Extension.create({
  name: 'tableBoxDecor',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('tableBoxDecor'),
        props: {
          decorations(state) {
            const decos: Decoration[] = []
            state.doc.descendants((node, pos) => {
              if (node.type.name !== 'table') return true
              const h = normalizeTableHeight(node.attrs.height)
              const style = [tableBoxStyle(node.attrs.width, node.attrs.align), h ? `--rc-table-h: ${h}px` : ''].filter(Boolean).join('; ')
              if (style) decos.push(Decoration.node(pos, pos + node.nodeSize, { style }))
              return false
            })
            return decos.length ? DecorationSet.create(state.doc, decos) : null
          },
        },
      }),
    ]
  },
})

export function createEditorOnlyExtensions(placeholder: string): Extensions {
  return [Placeholder.configure({ placeholder }), TrailingParagraph, CellDragSelect, TableBoxDecor]
}
