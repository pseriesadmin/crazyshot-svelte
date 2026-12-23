// guard/learner/run.ts — 매일 1회: 탐지 기록 요약 → 징후별 비중 학습(그림자) → 행동 판별 범위 학습 → 대응 단계 조정(차단 단계는 승인 요청만) → 오래된 학습 자료 정리
// 보관: 방문 요약 14일 · 탐지 기록 요약 90일 · 학습 결과 180일 · 필터 칩 성적 30일. 어느 단계가 실패해도 차단·탐지에는 영향이 없다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { summarizeEvents, trainSignatureModel, type TrainOptions } from './eventLearning'
import { evaluateBehavior, trainBehaviorModel, type BehaviorTrainOptions } from './behavior'
import { cleanupChips } from '../chipStore'
import { fetchNormalMarks } from '../controls'
import { decideResponse, type ReadinessPolicy, type ResponseMode } from './response'
import { cleanupLearning, fetchBlocksSince, fetchDailyRows, fetchEventsSince, fetchLatestBehavior, fetchLatestModel, fetchLearningSettings, fetchVisitRows, VISIT_ROWS_MAX, saveBehavior, saveModel, setResponseMode, upsertDailyRows } from './store'

export const LEARN_RETENTION = { visitDays: 14, dailyDays: 90, modelDays: 180, chipDays: 30 } as const
/** 탐지 기록이 남아 있는 기간 — 이 안의 날짜는 매번 다시 요약해 정답(차단 유지·해제)을 최신으로 맞춘다 */
const EVENT_DAYS = 14

export interface DailyLearningResult {
  ran: boolean
  /** 돌지 않은 이유 */
  skipped?: 'off' | 'no_hash_key' | 'not_ready'
  events?: number
  summarized?: number
  status?: 'trained' | 'skipped'
  reason?: string
  stats?: Record<string, number>
  cleaned?: number
  /** 행동 판별 학습 결과 — 'not_ready' 는 DB 준비 전(#927 미적용)·조회 실패 */
  behavior?: 'trained' | 'skipped' | 'not_ready'
  /** 오늘 정해진 대응 단계와 그 이유 */
  mode?: ResponseMode
  modeReason?: string
  /** 이번 실행에서 차단 단계 승인 요청을 새로 세웠는가 */
  blockRequested?: boolean
}

export interface DailyLearningDeps {
  /** 접속지 → 해시. 없으면(열쇠 미설정) 학습하지 않는다 */
  hash: ((ip: string) => string) | null
  now?: () => number
  train?: TrainOptions
  behavior?: BehaviorTrainOptions
  readiness?: ReadinessPolicy
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export async function runDailyLearning(admin: SupabaseClient, deps: DailyLearningDeps): Promise<DailyLearningResult> {
  const now = (deps.now ?? Date.now)()
  // 스위치 표를 읽지 못하면(DB 준비 전 — 코드가 먼저 배포된 경우 포함) 조용히 건너뛴다
  let settings: Awaited<ReturnType<typeof fetchLearningSettings>>
  try {
    settings = await fetchLearningSettings(admin)
  } catch {
    return { ran: false, skipped: 'not_ready' }
  }
  // 스위치가 꺼져 있어도 정리는 한다(끈 뒤에 자료가 무기한 남지 않게)
  const cleaned = await cleanupLearning(admin, LEARN_RETENTION.visitDays, LEARN_RETENTION.dailyDays, LEARN_RETENTION.modelDays)
  // 필터 칩 성적 정리 — 칩 저장소가 아직 없으면(#935 전) 조용히 건너뛴다
  await cleanupChips(admin, LEARN_RETENTION.chipDays).catch(() => 0)
  if (!settings.learn) return { ran: false, skipped: 'off', cleaned }
  if (!deps.hash) return { ran: false, skipped: 'no_hash_key', cleaned }

  // 날짜(UTC) 시작에 맞춘다 — 하루 중간부터 읽으면 가장 오래된 날짜의 요약이 일부 시간대 값으로 덮인다
  const since = `${dayOf(now - EVENT_DAYS * 86_400_000)}T00:00:00.000Z`
  const today = dayOf(now)
  // 오늘 이전에 배운 것을 기준으로 삼는다 — 같은 날 다시 돌려도 하루 변화 폭이 넓어지지 않게
  const prev = await fetchLatestModel(admin, today)
  const [events, blocks] = await Promise.all([fetchEventsSince(admin, since), fetchBlocksSince(admin, new Date(now - 30 * 86_400_000).toISOString())])
  // 관리자가 '정상으로 표시'한 접속지는 그 시각에 '차단을 직접 푼 것'과 같은 정답(정상)으로 반영한다 — 그 뒤에 다시 차단됐으면 차단이 우선한다.
  // 표시를 읽지 못하면(#928 전 DB 포함) 표시 없이 배운다
  const marks = await fetchNormalMarks(admin, new Date(now - 30 * 86_400_000).toISOString()).catch(() => [])
  for (const m of marks) blocks.set(m.ip, [...(blocks.get(m.ip) ?? []), { ip: m.ip, blockedAt: m.at, releasedBy: 'marked_normal' }])
  const daily = summarizeEvents(events, blocks, deps.hash, prev)
  await upsertDailyRows(admin, daily)

  const rows = await fetchDailyRows(admin, dayOf(now - LEARN_RETENTION.dailyDays * 86_400_000))
  const result = trainSignatureModel(rows, prev, deps.train)
  await saveModel(admin, today, result)
  const out: DailyLearningResult = { ran: true, events: events.length, summarized: daily.length, status: result.status, reason: result.reason, stats: result.stats, cleaned }

  // 행동 판별(평소 범위) 학습 → 잘못 볼 비율 측정 → 대응 단계 조정. 여기서 실패해도 위의 징후 학습 결과는 그대로 남는다
  try {
    const before = await fetchLatestBehavior(admin, today)
    const visits = await fetchVisitRows(admin, since)
    const trained = trainBehaviorModel(visits, before?.model ?? null, deps.behavior)
    const live = trained.model ?? before?.model ?? null
    const ageDays = trained.model ? 0 : before ? Math.round((Date.parse(`${today}T00:00:00.000Z`) - Date.parse(`${before.day}T00:00:00.000Z`)) / 86_400_000) : null
    const evaluation = evaluateBehavior(live, visits)
    const decision = decideResponse({
      respond: settings.respond, mode: settings.mode, modeChangedAt: settings.modeChangedAt ? Date.parse(settings.modeChangedAt) : null, modeReason: settings.modeReason,
      now, model: live, modelAgeDays: ageDays, evaluation,
    }, deps.readiness)
    await saveBehavior(admin, today, trained, { evaluation, decision, was: settings.mode, stats: trained.stats, reason: trained.reason ?? null, truncated: visits.length >= VISIT_ROWS_MAX })
    out.behavior = trained.status
    out.modeReason = decision.reason
    // 차단 단계는 여기서 올리지 않는다 — 유지(block → block)일 때는 건드리지 않고, 그 밖에는 관찰만·속도 제한만 정한다(바뀔 때만 실제로 고쳐진다)
    out.mode = decision.mode === 'block' ? 'block' : await setResponseMode(admin, { mode: decision.mode, reason: decision.reason })
    if (decision.requestBlock && !settings.blockRequestedAt) {
      await setResponseMode(admin, { mode: 'soft', requestBlock: true })
      out.blockRequested = true
    }
  } catch (err) {
    console.error('[guard] 행동 판별 학습 건너뜀:', err instanceof Error ? err.message : 'unknown')
    out.behavior = 'not_ready'
  }
  return out
}
