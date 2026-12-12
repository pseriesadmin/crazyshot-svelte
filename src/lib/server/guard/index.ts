// guard/index.ts — 보안 관제 코어 공개 진입점
export * from './types'
export * from './ip'
export { detectRequest, isExemptPath, normalizePathForMatch } from './signatures'
export { scorePromptInjection, PROMPT_INJECTION_RECORD_SCORE, PROMPT_INJECTION_BLOCK_AI_SCORE, normalizeForInjectionScan, type PromptInjectionResult } from './promptInjection'
export { createBurstDetector, DEFAULT_BURST_RULES, type BurstRule } from './burst'
export { createGuard, type Guard, type GuardDeps, type GuardHealthInfo, type GuardVerdict } from './guard'
export { createAlerter, ALERT_SMS_TEXT, type Alerter, type AlerterDeps, type AlertNotice, type AlertOutcome, type AlertPushPayload, type AlertSettings, type AlertStatus } from './alert'
export { blockIp, unblockIp, fetchActiveBlocks, fetchSettings, insertEvents, recentScore, rowToSettings, type BlockedEntry } from './store'
