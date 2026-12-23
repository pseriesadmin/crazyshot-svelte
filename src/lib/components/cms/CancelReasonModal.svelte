<script lang="ts">
  import { untrack } from 'svelte'
  // 취소사유등록 창(2026-12-23) — [예약취소]는 사유를 골라 [등록완료]를 눌러야 실행된다. 취소·저장은 부모(RentalDetailPanel)가 한다.
  // 부모가 {#if}로 열고 닫는다(열 때마다 새로 시작 — 이미 저장된 사유가 있으면 initial* 로 채운다).
  import SuggestPicker from '$lib/components/common/SuggestPicker.svelte'
  import { csToast } from '$lib/utils/toast'
  import { CANCEL_REASON_OPTIONS, CANCEL_REASON_NOTE_MAX } from '$lib/utils/cancelReason'

  interface Props {
    /** 처리 중 — 닫기·재클릭을 막는다 */
    busy?: boolean
    initialCode?: string | null
    initialNote?: string
    onclose: () => void
    onsubmit: (code: string, note: string) => void
  }
  let { busy = false, initialCode = null, initialNote = '', onclose, onsubmit }: Props = $props()

  let code = $state<string | null>(untrack(() => initialCode))
  let note = $state(untrack(() => initialNote))
  let dialogEl = $state<HTMLElement | null>(null)

  $effect(() => { dialogEl?.focus() })

  function close(): void { if (!busy) onclose() }

  // 사유 목록이 펼쳐져 있으면 Esc 는 목록만 닫는다
  function handleKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    if ((e.target as HTMLElement).getAttribute('aria-expanded') !== 'true') close()
  }

  function submit(): void {
    if (busy) return
    if (!code) { csToast.warning('취소 사유를 선택하세요.'); return }
    onsubmit(code, note.trim())
  }
</script>

<div class="cr-backdrop" role="presentation">
  <div
    bind:this={dialogEl}
    class="cr-modal"
    role="dialog"
    aria-modal="true"
    aria-label="취소사유등록"
    tabindex="-1"
    onkeydown={handleKeydown}
  >
    <div class="cr-header">
      <p class="cr-title">취소사유등록</p>
      <button type="button" class="cr-close" aria-label="닫기" disabled={busy} onclick={close}>✕</button>
    </div>
    <SuggestPicker
      id="cancel-reason-modal-picker"
      bind:selectedId={code}
      options={CANCEL_REASON_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
      placeholder="취소·환불 사유를 등록하세요."
    >
      {#snippet field(ctrl)}
        <input
          id={ctrl.id}
          class="cr-input"
          placeholder={ctrl.placeholder}
          value={ctrl.value}
          disabled={busy}
          oninput={ctrl.oninput}
          onkeydown={ctrl.onkeydown}
          onfocus={ctrl.onfocus}
          onblur={ctrl.onblur}
          aria-autocomplete={ctrl.ariaAutocomplete}
          aria-expanded={ctrl.ariaExpanded}
          aria-controls={ctrl.ariaControls}
          aria-label="취소·환불 사유 선택"
          autocomplete="off"
        />
      {/snippet}
    </SuggestPicker>
    <div class="cr-note">
      <input
        class="cr-input"
        type="text"
        maxlength={CANCEL_REASON_NOTE_MAX}
        placeholder="추가 사유를 입력하세요 (200자 이내)"
        aria-label="취소·환불 추가 사유"
        disabled={busy}
        bind:value={note}
      />
      <span class="cr-count">{note.length}/{CANCEL_REASON_NOTE_MAX}</span>
    </div>
    <button type="button" class="cr-submit" disabled={busy} onclick={submit}>{busy ? '처리 중...' : '등록완료'}</button>
  </div>
</div>

<style>
  .cr-backdrop {
    position: fixed;
    inset: 0;
    z-index: 300;
    background: rgba(16, 11, 50, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  /* overflow 를 숨기지 않는다 — 사유 목록이 창 밖으로 펼쳐진다 */
  .cr-modal {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    width: 440px;
    max-width: calc(100vw - 40px);
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 24px 28px;
    box-shadow: 0 4px 20px rgba(16, 11, 50, 0.2);
    outline: none;
  }
  .cr-header { display: flex; align-items: center; }
  .cr-title { margin: 0; font: var(--text-pc-body-14); font-weight: 700; color: var(--cs-text); }
  .cr-close {
    width: 28px; height: 28px; min-width: 28px; min-height: 28px;
    margin-left: auto; padding: 0;
    display: flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--radius-sm);
    font-size: 14px; color: var(--cs-text-light); cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .cr-close:hover:not(:disabled) { background: rgba(255, 53, 53, 0.08); color: var(--cs-red-badge); }
  .cr-close:disabled { opacity: 0.5; cursor: not-allowed; }
  .cr-input {
    width: 100%;
    box-sizing: border-box;
    font: var(--text-pc-script-12);
    font-weight: 700;
    padding: 10px 14px;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    outline: none;
  }
  .cr-input:focus { border-color: var(--cs-purple); }
  .cr-input::placeholder { color: var(--cs-text-placeholder); }
  .cr-note { position: relative; }
  .cr-note .cr-input { padding-right: 64px; }
  .cr-count {
    position: absolute; right: 12px; top: 50%; transform: translateY(-50%);
    font: var(--text-pc-script-12); color: var(--cs-text-light); pointer-events: none;
  }
  .cr-submit {
    height: 44px; padding: 0 20px;
    background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--cms-radius-md);
    font: var(--text-pc-body-14); font-weight: 700; cursor: pointer;
    transition: background 0.15s;
  }
  .cr-submit:hover:not(:disabled) { background: var(--cs-purple-hover); }
  .cr-submit:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
