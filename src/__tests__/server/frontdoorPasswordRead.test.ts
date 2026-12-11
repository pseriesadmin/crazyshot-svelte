// readFrontdoorPassword — 서버 전용 표(reservation_frontdoor_passwords, Migration #833)를 먼저 읽는지 고정한다.
// 옛 칸 대체 조회가 있어서, 주 경로(새 표)를 따로 시험하지 않으면 표·칸 이름이 틀려도 다른 시험이 통과한다(#834 뒤에는 옛 칸이 항상 빈다).
import { describe, expect, it } from 'vitest'
import { readFrontdoorPassword } from '$lib/server/frontdoorPassword'

type Result = { data: unknown; error: unknown }
interface Call { table: string; columns: string; column: string; value: unknown }

function db(answers: Record<string, Result | Error>): { client: { from: (t: string) => unknown }; calls: Call[] } {
  const calls: Call[] = []
  const client = {
    from: (table: string) => ({
      select: (columns: string) => ({
        eq: (column: string, value: unknown) => ({
          maybeSingle: async (): Promise<Result> => {
            calls.push({ table, columns, column, value })
            const a = answers[table] ?? { data: null, error: null }
            if (a instanceof Error) throw a
            return a
          },
        }),
      }),
    }),
  }
  return { client, calls }
}

describe('readFrontdoorPassword', () => {
  it('새 표의 값을 예약 id 로 읽어 돌려주고, 값이 있으면 옛 칸은 조회하지 않는다', async () => {
    const { client, calls } = db({
      reservation_frontdoor_passwords: { data: { password: '#0418*' }, error: null },
      rental_reservations: { data: { pickup_frontdoor_password: 'OLD' }, error: null },
    })
    expect(await readFrontdoorPassword(client, 77)).toBe('#0418*')
    expect(calls).toEqual([{ table: 'reservation_frontdoor_passwords', columns: 'password', column: 'reservation_id', value: 77 }])
  })

  it('새 표에 행이 없으면(또는 빈 값) 옛 칸을 본다 — 전환 기간', async () => {
    const { client, calls } = db({
      reservation_frontdoor_passwords: { data: null, error: null },
      rental_reservations: { data: { pickup_frontdoor_password: '1234' }, error: null },
    })
    expect(await readFrontdoorPassword(client, 5)).toBe('1234')
    expect(calls.map((c) => c.table)).toEqual(['reservation_frontdoor_passwords', 'rental_reservations'])
    expect(calls[1]).toEqual({ table: 'rental_reservations', columns: 'pickup_frontdoor_password', column: 'id', value: 5 })
  })

  it('새 표 조회가 오류·예외여도(표 없음 = #833 적용 전) 옛 칸 값으로 대체한다', async () => {
    const old = { data: { pickup_frontdoor_password: '1234' }, error: null }
    const asError = db({ reservation_frontdoor_passwords: { data: null, error: { code: '42P01' } }, rental_reservations: old })
    expect(await readFrontdoorPassword(asError.client, 5)).toBe('1234')
    const asThrow = db({ reservation_frontdoor_passwords: new Error('network'), rental_reservations: old })
    expect(await readFrontdoorPassword(asThrow.client, 5)).toBe('1234')
  })

  it('어디에도 없거나 공백뿐이거나 둘 다 실패하면 null', async () => {
    expect(await readFrontdoorPassword(db({}).client, 5)).toBeNull()
    expect(await readFrontdoorPassword(db({ reservation_frontdoor_passwords: { data: { password: '   ' }, error: null } }).client, 5)).toBeNull()
    expect(await readFrontdoorPassword(db({ reservation_frontdoor_passwords: new Error('x'), rental_reservations: new Error('y') }).client, 5)).toBeNull()
  })
})
