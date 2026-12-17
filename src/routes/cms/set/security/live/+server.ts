// /cms/set/security/live — 보안 관제 화면의 블록별 자동 갱신용 읽기 전용 조회 (Migration 없음)
// 열람 권한은 화면과 같다(설정 메뉴 = manager 이상). 쓰기·차단·설정 변경은 없다.
import { json } from '@sveltejs/kit'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { _LIVE_BLOCKS, _loadLiveBlock } from '../+page.server'
import type { RequestHandler } from './$types'

const NO_STORE = { 'cache-control': 'no-store' }

export const GET: RequestHandler = async ({ url, locals }) => {
  if (!hasSettingsAccess((await getCmsRoleForAction(locals)) ?? '')) return json({ error: '권한이 없습니다.' }, { status: 403, headers: NO_STORE })
  const block = _LIVE_BLOCKS.find((b) => b === url.searchParams.get('block'))
  if (!block) return json({ error: '잘못된 요청입니다.' }, { status: 400, headers: NO_STORE })
  const payload = await _loadLiveBlock(block, url)
  if (!payload) return new Response(null, { status: 204, headers: NO_STORE })
  return json(payload, { headers: NO_STORE })
}
