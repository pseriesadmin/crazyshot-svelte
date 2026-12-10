<script lang="ts">
  import { goto } from '$app/navigation'
  import ChatIcon from '$lib/components/common/ChatIcon.svelte'
  import { csToast } from '$lib/utils/toast'

  // 대여 고객 상담 채팅 바로가기(2026-12-10) — 대여 상세 헤더·대여 목록 고객명 칸 공용
  interface Props {
    userId: string
    size?: number
    /** 이동할 상담 화면 — 현장앱은 '/cms/mobile/chat' */
    basePath?: string
  }
  let { userId, size = 36, basePath = '/cms/chat' }: Props = $props()
  let opening = $state(false)

  async function open(e: MouseEvent): Promise<void> {
    e.stopPropagation() // 목록 행 클릭(상세 열기)과 겹치지 않게
    if (opening) return
    opening = true
    try {
      const res = await fetch(`/api/cms/customers/${userId}/chat-session`, { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as { sessionId?: string; error?: string }
      if (!res.ok || !body.sessionId) {
        csToast.error(body.error ?? '상담 채팅을 열지 못했습니다.')
        return
      }
      // 지금 화면에서 바로 이동한다 — 다른 탭의 채팅 화면에 넘기면 누른 화면은 그대로라 반응이 없는 것처럼 보였다(2026-12-10)
      await goto(`${basePath}?session=${body.sessionId}`)
    } catch {
      csToast.error('상담 채팅을 열지 못했습니다.')
    } finally {
      opening = false
    }
  }
</script>

<button type="button" class="customer-chat-btn" onclick={open} onkeydown={(e) => e.stopPropagation()} disabled={opening} aria-label="고객 상담 채팅 열기" title="고객 상담 채팅">
  <ChatIcon {size} />
</button>

<style>
  .customer-chat-btn {
    flex-shrink: 0;
    display: inline-flex;
    padding: 2px;
    border: none;
    border-radius: var(--cms-radius-sm);
    background: transparent;
    cursor: pointer;
    transition: background 0.12s;
  }
  .customer-chat-btn:hover { background: var(--cs-lilac); }
  .customer-chat-btn:disabled { cursor: default; opacity: 0.6; }
</style>
