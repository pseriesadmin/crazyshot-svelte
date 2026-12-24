<script lang="ts">
  // 출고검수 [등록확인] 확인창(2026-12-24) — 고객에게 보낼 사진을 먼저 보여준다. 예전에 저장해 둔 시험·잘못된 사진이 모르고 나가지 않게 하려는 것.
  // 부모가 {#if}로 열고 닫으며, 전달·단계 전환은 부모(RentalDetailPanel)가 한다.
  interface Photo { key: string; url: string | null; label: string; uploadedAt: string | null }
  interface Props {
    message: string
    photos: Photo[]
    onclose: () => void
    onsubmit: () => void
  }
  let { message, photos, onclose, onsubmit }: Props = $props()

  let dialogEl = $state<HTMLElement | null>(null)
  $effect(() => { dialogEl?.focus() })

  const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  function uploadedText(iso: string | null): string {
    if (!iso) return ''
    const part = Object.fromEntries(timeFormat.formatToParts(new Date(iso)).map((p) => [p.type, p.value]))
    return `${part.month}.${part.day} ${part.hour}:${part.minute}`
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    onclose()
  }
</script>

<div class="rc-backdrop" role="presentation">
  <div bind:this={dialogEl} class="rc-modal" role="dialog" aria-modal="true" aria-label="출고검수 보내기 확인" tabindex="-1" onkeydown={handleKeydown}>
    <div class="rc-header">
      <p class="rc-title">출고검수 등록확인</p>
      <button type="button" class="rc-close" aria-label="닫기" onclick={onclose}>✕</button>
    </div>
    <p class="rc-message">{message}</p>
    <ul class="rc-photos">
      {#each photos as photo (photo.key)}
        <li class="rc-photo">
          {#if photo.url}<img src={photo.url} alt={photo.label} />{:else}<span class="rc-missing">{photo.label}</span>{/if}
          <span class="rc-caption">{photo.label}</span>
          <span class="rc-time">{uploadedText(photo.uploadedAt)}</span>
        </li>
      {/each}
    </ul>
    <button type="button" class="rc-submit" onclick={onsubmit}>등록확인</button>
  </div>
</div>

<style>
  .rc-backdrop {
    position: fixed;
    inset: 0;
    z-index: 300;
    background: rgba(16, 11, 50, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .rc-modal {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    width: 440px;
    max-width: calc(100vw - 40px);
    max-height: calc(100dvh - 40px);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 24px 28px;
    box-shadow: 0 4px 20px rgba(16, 11, 50, 0.2);
    outline: none;
  }
  .rc-header { display: flex; align-items: center; }
  .rc-title { margin: 0; font: var(--text-pc-body-14); font-weight: 700; color: var(--cs-text); }
  .rc-close {
    width: 28px; height: 28px; min-width: 28px; min-height: 28px;
    margin-left: auto; padding: 0;
    display: flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--radius-sm);
    font-size: 14px; color: var(--cs-text-light); cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .rc-close:hover { background: rgba(255, 53, 53, 0.08); color: var(--cs-red-badge); }
  .rc-message { margin: 0; font: var(--text-pc-script-12); font-weight: 700; color: var(--cs-text); white-space: pre-line; }
  .rc-photos { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .rc-photo { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .rc-photo img, .rc-missing { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--cms-radius-sm); background: var(--cs-surface-gray); }
  .rc-missing { display: flex; align-items: center; justify-content: center; }
  .rc-caption, .rc-time, .rc-missing { font: var(--text-pc-script-12); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rc-caption { color: var(--cs-text); }
  .rc-time { color: var(--cs-text-light); }
  .rc-submit {
    height: 44px; min-height: 44px; padding: 0 20px;
    background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--cms-radius-md);
    font: var(--text-pc-body-14); font-weight: 700; cursor: pointer;
    transition: background 0.15s;
  }
  .rc-submit:hover { background: var(--cs-purple-hover); }
</style>
