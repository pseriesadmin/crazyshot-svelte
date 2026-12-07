// 고객 패널을 연 채 검색해도 선택 고객이 주소에 남아야 서버가 그 고객을 따로 읽어 패널 숫자를 갱신한다 (2026-12-07)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'

const h = vi.hoisted(() => ({ gotos: [] as string[] }))
vi.mock('$app/navigation', () => ({ goto: async (url: string) => { h.gotos.push(url) }, invalidateAll: async () => undefined }))
vi.mock('$lib/components/cms/CustomerDetailPanel.svelte', () => ({ default: () => undefined }))

import Page from '../../routes/cms/customers/+page.svelte'

const UID = '123e4567-e89b-12d3-a456-426614174000'
const customer = {
  user_id: UID, email: 'a@example.com', name: '가', membership_grade: 'NONE', credit_score: 70,
  rental_count: 0, late_return_count: 0, damage_count: 0, points: 0, created_at: '2026-01-01T00:00:00Z',
}

function searchWith(selected: string | null): URLSearchParams {
  const target = document.createElement('div')
  document.body.appendChild(target)
  const data = {
    customers: selected ? [customer] : [], totalCount: 0, search: '', classifications: [], bl: null, page: 1,
    selected, selectedCustomer: selected ? customer : null, tab: null, managedMatchPending: 0,
  }
  const cmp = mount(Page, { target, props: { data: data as never, form: null as never } })
  flushSync()
  const button = [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === '검색')
  expect(button).toBeTruthy()
  button!.click()
  unmount(cmp)
  target.remove()
  return new URL(h.gotos.at(-1)!, 'http://localhost').searchParams
}

beforeEach(() => { h.gotos.length = 0 })

describe('고객 목록 검색', () => {
  it('패널이 열려 있으면 선택 고객을 주소에 남긴다', () => {
    expect(searchWith(UID).get('selected')).toBe(UID)
  })
  it('패널이 닫혀 있으면 selected 를 넣지 않는다', () => {
    expect(searchWith(null).has('selected')).toBe(false)
  })
})
