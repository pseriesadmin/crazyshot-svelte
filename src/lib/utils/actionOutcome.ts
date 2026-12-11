// 폼 액션(+page.server.ts actions) 응답 판정 — fetch 로 직접 부를 때 쓴다.
// SvelteKit 은 fail(400, …) 도 HTTP 200 + { type: 'failure' } 로 돌려준다. HTTP 상태(res.ok)만 보면 실패가 성공으로 보인다 —
// 반드시 `actionOutcome(deserialize(await res.text()))` 로 판정할 것($app/forms 의 deserialize).
import type { ActionResult } from '@sveltejs/kit'

export interface ActionOutcome {
  ok: boolean
  /** 서버가 준 안내 문구(없으면 null — 화면이 기본 문구를 쓴다) */
  error: string | null
}

function errorText(v: unknown): string | null {
  if (typeof v !== 'object' || v === null) return null
  const e = (v as { error?: unknown; message?: unknown }).error ?? (v as { message?: unknown }).message
  return typeof e === 'string' && e.trim() !== '' ? e : null
}

export function actionOutcome(result: ActionResult | null | undefined): ActionOutcome {
  if (!result) return { ok: false, error: null }
  if (result.type === 'success') {
    const data: unknown = result.data
    const refused = typeof data === 'object' && data !== null && (data as { ok?: unknown }).ok === false
    return refused ? { ok: false, error: errorText(data) } : { ok: true, error: null }
  }
  if (result.type === 'failure') return { ok: false, error: errorText(result.data) }
  if (result.type === 'error') return { ok: false, error: errorText(result.error) }
  return { ok: false, error: null }
}
