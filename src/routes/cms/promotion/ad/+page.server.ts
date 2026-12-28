import { fail, redirect } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { requireMenuAccessAction } from '$lib/server/requireMenuAccess'
import { isBadgeSvgUrl } from '$lib/utils/badgeSvgUrl'
import { safeNoticeLink } from '$lib/utils/noticeLink'
import { readDetailBanner, writeDetailBanner } from '$lib/server/productDetailBanner'
import { checkDetailBanner, type DetailBannerSettings } from '$lib/utils/productDetailBanner'
import type { BadgeCouponOption, BadgeProductName, BadgeRule, BadgeTemplate } from '$lib/types/badge'
import type { PageServerLoad, Actions } from './$types'

export type Banner = {
  id: string
  slot_key: string
  title: string | null
  sub_copy: string | null
  image_url: string
  link_url: string | null
  device_type: string
  sort_order: number
  is_active: boolean
  valid_from: string | null
  valid_until: string | null
  created_at: string
}

// 슬롯 키 목록 (참고용 — 실제 상수는 +page.svelte에서 관리)
// hero_pc | hero_mobile | mid_banner_pc | mid_banner_mobile | notice_popup(초기화면 공지배너)

export const load: PageServerLoad = async ({ parent, locals, url }) => {
  const { cmsRole } = await parent()
  if (!hasSettingsAccess(cmsRole ?? '')) {
    throw redirect(303, '/cms?notice=access_denied')
  }

  const tab = url.searchParams.get('tab') ?? 'dashboard'

  // banners 테이블은 migration #45에서 신설 — 타입 생성 전 캐스트
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = locals.supabase as unknown as any
  const { data: banners } = await db
    .from('banners')
    .select('*')
    .is('deleted_at', null)
    .order('slot_key')
    .order('sort_order')

  // 배지 탭일 때만 배지 데이터를 읽는다(배지 표는 서버 전용 — 매니저 확인을 통과한 뒤 서비스 롤로 조회)
  const badge = tab === 'badge' || tab === 'badge-settings' ? await loadBadgeData() : EMPTY_BADGE_DATA

  // 상품상세 배너는 '홍보/슬롯 현황' 탭에서만 읽는다(null = 조회 실패)
  const detailBanner = tab === 'slots' ? await readDetailBanner() : undefined

  return { tab, banners: (banners ?? []) as Banner[], badge, detailBanner }
}

/** 상품상세 배너 공통 — 권한 확인 → 현재 값 읽기 → 바꾸기 → 저장 */
async function changeDetailBanner(
  locals: App.Locals,
  change: (current: DetailBannerSettings) => DetailBannerSettings | string,
) {
  // 화면 공통 토스트는 ok === false 일 때만 오류를 띄운다 — 실패 값에는 항상 ok: false 를 넣는다
  const reject = (status: number, error: string) => fail(status, { ok: false as const, error })
  const denied = await badgeGuard(locals)
  if (denied) return reject(denied.status, String((denied.data as { error?: string }).error ?? '권한 없음'))
  const current = await readDetailBanner()
  if (!current) return reject(500, '배너 설정을 불러오지 못했어요.')
  const next = change(current)
  if (typeof next === 'string') return reject(400, next)
  if (!(await writeDetailBanner(next))) return reject(500, '저장에 실패했어요.')
  return { ok: true as const }
}

// ─── 배지 탭 ─────────────────────────────────────────────────────────────────
interface BadgeLoadData {
  rules: BadgeRule[]
  templates: BadgeTemplate[]
  coupons: BadgeCouponOption[]
  productNames: BadgeProductName[]
  /** 패널 썸네일 미리보기에 무작위로 쓸 실제 상품 대표 이미지(노출 중인 부모 상품, 실패하면 빈 배열) */
  sampleImages: string[]
}
const EMPTY_BADGE_DATA: BadgeLoadData = { rules: [], templates: [], coupons: [], productNames: [], sampleImages: [] }

async function loadBadgeData(): Promise<BadgeLoadData> {
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) return EMPTY_BADGE_DATA
  const admin = createClient(getSupabaseUrl(), key)

  // 배지목록 조회 — badge_no(#831)·template_ids(#830) 열이 아직 없는 환경(마이그레이션 미적용)에서는 있는 열만으로 다시 조회한다(fail-open: 배포 순서 사고로 화면이 비는 것 방지)
  const loadRules = async () => {
    const base = 'id, name, template_id, coupon_id, priority, valid_from, valid_until, is_active'
    for (const cols of [`${base}, template_ids, badge_no`, `${base}, template_ids`, base]) {
      const res = await admin.from('product_badges').select(cols).is('deleted_at', null).order('priority').order('created_at')
      if (!res.error) return res
    }
    return admin.from('product_badges').select(base).is('deleted_at', null).order('priority').order('created_at')
  }

  const [tpl, rul, tgt, cpn] = await Promise.all([
    admin
      .from('badge_templates')
      .select('id, kind, name, svg_url, text, bg_color, text_color, is_active')
      .is('deleted_at', null)
      .order('sort_order')
      .order('created_at'),
    loadRules(),
    admin.from('product_badge_targets').select('badge_id, target_type, product_id, category_value'),
    admin
      .from('coupons')
      .select('id, code, display_name')
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(2000),
  ])
  if (tpl.error || rul.error || tgt.error) {
    console.error('[badge] load failed', tpl.error?.message ?? rul.error?.message ?? tgt.error?.message)
    return EMPTY_BADGE_DATA
  }

  const targets = (tgt.data ?? []) as Array<{ badge_id: string; target_type: string; product_id: string | null; category_value: string | null }>
  const rules: BadgeRule[] = ((rul.data ?? []) as Array<Omit<BadgeRule, 'product_ids' | 'categories' | 'template_ids'> & { template_ids?: string[] | null }>).map((r) => ({
    ...r,
    // 배지타입 목록이 비어 있는 옛 행은 첫 번째 배지타입 한 개로 본다(DB 함수의 COALESCE 폴백과 같은 규칙)
    template_ids: r.template_ids && r.template_ids.length > 0 ? r.template_ids : [r.template_id],
    product_ids: targets.filter((t) => t.badge_id === r.id && t.target_type === 'product' && t.product_id).map((t) => t.product_id as string),
    categories: targets.filter((t) => t.badge_id === r.id && t.target_type === 'category' && t.category_value).map((t) => t.category_value as string),
  }))

  const productIds = [...new Set(rules.flatMap((r) => r.product_ids))]
  let productNames: BadgeProductName[] = []
  if (productIds.length > 0) {
    const { data: prods } = await admin.from('products').select('id, name').in('id', productIds)
    productNames = ((prods ?? []) as Array<{ id: string; name: string }>).map((p) => ({ id: p.id, name: p.name }))
  }

  const coupons: BadgeCouponOption[] = ((cpn.data ?? []) as Array<{ id: string; code: string | null; display_name: string | null }>).map((c) => ({
    id: c.id,
    label: c.display_name?.trim() || c.code || '이름 없는 쿠폰',
  }))

  // 미리보기용 샘플 이미지 — 조회 실패는 화면을 막지 않는다(빈 배열이면 패널이 기본 배경으로 그린다)
  let sampleImages: string[]
  try {
    const { data: imgRows } = await admin
      .from('products')
      .select('image_urls')
      .is('parent_product_id', null)
      .is('deleted_at', null)
      .eq('is_active', true)
      .neq('image_urls', '[]') // 이미지가 없는 상품이 많은 환경(Stage)에서도 후보가 비지 않도록 이미지 있는 상품만 읽는다
      .limit(200)
    sampleImages = ((imgRows ?? []) as Array<{ image_urls: unknown }>)
      .map((r) => (Array.isArray(r.image_urls) ? r.image_urls[0] : null))
      .filter((u): u is string => typeof u === 'string' && /^https:\/\//.test(u))
  } catch {
    sampleImages = []
  }

  return { rules, templates: (tpl.data ?? []) as BadgeTemplate[], coupons, productNames, sampleImages }
}

type RpcResult = { ok: boolean; error?: string } | null

/** 배지 폼 액션 공통 — 로그인·메뉴 권한·매니저 이상 확인. 통과하면 null */
async function badgeGuard(locals: App.Locals) {
  const denied = await requireMenuAccessAction(locals, 'promotion.ad')
  if (denied) return denied
  const { session } = await locals.safeGetSession()
  if (!session) return fail(401, { error: '인증 필요' })
  const role = await getCmsRoleForAction(locals)
  if (!hasSettingsAccess(role ?? '')) return fail(403, { error: '권한 없음' })
  return null
}

const BADGE_ERRORS: Record<string, string> = {
  ACCESS_DENIED: '권한이 없어요',
  TEMPLATE_IN_USE: '이 배지를 쓰는 노출이 있어 삭제할 수 없어요',
  TEMPLATE_NOT_FOUND: '배지를 찾을 수 없어요',
  BADGE_NOT_FOUND: '배지 노출을 찾을 수 없어요',
}

interface BadgeRpcClient {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>
}

function asBadgeRpcClient(client: unknown): BadgeRpcClient {
  if (!client || typeof (client as { rpc?: unknown }).rpc !== 'function') throw new Error('rpc client unavailable')
  return client as BadgeRpcClient
}

async function callBadgeRpc(locals: App.Locals, fn: string, args: Record<string, unknown>) {
  const db = asBadgeRpcClient(locals.supabase)
  const { data, error } = await db.rpc(fn, args)
  if (error) return fail(400, { error: '처리에 실패했어요' })
  const result = data as RpcResult
  if (!result?.ok) return fail(400, { error: BADGE_ERRORS[result?.error ?? ''] ?? result?.error ?? '처리에 실패했어요' })
  return { ok: true as const, id: (data as { id?: string }).id }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const asUuidOrNull = (v: FormDataEntryValue | null): string | null => {
  const s = String(v ?? '').trim()
  return UUID_RE.test(s) ? s : null
}
const asTimestampOrNull = (v: FormDataEntryValue | null): string | null => {
  const s = String(v ?? '').trim()
  return s !== '' && !Number.isNaN(Date.parse(s)) ? s : null
}

export const actions: Actions = {
  saveBadgeTemplate: async ({ request, locals }) => {
    const denied = await badgeGuard(locals)
    if (denied) return denied
    const f = await request.formData()
    const svgUrl = String(f.get('svg_url') ?? '').trim()
    // 이미지형이면 배지 버킷에 업로드된 SVG 주소만 허용(외부 주소 삽입 차단 — DB 함수도 같은 규칙)
    if (String(f.get('kind') ?? '') === 'image' && !isBadgeSvgUrl(svgUrl)) {
      return fail(400, { error: 'SVG 이미지는 가져오기로만 등록할 수 있어요' })
    }
    return callBadgeRpc(locals, 'cms_save_badge_template', {
      p_id: asUuidOrNull(f.get('id')),
      p_kind: String(f.get('kind') ?? ''),
      p_name: String(f.get('name') ?? ''),
      p_svg_url: String(f.get('svg_url') ?? '') || null,
      p_text: String(f.get('text') ?? '') || null,
      p_bg_color: String(f.get('bg_color') ?? '') || null,
      p_text_color: String(f.get('text_color') ?? '#FFFFFF'),
      p_is_active: String(f.get('is_active') ?? 'true') !== 'false',
    })
  },

  deleteBadgeTemplate: async ({ request, locals }) => {
    const denied = await badgeGuard(locals)
    if (denied) return denied
    const id = asUuidOrNull((await request.formData()).get('id'))
    if (!id) return fail(400, { error: '잘못된 요청이에요' })
    return callBadgeRpc(locals, 'cms_delete_badge_template', { p_id: id })
  },

  saveProductBadge: async ({ request, locals }) => {
    const denied = await badgeGuard(locals)
    if (denied) return denied
    const f = await request.formData()
    const name = String(f.get('name') ?? '').trim()
    if (name === '' || name.length > 40) return fail(400, { error: '명칭은 1~40자로 입력해 주세요' })
    // 선택한 순서를 유지하며 중복만 제거(배지 개수 상한 없음)
    const templateIds = [...new Set(f.getAll('template_ids').map((v) => asUuidOrNull(v)).filter((v): v is string => v !== null))]
    if (templateIds.length === 0) return fail(400, { error: '배지 템플릿을 선택해 주세요' })
    const productIds = f.getAll('product_ids').map((v) => asUuidOrNull(v)).filter((v): v is string => v !== null)
    const categories = f.getAll('categories').map((v) => String(v).trim()).filter((v) => v !== '')
    return callBadgeRpc(locals, 'cms_save_product_badge', {
      p_id: asUuidOrNull(f.get('id')),
      p_name: name,
      p_template_ids: templateIds,
      p_coupon_id: asUuidOrNull(f.get('coupon_id')),
      p_valid_from: asTimestampOrNull(f.get('valid_from')),
      p_valid_until: asTimestampOrNull(f.get('valid_until')),
      p_is_active: String(f.get('is_active') ?? 'true') !== 'false',
      p_product_ids: productIds,
      p_categories: categories,
    })
  },

  toggleProductBadge: async ({ request, locals }) => {
    const denied = await badgeGuard(locals)
    if (denied) return denied
    const id = asUuidOrNull((await request.formData()).get('id'))
    if (!id) return fail(400, { error: '잘못된 요청이에요' })
    return callBadgeRpc(locals, 'cms_toggle_product_badge', { p_id: id })
  },

  deleteProductBadge: async ({ request, locals }) => {
    const denied = await badgeGuard(locals)
    if (denied) return denied
    const id = asUuidOrNull((await request.formData()).get('id'))
    if (!id) return fail(400, { error: '잘못된 요청이에요' })
    return callBadgeRpc(locals, 'cms_delete_product_badge', { p_id: id })
  },

  reorderProductBadges: async ({ request, locals }) => {
    const denied = await badgeGuard(locals)
    if (denied) return denied
    const ids = (await request.formData()).getAll('ids').map((v) => asUuidOrNull(v)).filter((v): v is string => v !== null)
    if (ids.length === 0) return fail(400, { error: '잘못된 요청이에요' })
    return callBadgeRpc(locals, 'cms_reorder_product_badges', { p_ids: ids })
  },

  reorderBadgeTemplates: async ({ request, locals }) => {
    const denied = await badgeGuard(locals)
    if (denied) return denied
    const ids = (await request.formData()).getAll('ids').map((v) => asUuidOrNull(v)).filter((v): v is string => v !== null)
    if (ids.length === 0) return fail(400, { error: '잘못된 요청이에요' })
    return callBadgeRpc(locals, 'cms_reorder_badge_templates', { p_ids: ids })
  },

  saveDetailBanner: async ({ request, locals }) => {
    const f = await request.formData()
    const id = String(f.get('id') ?? '').trim()
    return changeDetailBanner(locals, (current) => {
      const old = current.items.find((b) => b.id === id)
      if (id && !old) return '수정할 배너를 찾을 수 없어요.'
      const checked = checkDetailBanner({
        id: id || crypto.randomUUID(),
        is_active: old?.is_active ?? true,
        ...Object.fromEntries(['name', 'type', 'image_url', 'image_url_mobile', 'text', 'text_color', 'bg_color', 'icon_url', 'icon_position', 'link_type', 'link', 'new_tab'].map((k) => [k, String(f.get(k) ?? '')])),
      })
      if (!checked.ok) return checked.error
      const items = old ? current.items.map((b) => (b.id === id ? checked.banner : b)) : [...current.items, checked.banner]
      return { mode: f.get('mode') === 'fixed' ? 'fixed' : 'random', items }
    })
  },

  toggleDetailBanner: async ({ request, locals }) => {
    const id = String((await request.formData()).get('id') ?? '')
    return changeDetailBanner(locals, (current) => ({
      ...current,
      items: current.items.map((b) => (b.id === id ? { ...b, is_active: !b.is_active } : b)),
    }))
  },

  deleteDetailBanner: async ({ request, locals }) => {
    const id = String((await request.formData()).get('id') ?? '')
    const result = await changeDetailBanner(locals, (current) => ({ ...current, items: current.items.filter((b) => b.id !== id) }))
    // deleted: CmsDeleteButton 이 성공 안내를 직접 띄운다
    return 'ok' in result ? { ...result, deleted: true } : result
  },

  reorderDetailBanner: async ({ request, locals }) => {
    const ids = (await request.formData()).getAll('ids').map(String)
    return changeDetailBanner(locals, (current) => {
      const rank = (id: string): number => (ids.includes(id) ? ids.indexOf(id) : ids.length)
      return { ...current, items: [...current.items].sort((a, b) => rank(a.id) - rank(b.id)) }
    })
  },

  createBanner: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return { ok: false, error: '인증 필요' }
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return { ok: false, error: '권한 없음' }
    const form = await request.formData()
    const slot_key    = String(form.get('slot_key') ?? '')
    const title       = String(form.get('title') ?? '').trim() || null
    const image_url   = String(form.get('image_url') ?? '').trim()
    const link_url    = String(form.get('link_url') ?? '').trim() || null
    const device_type = String(form.get('device_type') ?? 'all')
    const sort_order  = Number(form.get('sort_order') ?? 0)
    const valid_from  = String(form.get('valid_from') ?? '') || null
    const valid_until = String(form.get('valid_until') ?? '') || null

    if (!slot_key || !image_url) return { ok: false, error: '슬롯과 이미지 URL은 필수입니다.' }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = locals.supabase as unknown as any
    const { data, error } = await db.rpc('cms_create_banner', {
      p_slot_key: slot_key,
      p_title: title,
      p_image_url: image_url,
      p_link_url: link_url,
      p_device_type: device_type,
      p_sort_order: sort_order,
      p_valid_from: valid_from,
      p_valid_until: valid_until,
    })

    if (error) return { ok: false, error: error.message }
    const result = data as { ok: boolean; error?: string } | null
    if (!result?.ok) return { ok: false, error: result?.error ?? '생성 실패' }
    return { ok: true }
  },

  // 초기화면 공지배너 — 기존 배너 표(제목=헤더 타이틀, 이미지=헤더 이미지, 보조문구=본문, 링크)를 그대로 사용한다(새 DB 변경 없음)
  createNoticeBanner: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return { ok: false, error: '인증 필요' }
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return { ok: false, error: '권한 없음' }
    const form = await request.formData()
    const title      = String(form.get('title') ?? '').trim()
    const sub_copy   = String(form.get('sub_copy') ?? '').trim()
    const image_url  = String(form.get('image_url') ?? '').trim()
    const link_raw   = String(form.get('link_url') ?? '').trim()
    const visible    = String(form.get('visible') ?? 'on') !== 'off'
    const valid_from  = String(form.get('valid_from') ?? '') || null
    const valid_until = String(form.get('valid_until') ?? '') || null

    if (!title && !sub_copy && !image_url) return { ok: false, error: '헤더 타이틀, 헤더 이미지, 본문 중 하나 이상은 입력해 주세요.' }
    if (Array.from(title).length > 10) return { ok: false, error: '헤더 타이틀은 10자 이하로 입력해 주세요.' }
    if (Array.from(sub_copy).length > 50) return { ok: false, error: '본문은 50자 이하로 입력해 주세요.' }
    // 링크는 사이트 내부 경로 또는 https 주소만 — 팝업 이동 직전에도 같은 함수(safeNoticeLink)로 한 번 더 검사한다
    const link_url = link_raw ? safeNoticeLink(link_raw) : null
    if (link_raw && !link_url) return { ok: false, error: '링크는 / 로 시작하는 사이트 주소 또는 https:// 주소만 등록할 수 있어요.' }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = locals.supabase as unknown as any
    const { data, error } = await db.rpc('cms_create_banner', {
      p_slot_key: 'notice_popup',
      p_title: title || null,
      p_sub_copy: sub_copy || null,
      p_image_url: image_url, // 이미지 없이도 등록 가능(빈 값 허용)
      p_link_url: link_url,
      p_device_type: 'all',
      p_sort_order: 0,
      p_valid_from: valid_from,
      p_valid_until: valid_until,
    })
    if (error) return { ok: false, error: error.message }
    const result = data as { ok: boolean; id?: string; error?: string } | null
    if (!result?.ok) return { ok: false, error: result?.error ?? '생성 실패' }

    // 새 배너는 기본이 '노출' — '비노출'을 골랐으면 바로 숨김 처리
    if (!visible && result.id) {
      const t = await db.rpc('cms_toggle_banner', { p_id: result.id })
      if (t.error) return { ok: false, error: '등록은 됐지만 비노출 설정에 실패했어요. 전체 목록에서 숨겨 주세요.' }
    }
    return { ok: true }
  },

  toggleBanner: async ({ request, locals }) => {
    const { session: sess2 } = await locals.safeGetSession()
    if (!sess2) return { ok: false, error: '인증 필요' }
    const cmsRole2 = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole2 ?? '')) return { ok: false, error: '권한 없음' }
    const form = await request.formData()
    const id = String(form.get('id'))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = locals.supabase as unknown as any
    const { data, error } = await db.rpc('cms_toggle_banner', { p_id: id })

    if (error) return { ok: false, error: error.message }
    const result = data as { ok: boolean; error?: string } | null
    if (!result?.ok) return { ok: false, error: result?.error ?? '처리 실패' }
    return { ok: true }
  },

  // 등록된 배너 수정 — 기존 수정 함수(cms_update_banner)를 사용한다(새 DB 변경 없음). 슬롯·기기 타입·노출 여부는 이 함수로 바뀌지 않는다(노출은 숨김/노출 버튼).
  updateBanner: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const form = await request.formData()
    const id = String(form.get('id') ?? '').trim()
    if (!id) return fail(400, { error: '수정할 배너를 찾을 수 없어요.' })
    const title       = String(form.get('title') ?? '').trim()
    const sub_copy    = String(form.get('sub_copy') ?? '').trim()
    const image_url   = String(form.get('image_url') ?? '').trim()
    const link_raw    = String(form.get('link_url') ?? '').trim()
    const sort_order  = Number(form.get('sort_order') ?? 0)
    const valid_from  = String(form.get('valid_from') ?? '') || null
    const valid_until = String(form.get('valid_until') ?? '') || null

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = locals.supabase as unknown as any
    // 링크·이미지 규칙이 슬롯마다 달라 저장된 슬롯을 서버에서 직접 확인한다(화면이 보낸 값은 믿지 않는다)
    const { data: row } = await db.from('banners').select('slot_key, sub_copy').eq('id', id).maybeSingle()
    const stored = row as { slot_key?: string; sub_copy?: string | null } | null
    const slot = stored?.slot_key
    if (!slot) return fail(400, { error: '수정할 배너를 찾을 수 없어요.' })

    let link_url: string | null
    if (slot === 'notice_popup') {
      if (!title && !sub_copy && !image_url) return fail(400, { error: '헤더 타이틀, 헤더 이미지, 본문 중 하나 이상은 입력해 주세요.' })
      if (Array.from(title).length > 10) return fail(400, { error: '헤더 타이틀은 10자 이하로 입력해 주세요.' })
      if (Array.from(sub_copy).length > 50) return fail(400, { error: '본문은 50자 이하로 입력해 주세요.' })
      link_url = link_raw ? safeNoticeLink(link_raw) : null
      if (link_raw && !link_url) return fail(400, { error: '링크는 / 로 시작하는 사이트 주소 또는 https:// 주소만 등록할 수 있어요.' })
    } else {
      if (!image_url) return fail(400, { error: '이미지 URL은 필수입니다.' })
      // 히어로 등 기존 슬롯은 예전 등록분(http 포함) 호환 — 내부 경로 또는 http(s) 주소만, 제어문자·공백·백슬래시·'//' 는 거절
      // eslint-disable-next-line no-control-regex -- 제어문자 포함 링크를 걸러내기 위한 의도된 검사
      const hasBadChar = /[\u0000-\u001f\u007f-\u009f\\]/.test(link_raw)
      if (link_raw && !(/^(\/(?![/\\])|https?:\/\/)\S*$/i.test(link_raw) && !hasBadChar)) {
        return fail(400, { error: '링크는 / 로 시작하는 사이트 주소 또는 http(s):// 주소만 등록할 수 있어요.' })
      }
      link_url = link_raw || null
    }

    const { data, error } = await db.rpc('cms_update_banner', {
      p_id: id,
      p_title: title || null,
      // 공지가 아닌 슬롯은 화면에 보조문구 입력란이 없으므로 저장돼 있던 값을 그대로 유지한다(수정 함수가 무조건 덮어쓰기 때문)
      p_sub_copy: slot === 'notice_popup' ? (sub_copy || null) : (stored?.sub_copy ?? null),
      p_image_url: image_url,
      p_link_url: link_url,
      p_sort_order: Number.isFinite(sort_order) ? Math.min(Math.max(Math.trunc(sort_order), 0), 9999) : 0,
      p_valid_from: valid_from,
      p_valid_until: valid_until,
    })
    if (error) return fail(500, { error: error.message })
    const result = data as { ok: boolean; error?: string } | null
    if (!result?.ok) return fail(400, { error: result?.error ?? '수정 실패' })
    return { ok: true }
  },

  deleteBanner: async ({ request, locals }) => {
    const { session: sess3 } = await locals.safeGetSession()
    if (!sess3) return fail(401, { error: '인증 필요' })
    const cmsRole3 = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole3 ?? '')) return fail(403, { error: '권한 없음' })
    const form = await request.formData()
    const id = String(form.get('id'))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = locals.supabase as unknown as any
    const { data, error } = await db.rpc('cms_delete_banner', { p_id: id })

    if (error) return fail(500, { error: error.message })
    const result = data as { ok: boolean; error?: string } | null
    if (!result?.ok) return fail(400, { error: result?.error ?? '삭제 실패' })
    // deleted: 삭제 안전 토스트(CmsDeleteButton)가 성공 안내를 직접 띄우므로 화면 공통 토스트와 겹치지 않게 표시
    return { ok: true, deleted: true }
  },
}
