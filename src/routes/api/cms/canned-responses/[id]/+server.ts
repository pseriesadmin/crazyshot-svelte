// /api/cms/canned-responses/[id] — 단건 수정 / 삭제
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { isValidCtaUrl } from '$lib/utils/ctaUrl'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { json } from '@sveltejs/kit'
import { GUEST_REPLY_FLAGS } from '$lib/utils/guestReplyFlags'
import type { RequestHandler } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { normalizeKeywords } from '$lib/server/normalizeKeywords'
import { isAssignableCategory, loadCannedCategories } from '$lib/server/cannedCategories'
import { VALID_HELP_CATEGORIES } from '$lib/constants/helpCategories'
import { resolveCannedBlocks, CANNED_CONTENT_MAX, CANNED_CONTENT_TOO_LONG } from '$lib/server/cannedContentBlocks'

// PATCH /api/cms/canned-responses/[id] — 수정
export const PATCH: RequestHandler = async ({ locals, request, params }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.qna')
  if (denied) return denied
  const cmsRole = await getCmsRoleForAction(locals)
  if (!cmsRole) return json({ error: '권한 없음' }, { status: 401 })

  const id = params.id
  const body = await request.json() as Record<string, unknown>

  const updates: Record<string, unknown> = {}
  if (typeof body.title === 'string')    updates.title    = body.title.trim()
  if (typeof body.content === 'string')  updates.content  = body.content.trim()
  // 서식 본문(공통 문서 편집기) — 있으면 content는 그 텍스트 파생값으로 대체, null/빈 배열이면 서식 해제
  const resolvedBlocks = resolveCannedBlocks(body.content_blocks)
  if (!resolvedBlocks.ok) return json({ error: resolvedBlocks.error }, { status: 400 })
  if (!('unchanged' in resolvedBlocks)) {
    updates.content_blocks = resolvedBlocks.blocks
    if (resolvedBlocks.content) updates.content = resolvedBlocks.content
  } else if (typeof body.content === 'string') {
    // 서식 본문 없이 글자만 수정하는 요청 — 남아 있는 서식 본문이 새 글자와 어긋나지 않게 해제한다
    updates.content_blocks = null
  }
  if (typeof updates.content === 'string' && updates.content.length > CANNED_CONTENT_MAX) {
    return json({ error: CANNED_CONTENT_TOO_LONG }, { status: 400 })
  }
  if ('category' in body)               updates.category  = body.category ?? null
  if ('help_category' in body)          updates.help_category = body.help_category ?? null
  if ('shortcut' in body) {
    const s = typeof body.shortcut === 'string' ? body.shortcut.trim() : null
    updates.shortcut = s || null
  }
  if ('match_keywords' in body) updates.match_keywords = normalizeKeywords(body.match_keywords)
  if ('image_url' in body) {
    updates.image_url = typeof body.image_url === 'string' ? body.image_url.trim() || null : null
  }
  if ('cta_label' in body) {
    updates.cta_label = typeof body.cta_label === 'string' ? body.cta_label.trim() || null : null
  }
  if ('cta_url' in body) {
    updates.cta_url = typeof body.cta_url === 'string' ? body.cta_url.trim() || null : null
    if (updates.cta_url && !isValidCtaUrl(updates.cta_url as string)) {
      return json({ error: '버튼 링크는 http(s):// 또는 /로 시작해야 합니다.' }, { status: 400 })
    }
  }

  if (Object.keys(updates).length === 0) {
    return json({ error: '변경할 내용이 없습니다.' }, { status: 400 })
  }

  // Migration #617: 관리자가 이 패널에서 저장(PATCH)하는 행위 자체가 "검토 완료"이므로
  // CSV 일괄등록(bulk-import) 등으로 pending_review=true였던 항목도 저장 즉시 해제한다.
  updates.pending_review = false

  if (updates.category && !isAssignableCategory(updates.category as string, await loadCannedCategories(createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)))) {
    return json({ error: '올바르지 않은 카테고리입니다.' }, { status: 400 })
  }

  if ('help_category' in updates) {
    if (!updates.help_category) return json({ error: '도움말 분류를 선택해주세요.' }, { status: 400 })
    if (!VALID_HELP_CATEGORIES.includes(updates.help_category as string)) {
      return json({ error: '올바르지 않은 도움말 분류입니다.' }, { status: 400 })
    }
  }

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  const { data, error } = await admin
    .from('canned_responses')
    .update(updates)
    .eq('id', id)
    .select('id, title, content, category, help_category, shortcut, match_keywords, usage_count, created_at, image_url, cta_label, cta_url, pending_review, content_blocks, guest_first_reply, guest_off_hours_reply')
    .single()

  if (error) {
    if (error.code === '23505') {
      return json({ error: '이미 사용 중인 단축키입니다.' }, { status: 409 })
    }
    return json({ error: error.message }, { status: 500 })
  }

  // 우선 자동 발송 지정(조건마다 단독 1개) — 값이 실제로 바뀔 때만 DB 함수로 교체
  const flags: Record<string, boolean> = {}
  for (const { field, rpc, label } of GUEST_REPLY_FLAGS) {
    const wanted = body[field]
    if (typeof wanted !== 'boolean' || wanted === (data as Partial<Record<typeof field, boolean>>)[field]) continue
    const { error: flagErr } = await admin.rpc(rpc, { p_id: id, p_on: wanted })
    if (flagErr) return json({ error: `답변은 저장했지만 ${label} 지정에 실패했습니다.` }, { status: 500 })
    flags[field] = wanted
  }

  return json({ ...(data as Record<string, unknown>), ...flags })
}

// DELETE /api/cms/canned-responses/[id] — 삭제
export const DELETE: RequestHandler = async ({ locals, params }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.qna')
  if (denied) return denied
  const cmsRole = await getCmsRoleForAction(locals)
  if (!cmsRole) return json({ error: '권한 없음' }, { status: 401 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  const { error } = await admin
    .from('canned_responses')
    .delete()
    .eq('id', params.id)

  if (error) return json({ error: error.message }, { status: 500 })

  return new Response(null, { status: 204 })
}
