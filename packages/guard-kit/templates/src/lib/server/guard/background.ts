// guard/background.ts — 응답을 돌려준 뒤에도 작업(경보 발송)을 끝까지 실행한다. 호스트 의존 없음(guard-kit 템플릿).
//
// Vercel 은 응답 뒤 함수를 멈추므로 요청 컨텍스트의 waitUntil 로 작업이 끝날 때까지 살려 둔다
// (@vercel/functions 의 waitUntil 과 같은 공개 심볼을 직접 읽는다 — 의존 패키지 추가 없음).
// Vercel 인데 waitUntil 을 찾지 못하면 시작하지 않고 false 를 돌려준다 — 부른 쪽이 직접 await 하도록(중간에 끊기는 것보다 안전).

const REQUEST_CONTEXT = Symbol.for('@vercel/request-context')

type WaitUntil = (promise: Promise<unknown>) => void

function getWaitUntil(): WaitUntil | null {
  const holder = (globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: WaitUntil } | undefined } | undefined>)[REQUEST_CONTEXT]
  const ctx = holder?.get?.()
  return typeof ctx?.waitUntil === 'function' ? ctx.waitUntil.bind(ctx) : null
}

/**
 * 백그라운드로 실행을 시작했으면 true, 끝까지 실행을 보장할 수 없어 시작하지 않았으면 false.
 * 작업 실패는 삼켜 로그만 남긴다(요청 처리에 영향 없음).
 */
export function runInBackground(task: () => Promise<unknown>): boolean {
  const run = (): Promise<unknown> =>
    task().catch((e: unknown) => console.error('[guard] 백그라운드 작업 실패(무시):', e instanceof Error ? e.message : 'unknown'))
  const waitUntil = getWaitUntil()
  if (waitUntil) {
    waitUntil(run())
    return true
  }
  if (process.env.VERCEL) return false // 서버리스에서 응답 뒤 멈출 수 있는 방식은 쓰지 않는다
  void run() // 로컬·장기 실행 서버는 그냥 돌려도 된다
  return true
}
