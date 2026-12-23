import sanitizeHtml from 'sanitize-html'
import { normalizeImageAlign, normalizeImageWidth, safeLinkUrl } from '$lib/types/content-editor'

/**
 * 크레이지로그 본문 HTML 정화 (서버 전용, 2026-10-05).
 *
 * 배경: 본문(content_blocks의 text 블록 html)은 사용자가 쓴 HTML이 그대로 저장되고 상세 화면에서 {@html}로 출력된다.
 * 글 등록 RPC는 로그인한 누구나 직접 호출할 수 있어, 에디터를 거치지 않고 스크립트가 든 글을 올리면
 * 다른 방문자(관리자 포함)의 브라우저에서 실행될 수 있었다(저장형 XSS).
 *
 * 방식: 저장값은 건드리지 않고, 글을 화면으로 내려보내는 서버 로더에서 허용 목록 기준으로 정화한다.
 *  → 기존에 저장된 글도 한 번에 보호되고, 에디터가 만드는 서식(굵게·기울임·밑줄·정렬·글자 크기·서체·목록·인용·표·링크)은 유지된다.
 * 허용 밖: 스크립트·iframe·이벤트 속성(onerror 등)·javascript: 링크·위험한 style 값은 제거한다.
 */

const ALLOWED_TAGS = [
	'p', 'div', 'span', 'br', 'hr',
	'b', 'strong', 'i', 'em', 'u', 's', 'strike',
	'h1', 'h2', 'h3', 'h4',
	'ul', 'ol', 'li', 'blockquote',
	'a',
	'table', 'thead', 'tbody', 'tr', 'th', 'td',
]

const COLOR = [/^#[0-9a-f]{3,8}$/i, /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*[\d.]+\s*)?\)$/i]
const LENGTH = /^\d{1,3}(\.\d+)?(px|em|rem|%)?$/

// 에디터(CmsContentEditor·RichContentEditor)가 만드는 서식만 허용 — 값은 정규식으로 한정(url()·expression() 등 차단)
const ALLOWED_STYLES = {
	'*': {
		'text-align': [/^(left|center|right|justify)$/],
		'font-size': [/^\d{1,3}(\.\d+)?(px|em|rem|%)$/],
		'font-family': [/^[\w\s,'"\-가-힣]+$/],
		'font-weight': [/^(normal|bold|[1-9]00)$/],
		'font-style': [/^(normal|italic)$/],
		'text-decoration': [/^(none|underline|line-through|underline line-through)$/],
		'color': COLOR,
		'background-color': COLOR,
		'background': [/^#[0-9a-f]{3,8}$/i],
		'line-height': [LENGTH],
		'padding': [/^(\d{1,3}(\.\d+)?(px|em|rem|%)?\s*){1,4}$/],
		'padding-left': [/^\d{1,2}(\.\d+)?em$/], // 새 에디터 들여쓰기(2em 단위)
		'border': [/^\d{1,2}px\s+(solid|dashed|dotted|none)\s+(#[0-9a-f]{3,8}|[a-z]+)$/i],
		'border-collapse': [/^(collapse|separate)$/],
		'width': [/^\d{1,3}(\.\d+)?(px|%)$/],
	},
}

const OPTIONS: sanitizeHtml.IOptions = {
	allowedTags: ALLOWED_TAGS,
	allowedAttributes: {
		a: ['href', 'target', 'rel'],
		th: ['colspan', 'rowspan', 'style'],
		td: ['colspan', 'rowspan', 'style'],
		table: ['style', 'class'],
		'*': ['style'],
	},
	allowedClasses: { table: ['cs-contract-table'] },
	allowedStyles: ALLOWED_STYLES,
	allowedSchemes: ['http', 'https', 'mailto', 'tel'],
	allowProtocolRelative: false,
	disallowedTagsMode: 'discard',
	// 링크는 항상 새 창 + opener 차단(사용자 링크로 인한 탭 탈취·추천 정보 노출 방지)
	transformTags: {
		a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer nofollow ugc' }),
	},
}

// ── 관리자 작성 글용 확장 정화(2026-12-01, Stephen 확정) ─────────────────────────────────────────
// 작성자가 CMS 관리자(manager 이상, canPublishRichCrazylogHtml)인 글만 이미지·배치·글자 스타일이 있는 원본 HTML 을 보여준다.
// 판정은 글을 보여줄 때 작성자의 "현재" 역할로 한다(저장값은 그대로) — 작성자가 강등되면 곧바로 위의 엄격 정화로 돌아간다.
// 여전히 막는 것: 스크립트·iframe·form·svg·style/link 태그, 이벤트 속성, class·id, javascript:·data: 주소, srcset, position·transform·z-index, url()·expression() 값.
const RICH_TAGS = [
	...ALLOWED_TAGS,
	'img', 'figure', 'figcaption', 'section', 'article', 'header', 'footer', 'main', 'aside',
	'h5', 'h6', 'small', 'sub', 'sup', 'mark', 'pre', 'code', 'dl', 'dt', 'dd', 'caption', 'colgroup', 'col', 'tfoot',
]

const BOX_LENGTH = /^(auto|0|\d{1,4}(\.\d+)?(px|%|em|rem))$/
// margin 은 음수 불가 — 음수 margin 으로 앞선 본문 위에 투명 링크 영역을 덮는 클릭 가로채기를 막는다(sp5 SEC-001)
const BOX_LENGTHS = /^((auto|0|\d{1,4}(\.\d+)?(px|%|em|rem))\s*){1,4}$/
const BORDER = /^\d{1,2}px\s+(solid|dashed|dotted|none)\s+(#[0-9a-f]{3,8}|rgba?\([\d\s,.]+\)|[a-z]+)$/i
const GRID_TRACKS = /^(?!.*(url|image-set|var|attr|env))[\w\s(),.%-]{1,200}$/i // repeat(auto-fit,minmax(260px,1fr)) 같은 값 — url·var·image-set 식별자와 콜론·따옴표·세미콜론 불가
const FLEX_VALUE = /^[\d.\s]{1,12}(px|%|em|rem)?$/

const RICH_ALLOWED_STYLES = {
	'*': {
		...ALLOWED_STYLES['*'],
		'letter-spacing': [/^-?\d{1,2}(\.\d+)?(px|em|rem)$/, /^normal$/],
		'line-height': [LENGTH, /^\d(\.\d+)?$/, /^normal$/],
		'text-indent': [BOX_LENGTH],
		'text-transform': [/^(none|uppercase|lowercase|capitalize)$/],
		'word-break': [/^(normal|keep-all|break-all|break-word)$/],
		'margin': [BOX_LENGTHS], 'margin-top': [BOX_LENGTH], 'margin-right': [BOX_LENGTH], 'margin-bottom': [BOX_LENGTH], 'margin-left': [BOX_LENGTH],
		'padding': [BOX_LENGTHS], 'padding-top': [BOX_LENGTH], 'padding-right': [BOX_LENGTH], 'padding-bottom': [BOX_LENGTH], 'padding-left': [BOX_LENGTH],
		'border': [BORDER], 'border-top': [BORDER], 'border-right': [BORDER], 'border-bottom': [BORDER], 'border-left': [BORDER],
		'border-radius': [BOX_LENGTHS],
		'width': [BOX_LENGTH], 'max-width': [BOX_LENGTH], 'min-width': [BOX_LENGTH], 'height': [BOX_LENGTH], 'max-height': [BOX_LENGTH], 'min-height': [BOX_LENGTH],
		'box-sizing': [/^(border-box|content-box)$/],
		'display': [/^(block|inline|inline-block|flex|inline-flex|grid)$/],
		'flex-direction': [/^(row|row-reverse|column|column-reverse)$/],
		'flex-wrap': [/^(nowrap|wrap|wrap-reverse)$/],
		'flex': [FLEX_VALUE], 'flex-grow': [/^\d{1,2}$/], 'flex-shrink': [/^\d{1,2}$/], 'flex-basis': [BOX_LENGTH],
		'justify-content': [/^(flex-start|flex-end|center|space-between|space-around|space-evenly|start|end|stretch)$/],
		'align-items': [/^(flex-start|flex-end|center|baseline|stretch|start|end)$/],
		'align-content': [/^(flex-start|flex-end|center|space-between|space-around|stretch|start|end)$/],
		'align-self': [/^(auto|flex-start|flex-end|center|baseline|stretch|start|end)$/],
		'gap': [BOX_LENGTHS], 'row-gap': [BOX_LENGTH], 'column-gap': [BOX_LENGTH],
		'grid-template-columns': [GRID_TRACKS], 'grid-template-rows': [GRID_TRACKS],
		'grid-column': [/^[\w\s/-]{1,30}$/], 'grid-row': [/^[\w\s/-]{1,30}$/],
		'order': [/^-?\d{1,2}$/],
		'overflow': [/^(hidden|visible)$/],
		'object-fit': [/^(cover|contain|fill|none)$/],
		'opacity': [/^(1|0?\.[5-9]\d?)$/], // 거의 투명(0.5 미만)한 덮개를 막는다
		'vertical-align': [/^(top|middle|bottom|baseline)$/],
	},
}

const RICH_OPTIONS: sanitizeHtml.IOptions = {
	...OPTIONS,
	allowedTags: RICH_TAGS,
	allowedAttributes: {
		a: ['href', 'target', 'rel'],
		img: ['src', 'alt', 'width', 'height', 'loading', 'referrerpolicy'],
		th: ['colspan', 'rowspan', 'style'],
		td: ['colspan', 'rowspan', 'style'],
		col: ['span', 'style'],
		table: ['style'],
		'*': ['style'],
	},
	allowedClasses: {},
	allowedStyles: RICH_ALLOWED_STYLES,
	// 사진은 https 만(data:·http: 불가) — 추적 픽셀 완화를 위해 추천인 정보를 보내지 않고 지연 로딩
	allowedSchemesByTag: { img: ['https'] },
	transformTags: {
		a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer nofollow ugc' }),
		img: (tagName, attribs) => {
			const out: Record<string, string> = { ...attribs, loading: 'lazy', referrerpolicy: 'no-referrer' }
			// 크기 속성은 숫자만 — 그 외 값은 지운다
			for (const k of ['width', 'height']) if (out[k] !== undefined && !/^\d{1,4}$/.test(out[k])) delete out[k]
			return { tagName, attribs: out }
		},
	},
	// 사진은 https 주소만 — 주소가 없거나 스킴 없는 상대경로(`/api/…`, `https:evil`)·허용 밖 스킴이면 사진째 지운다(같은 사이트 GET 호출 방지, sp5 L1)
	exclusiveFilter: (frame) => frame.tag === 'img' && !/^https:\/\//i.test(frame.attribs.src ?? ''),
}

/** 본문 HTML 문자열 하나를 정화한다. 문자열이 아니면 빈 문자열. */
export function sanitizeCrazylogHtml(html: unknown, opts?: { rich?: boolean }): string {
	if (typeof html !== 'string' || html === '') return ''
	return sanitizeHtml(html, opts?.rich ? RICH_OPTIONS : OPTIONS)
}

/** 사진 링크 주소가 http(s)·mailto·tel 이 아니면 지운다. 링크가 없는 사진은 그대로 */
function cleanImageLink(item: unknown): unknown {
	if (!item || typeof item !== 'object' || !('href' in item)) return item
	const { href, ...rest } = item as Record<string, unknown>
	const safe = safeLinkUrl(href)
	return safe ? { ...rest, href: safe } : rest
}

/**
 * content_blocks 배열에서 HTML을 담는 블록(text.html · html.content)만 정화하고 나머지(이미지·유튜브·구분선 등)는 그대로 둔다.
 * 원본 배열·객체는 바꾸지 않고 새 배열을 돌려준다. 배열이 아니면 그대로 반환.
 */
export function sanitizeCrazylogBlocks(blocks: unknown, opts?: { rich?: boolean }): unknown {
	if (!Array.isArray(blocks)) return blocks
	return blocks.map((block) => {
		if (!block || typeof block !== 'object') return block
		const b = block as Record<string, unknown>
		if (b.type === 'text') return { ...b, html: sanitizeCrazylogHtml(b.html, opts) }
		if (b.type === 'html') return { ...b, content: sanitizeCrazylogHtml(b.content, opts) }
		// 이미지 묶음의 폭·정렬은 화면 스타일로, 사진 링크는 <a href>로 쓰이므로 허용 범위로 한정(없으면 그대로 둠)
		const linked = Array.isArray(b.images) && b.images.some((i) => !!i && typeof i === 'object' && 'href' in i)
		if (b.type === 'image' && ('width' in b || 'align' in b || linked)) {
			const { width: _w, align: _a, ...rest } = b
			return {
				...rest,
				...(linked ? { images: (b.images as unknown[]).map(cleanImageLink) } : {}),
				...('width' in b ? { width: normalizeImageWidth(b.width) } : {}),
				...('align' in b ? { align: normalizeImageAlign(b.align) } : {}),
			}
		}
		return block
	})
}
