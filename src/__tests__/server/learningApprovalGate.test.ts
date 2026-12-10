/**
 * learningApprovalGate.test.ts — 자동 학습 승인제 (2026-12-10)
 *
 * 고객 행동·채팅에서 나온 동의어는 후보로만 등록돼야 한다(관리자 승인 후 반영).
 * 상품 등록정보(관리자 작성)에서 나온 병기 표현만 기존처럼 자동 확정한다.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const rpc = vi.fn()
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc }) }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'http://localhost' }))

import { registerCrossLingualCandidates, registerCrossLingualCandidatesFromParts } from '$lib/server/crossLingualSynonymScan'
import { scanReformulationCandidates } from '$lib/server/searchReformulationScan'
import { SYNONYM_APPROVAL_ONLY_THRESHOLD, SYNONYM_PROMOTE_THRESHOLD } from '$lib/server/synonymLearning'

const thresholds = (): number[] =>
  rpc.mock.calls.filter((c) => c[0] === 'upsert_synonym_member').map((c) => (c[1] as { p_threshold: number }).p_threshold)

beforeEach(() => {
  rpc.mockReset()
  rpc.mockImplementation(async (name: string) => {
    if (name === 'find_or_create_synonym_group') return { data: 'g1', error: null }
    if (name === 'find_search_reformulation_pairs') {
      return { data: [{ original_query: '예약', reformulated_query: 'sony pxw-z90', session_key: 's', observed_at: '' }], error: null }
    }
    return { data: null, error: null }
  })
})

describe('병기 표현 학습', () => {
  it('출처를 지정하지 않으면(채팅·상담기록) 후보로만 등록한다', async () => {
    await registerCrossLingualCandidates('소니(Sony) 있나요')
    expect(thresholds().length).toBeGreaterThan(0)
    expect(new Set(thresholds())).toEqual(new Set([SYNONYM_APPROVAL_ONLY_THRESHOLD]))
  })

  it('상품 등록정보는 기존 기준으로 자동 확정한다', async () => {
    await registerCrossLingualCandidatesFromParts(['소니(Sony)', null], { autoConfirm: true })
    expect(new Set(thresholds())).toEqual(new Set([SYNONYM_PROMOTE_THRESHOLD]))
  })

  it('상품 저장 경로만 자동 확정을 켠다', () => {
    const read = (p: string) => readFileSync(path.resolve(process.cwd(), p), 'utf8')
    for (const p of ['src/routes/cms/products/+page.server.ts', 'src/routes/cms/products/new/+page.server.ts']) {
      const calls = read(p).match(/registerCrossLingualCandidatesFromParts\([\s\S]*?\.catch/g) ?? []
      expect(calls.length).toBeGreaterThan(0)
      for (const c of calls) expect(c).toContain('autoConfirm: true')
    }
    for (const p of [
      'src/routes/api/chat/message/+server.ts',
      'src/routes/api/chat/admin-reply/+server.ts',
      'src/routes/api/chat/sessions/[id]/cs-record/+server.ts',
    ]) expect(read(p)).not.toContain('autoConfirm')
  })
})

describe('재검색 학습', () => {
  it('수동 재스캔은 최근 하루만 읽고 후보로만 등록한다', async () => {
    await scanReformulationCandidates()
    const find = rpc.mock.calls.find((c) => c[0] === 'find_search_reformulation_pairs')!
    expect((find[1] as { p_lookback_days: number }).p_lookback_days).toBe(1)
    expect(thresholds()).toEqual([SYNONYM_APPROVAL_ONLY_THRESHOLD])
  })

  it('예약 작업(최신 마이그레이션 정의)도 하루치만, 후보로만 등록한다', () => {
    const dir = path.resolve(process.cwd(), 'supabase/migrations')
    const defs = readdirSync(dir).sort()
      .map((f) => readFileSync(path.join(dir, f), 'utf8'))
      .filter((s) => /CREATE OR REPLACE FUNCTION public\.run_search_reformulation_scan/.test(s))
    const latest = defs[defs.length - 1]
    expect(latest).toMatch(/p_lookback_days\s*=>\s*1\b/)
    expect(latest).toMatch(new RegExp(`${SYNONYM_APPROVAL_ONLY_THRESHOLD},?\\s*(--[^\\n]*)?\\n\\s*'query_reformulation'`))
  })
})
