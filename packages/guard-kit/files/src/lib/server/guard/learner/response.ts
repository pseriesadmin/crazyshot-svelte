// guard/learner/response.ts — 대응 단계 판단(순수 함수): 관찰만 → 속도 제한 → (승인 뒤) 자동 차단 (호스트 의존 없음, 모듈 키트 코어)
//  · 올리는 것은 근거가 찼을 때만, 내리는 것은 근거가 깨지면 바로. 올릴 때와 내릴 때의 기준을 달리해 경계에서 오르내리지 않게 한다.
//  · 이 함수는 '자동 차단' 단계를 스스로 정하지 않는다 — 조건이 차면 승인 요청만 낸다. 차단 단계로 올리는 것은 사람의 승인(DB 함수)뿐이다.
import type { BehaviorEvaluation, BehaviorModel } from './behavior'

export type ResponseMode = 'observe' | 'soft' | 'block'

export interface ReadinessPolicy {
  /** 평소 행동을 배운 날짜 수(기본 14) */
  minDays: number
  /** 채점해 본 평소 방문자 수(기본 200) — 이보다 적으면 올리지 않고, 절반 아래로 줄면 내린다 */
  minScored: number
  /** 올릴 때: 평소 방문자를 의심으로 잘못 본 비율 상한(기본 0.5%) — 1곳까지는 비율과 무관하게 봐준다 */
  maxFalseRate: number
  /** 내릴 때: 잘못 본 방문자가 3곳 이상이고 이 비율(기본 2%)을 넘으면 관찰만으로 되돌린다 — 재료가 적어도 내린다 */
  demoteFalseRate: number
  /** 속도 제한 단계에서 이만큼 문제없이 지나야 차단 단계 승인을 요청한다(기본 7일) */
  softDays: number
  /** 배운 범위가 이보다 오래되면 믿지 않는다(기본 3일) */
  maxModelAgeDays: number
  /** 안전 차단기·잘못 본 비율·관리자의 '이전 학습으로 되돌리기'로 내려간 뒤 다시 올리기까지 기다리는 기간(기본 7일) */
  cooldownDays: number
}

export const DEFAULT_READINESS: ReadinessPolicy = { minDays: 14, minScored: 200, maxFalseRate: 0.005, demoteFalseRate: 0.02, softDays: 7, maxModelAgeDays: 3, cooldownDays: 7 }

export interface ReadinessInput {
  /** 대응 단계 자동 조정 스위치 */
  respond: boolean
  mode: ResponseMode
  /** 지금 단계가 된 시각(ms) — 모르면 null */
  modeChangedAt: number | null
  /** 지금 단계가 된 이유 */
  modeReason: string | null
  now: number
  model: BehaviorModel | null
  /** 그 범위를 배운 지 며칠 됐는가 — 오늘 배웠으면 0, 배운 적 없으면 null */
  modelAgeDays: number | null
  evaluation: BehaviorEvaluation
}

export interface ReadinessDecision {
  /** 자동으로 갈 단계 — 'block' 은 이미 block 일 때만 그대로 돌려준다 */
  mode: ResponseMode
  /** 차단 단계 승인을 요청할 때가 됐는가 */
  requestBlock: boolean
  /** 판단 이유(짧은 영문 코드 — 기록·화면용) */
  reason: string
}

export function decideResponse(i: ReadinessInput, p: ReadinessPolicy = DEFAULT_READINESS): ReadinessDecision {
  if (!i.respond) return { mode: 'observe', requestBlock: false, reason: 'respond_off' }
  const e = i.evaluation
  const fresh = i.model !== null && i.modelAgeDays !== null && i.modelAgeDays <= p.maxModelAgeDays
  if (!fresh) return { mode: 'observe', requestBlock: false, reason: i.model ? 'model_stale' : 'no_model' }
  // 내리는 판단 — 올릴 때는 엄격하게, 내릴 때는 근거가 적어도 안전한 쪽으로
  if (e.falseRate !== null && e.normalSuspect >= 3 && e.falseRate > p.demoteFalseRate) return { mode: 'observe', requestBlock: false, reason: 'false_rate_high' }
  // 채점 재료가 크게 줄면(방문 감소·자료 끊김) 잘못 보는지 확인할 길이 없다 — 대응을 멈춘다
  if (i.mode !== 'observe' && e.normalScored < p.minScored / 2) return { mode: 'observe', requestBlock: false, reason: 'thin_data' }

  const proven = i.model !== null && i.model.days >= p.minDays && e.normalScored >= p.minScored && e.falseRate !== null && (e.normalSuspect <= 1 || e.falseRate <= p.maxFalseRate)
  const cooling = (i.modeReason === 'breaker' || i.modeReason === 'false_rate_high' || i.modeReason === 'rollback') && i.modeChangedAt !== null && i.now - i.modeChangedAt < p.cooldownDays * 86_400_000
  if (i.mode === 'observe' && cooling) return { mode: 'observe', requestBlock: false, reason: i.modeReason ?? 'cooldown' }
  if (i.mode === 'observe') return proven ? { mode: 'soft', requestBlock: false, reason: 'ready' } : { mode: 'observe', requestBlock: false, reason: 'collecting' }
  if (i.mode === 'block') return { mode: 'block', requestBlock: false, reason: 'ok' }
  // soft — 기준 안이면 유지, 충분히 지났고 올릴 기준도 그대로면 승인 요청
  const softFor = i.modeChangedAt === null ? 0 : i.now - i.modeChangedAt
  return { mode: 'soft', requestBlock: proven && softFor >= p.softDays * 86_400_000, reason: proven ? 'ok' : 'holding' }
}
