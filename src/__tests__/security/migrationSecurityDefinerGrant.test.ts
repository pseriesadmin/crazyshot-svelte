// 서버 전용 함수 권한 누락 재발 방지 (보안 관제 2차 B4, 2026-11-10)
//
// Supabase 는 새 함수의 실행 권한을 anon·authenticated 에 기본으로 남긴다 — SECURITY DEFINER 함수에서 REVOKE 를 빠뜨리면
// 로그인하지 않은 방문자도 소유자 권한으로 그 함수를 부를 수 있다(과거 반복된 사고 유형, service-operations.md §23).
// 규칙(#808 이후 새 마이그레이션): SECURITY DEFINER 함수를 만들면 같은 파일에서
//   ① REVOKE … ON FUNCTION public.<이름>(…) FROM … anon … authenticated …  로 닫거나
//   ② 브라우저가 직접 불러야 하는 함수라면 `-- public-callable: <이름> — 사유` 주석으로 의도를 적는다.
// 과거 파일(#807 이하)은 소급하지 않는다 — 현재 누수 여부는 운영 DB 실측(DRIFT_CHECK)으로 본다.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = path.resolve(process.cwd(), 'supabase/migrations')
const BASELINE = 808

interface Violation { file: string; fn: string }

/** 파일 안의 SECURITY DEFINER 함수 이름 목록(스키마 public, 따옴표 없는 이름 기준) */
export function securityDefinerFunctions(sql: string): string[] {
  const names = new Set<string>()
  const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)(?:\$[a-z_]*\$|\bBEGIN\s+ATOMIC\b)/gi
  for (const m of sql.matchAll(re)) {
    if (/\bSECURITY\s+DEFINER\b/i.test(m[2])) names.add(m[1].toLowerCase())
  }
  return [...names]
}

export function findViolations(file: string, sql: string): Violation[] {
  const noComments = sql.replace(/--[^\n]*/g, '')
  return securityDefinerFunctions(noComments).flatMap((fn) => {
    const revoke = new RegExp(`REVOKE\\s+(?:ALL|EXECUTE)[^;]*ON\\s+FUNCTION\\s+[^;]*\\b(?:public\\.)?${fn}\\s*\\([^;]*FROM\\s+([^;]+);`, 'i').exec(noComments)
    const closed = revoke !== null && /\banon\b/i.test(revoke[1]) && /\bauthenticated\b/i.test(revoke[1])
    const declaredPublic = new RegExp(`--\\s*public-callable:\\s*${fn}\\b`, 'i').test(sql)
    return closed || declaredPublic ? [] : [{ file, fn }]
  })
}

describe('마이그레이션 — SECURITY DEFINER 함수 권한(REVOKE) 정적 검사', () => {
  it('판정 규칙: REVOKE 누락·PUBLIC 만 회수는 위반, anon·authenticated 회수 또는 의도 주석은 통과', () => {
    const fn = (extra: string) => `CREATE OR REPLACE FUNCTION public.demo_fn(p int) RETURNS int\nLANGUAGE sql SECURITY DEFINER SET search_path TO 'public'\nAS $function$ SELECT 1 $function$;\n${extra}`
    expect(findViolations('a.sql', fn(''))).toHaveLength(1)
    expect(findViolations('a.sql', fn('REVOKE ALL ON FUNCTION public.demo_fn(int) FROM PUBLIC;'))).toHaveLength(1)
    expect(findViolations('a.sql', fn('-- REVOKE ALL ON FUNCTION public.demo_fn(int) FROM PUBLIC, anon, authenticated;'))).toHaveLength(1)
    expect(findViolations('a.sql', fn('REVOKE ALL ON FUNCTION public.demo_fn(int) FROM PUBLIC, anon, authenticated;'))).toHaveLength(0)
    expect(findViolations('a.sql', fn('REVOKE EXECUTE ON FUNCTION public.other(int), public.demo_fn(int) FROM anon, authenticated;'))).toHaveLength(0)
    expect(findViolations('a.sql', fn('-- public-callable: demo_fn — 가입 화면이 직접 호출'))).toHaveLength(0)
    const invoker = 'CREATE FUNCTION public.plain_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;'
    expect(findViolations('a.sql', invoker)).toHaveLength(0)
  })

  it(`#${BASELINE} 이후 마이그레이션의 SECURITY DEFINER 함수는 anon·authenticated 권한을 닫거나 의도를 적는다`, () => {
    const files = readdirSync(MIGRATIONS).filter((f) => {
      const n = /^\d+_(\d+)_/.exec(f)
      return f.endsWith('.sql') && n !== null && Number(n[1]) >= BASELINE
    })
    expect(files.length).toBeGreaterThan(0)
    // 검출기가 실제로 함수를 찾는지 확인(정규식이 조용히 0건을 내는 고장 방지) — #808 은 서버 전용 함수 3개를 만든다
    const first = files.find((f) => f.includes('_808_'))
    expect(first && securityDefinerFunctions(readFileSync(path.join(MIGRATIONS, first), 'utf-8')).sort()).toEqual(['security_alert_claim', 'security_alert_recipients', 'security_events_cleanup'])
    const violations = files.flatMap((f) => findViolations(f, readFileSync(path.join(MIGRATIONS, f), 'utf-8')))
    expect(violations, `REVOKE 누락: ${violations.map((v) => `${v.file} → ${v.fn}`).join(', ')}`).toEqual([])
  })
})
