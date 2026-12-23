<script lang="ts">
  // 보안 관제 콘솔 — 사건 카드(접속지 한 곳당 한 장)·바로 조치 · 평소와 비교 · 학습 현황.
  // 이미 읽은 집계값만 쓰고, 조치는 화면의 서버 기능을 부른다(마스터만): 차단·해제 · 속도 제한·정상으로 표시 · 비상 방어 · 이전 학습으로 되돌리기.
  import { enhance } from '$app/forms'
  import { invalidateAll } from '$app/navigation'
  import CmsKpiGrid from '$lib/components/cms/CmsKpiGrid.svelte'
  import { buildBaseline, buildIncidents, consoleLevel, type ConsoleIpRow, type Incident, type LearningStatus } from '$lib/utils/securityConsole'
  import { csToast } from '$lib/utils/toast'
  import type { SubmitFunction } from '@sveltejs/kit'
  import type { Snippet } from 'svelte'

  interface Props {
    /** 위험 접속지 상위 목록(집계) */
    topIps: ConsoleIpRow[]
    /** 자동 차단 기준 점수 — 모르면 null */
    blockThreshold: number | null
    canManage: boolean
    /** 평소와 비교·학습 현황 자료 — 못 읽으면 null(두 구역이 숨는다) */
    panel: {
      timeline: Array<{ bucket: string; events: number }>
      learning: LearningStatus | null
      /** 지금 유효한 접속지 조치 — 조치 기능을 쓸 수 없으면 null(새 버튼이 숨는다) */
      controls: Array<{ ip: string; kind: 'throttle' | 'normal'; expiresAt: string }> | null
      /** 비상 방어가 꺼지는 시각 — 꺼져 있으면 null */
      emergencyUntil: string | null
    } | null
    /** 상세 내역(우측 패널) — 지금 열려 있는 접속지, 카드 선택 시 부르는 조회, 닫기, 패널 본문. 넘기지 않으면 카드는 선택되지 않는다 */
    detailIp?: string | null
    detailSubmit?: SubmitFunction
    detailClose?: () => void
    detail?: Snippet
  }
  let { topIps, blockThreshold, canManage, panel, detailIp = null, detailSubmit, detailClose, detail }: Props = $props()

  // 조치(속도 제한·정상으로 표시) 기능을 쓸 수 있는가, 지금 걸려 있는 조치
  const controls = $derived(panel?.controls ?? null)
  // 우측 상세 패널 — 목록에 있는 접속지를 골랐을 때만 연다
  const panelOpen = $derived(detailIp !== null && detail !== undefined)
  const controlled = $derived(new Set((controls ?? []).map((c) => c.ip)))
  const open = $derived(buildIncidents(topIps, blockThreshold ?? Number.NaN, controlled))
  // 방금 조치한 사건 — 그 자리에 결과와 [되돌리기]를 남긴다(접속지별)
  let acted = $state<Record<string, { incident: Incident; message: string }>>({})
  const cards = $derived.by(() => {
    const openIps = new Set(open.map((i) => i.ip))
    const done = Object.values(acted).filter((a) => !openIps.has(a.incident.ip) && !controlled.has(a.incident.ip))
    return [...open.map((incident) => ({ incident, message: null as string | null })), ...done]
      .sort((a, b) => Number(b.incident.level === 'high') - Number(a.incident.level === 'high') || b.incident.score - a.incident.score)
  })
  const level = $derived(consoleLevel(open))
  const LEVEL_LABEL = { safe: '안전', warn: '주의', danger: '위험' } as const
  const LEVEL_BADGE = { safe: 'badge-ok', warn: 'badge-warn', danger: 'badge-error' } as const

  const kst = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  function fmt(dt: string): string {
    const d = new Date(dt)
    return Number.isNaN(d.getTime()) ? '-' : kst.format(d)
  }

  function submitBlock(incident: Incident, message: string): SubmitFunction {
    return () => async ({ result, update }) => {
      if (result.type === 'success') {
        acted = { ...acted, [incident.ip]: { incident, message } }
        csToast.success((result.data as { message?: string } | undefined)?.message ?? '처리했습니다.')
        await invalidateAll()
      } else if (result.type === 'failure') {
        csToast.error((result.data as { error?: string } | undefined)?.error ?? '처리하지 못했습니다.')
      } else {
        await update()
      }
    }
  }
  /** 조치 결과는 서버에서 다시 읽은 목록으로 보인다(그 자리에 남길 것이 없다) */
  const submitPlain: SubmitFunction = () => async ({ result, update }) => {
    if (result.type === 'success') {
      csToast.success((result.data as { message?: string } | undefined)?.message ?? '처리했습니다.')
      await invalidateAll()
    } else if (result.type === 'failure') {
      csToast.error((result.data as { error?: string } | undefined)?.error ?? '처리하지 못했습니다.')
    } else {
      await update()
    }
  }
  const CONTROL_LABEL = { throttle: '속도 제한 중', normal: '정상으로 표시함' } as const
  const emergencyOn = $derived(panel?.emergencyUntil ? Date.parse(panel.emergencyUntil) > Date.now() : false)
  const hm = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false })
  let rollbackForm = $state<HTMLFormElement | null>(null)
  let emergencyForm = $state<HTMLFormElement | null>(null)
  /** 비상 방어는 사이트 전체 기준을 바꿔 정상 손님에게도 영향이 갈 수 있어 켜기 전에 한 번 더 확인한다(끄기는 바로) */
  function askEmergency(): void {
    csToast.warning('30분 동안 차단 기준이 절반으로 내려가 정상 손님도 더 쉽게 막힐 수 있습니다. 이때 걸린 차단은 최대 60분 남습니다.', { id: 'security-emergency-on', actionLabel: '비상 방어 켜기', duration: 8000, onClick: () => emergencyForm?.requestSubmit() })
  }
  /** 되돌리기는 다시 올릴 수 없어 한 번 더 확인한다 */
  function askRollback(): void {
    csToast.warning('가장 최근 학습 결과를 내려놓고, 대응 단계를 관찰만으로 내립니다.', { id: 'security-learn-rollback', actionLabel: '되돌리기', duration: 8000, onClick: () => rollbackForm?.requestSubmit() })
  }
  function submitUndo(ip: string): SubmitFunction {
    return () => async ({ result, update }) => {
      if (result.type === 'success') {
        acted = Object.fromEntries(Object.entries(acted).filter(([key]) => key !== ip))
        csToast.success((result.data as { message?: string } | undefined)?.message ?? '되돌렸습니다.')
        await invalidateAll()
      } else if (result.type === 'failure') {
        csToast.error((result.data as { error?: string } | undefined)?.error ?? '되돌리지 못했습니다.')
      } else {
        await update()
      }
    }
  }

  // 평소와 비교 — 가로 0~100, 세로 0~100 좌표(위가 0)
  const chart = $derived(panel ? buildBaseline(panel.timeline, Date.now()) : null)
  const px = (hour: number): number => ((hour + 0.5) / 24) * 100
  const py = (value: number, max: number): number => 100 - (value / max) * 88
  const bandPoints = $derived.by(() => {
    if (!chart?.ready) return ''
    const top = chart.high.map((v, h) => `${px(h)},${py(v, chart.max)}`)
    const bottom = chart.low.map((v, h) => `${px(h)},${py(v, chart.max)}`).reverse()
    return [...top, ...bottom].join(' ')
  })
  const todayPoints = $derived(chart ? chart.today.map((v, h) => `${px(h)},${py(v, chart.max)}`).join(' ') : '')
  const spikeLabel = $derived.by(() => {
    const s = chart?.spike
    if (!s) return ''
    return `${String(s.hour).padStart(2, '0')}시 ${s.times === null ? `평소에 없던 탐지 ${s.value.toLocaleString('ko-KR')}건` : `평소의 ${s.times}배`}`
  })

  const MODE_LABEL = { observe: '관찰만', soft: '속도 제한', block: '자동 차단' } as const
  const learnCards = $derived(
    panel?.learning
      ? [
          { label: '배운 기간', value: panel.learning.days, unit: '일' },
          { label: '잘못 본 비율', value: panel.learning.falseRate === null ? '-' : `${(panel.learning.falseRate * 100).toFixed(1)}%` },
          { label: '이번 주 새로 배운 것', value: panel.learning.learnedThisWeek, unit: '건' },
        ]
      : [],
  )

  // 목록은 접힌 한 줄 — 고른 접속지만 펼친다. 상세 패널을 쓰는 화면은 패널에 연 접속지가 곧 펼친 줄이다
  let openIp = $state<string | null>(null)
  const isOpen = (ip: string): boolean => (detailSubmit ? detailIp === ip : openIp === ip)
  const toggleOpen = (ip: string): void => { openIp = openIp === ip ? null : ip }

  /** 줄의 설명 영역을 눌러도 머리 줄 버튼과 같은 동작 — 버튼을 직접 누른 경우와 글자를 끌어 고르는 중에는 넘긴다 */
  function pickCard(e: MouseEvent, ip: string): void {
    const target = e.target
    if (!(target instanceof Element) || !(e.currentTarget instanceof HTMLElement)) return
    if (target.closest('button') || window.getSelection()?.toString()) return
    if (detailSubmit) e.currentTarget.querySelector('form')?.requestSubmit()
    else toggleOpen(ip)
  }
</script>

{#snippet cardHead(ip: string, inner: Snippet, tone: 'error' | 'warn' | 'quiet')}
  {#if detailSubmit}
    <form method="POST" action="?/ipDetail" data-detail="card:{ip}" use:enhance={detailSubmit}>
      <input type="hidden" name="ip" value={ip} />
      <button type="submit" class="card-head card-head-btn head-{tone}" aria-expanded={isOpen(ip)} aria-label="{ip} 상세 내역">{@render inner()}</button>
    </form>
  {:else}
    <button type="button" class="card-head card-head-btn head-{tone}" aria-expanded={isOpen(ip)} aria-label="{ip} 상세 내역" onclick={() => toggleOpen(ip)}>{@render inner()}</button>
  {/if}
{/snippet}

<section class="console-section">
  <div class="head">
    <h3 class="title">사건</h3>
    <span class="badge {LEVEL_BADGE[level]}">{LEVEL_LABEL[level]}</span>
    <span class="count-badge num" title="지금 할 일 {open.length.toLocaleString('ko-KR')}건" aria-label="지금 할 일 {open.length.toLocaleString('ko-KR')}건">{open.length.toLocaleString('ko-KR')}</span>
    {#if controls && emergencyOn && panel?.emergencyUntil}
      <span class="badge badge-error">비상 방어 중 · {hm.format(new Date(panel.emergencyUntil))}까지</span>
    {/if}
    {#if canManage && controls}
      <!-- 켜기·끄기는 폼을 따로 두고 값을 고정한다 — 확인을 기다리는 사이 상태가 바뀌어도 '켜기'가 끄기로 전송되지 않는다(이미 켜졌으면 켜기 폼이 사라져 아무 일도 없다) -->
      {#if emergencyOn}
        <form class="head-act" method="POST" action="?/emergency" use:enhance={submitPlain}>
          <input type="hidden" name="on" value="0" />
          <button type="submit" class="btn btn-quiet">비상 방어 끄기</button>
        </form>
      {:else}
        <form class="head-act" method="POST" action="?/emergency" bind:this={emergencyForm} use:enhance={submitPlain}>
          <input type="hidden" name="on" value="1" />
          <button type="button" class="btn btn-danger" onclick={askEmergency}>비상 방어 30분</button>
        </form>
      {/if}
    {/if}
  </div>
  {#if cards.length === 0 && (controls?.length ?? 0) === 0}
    <p class="no-data">확인할 사건이 없습니다.</p>
  {:else}
    <div class="content-area">
    <ul class="cards">
      {#each cards as c (c.incident.ip)}
        {@const i = c.incident}
        <li class="card tone-{i.level === 'high' ? 'error' : 'warn'}" class:card-open={isOpen(i.ip)} class:card-on={detailIp === i.ip}>
          <!-- 키보드는 머리 줄 버튼으로 연다 -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div class="card-pick" onclick={(e) => pickCard(e, i.ip)}>
            {#snippet incidentHead()}
              <b class="ip">{i.ip}</b>
              <span class="badge {i.level === 'high' ? 'badge-error' : 'badge-warn'}">{i.level === 'high' ? '위험' : '주의'}</span>
              {#if !isOpen(i.ip)}<span class="brief">{i.what}</span>{/if}
              <span class="when">{fmt(i.lastAt)}</span>
            {/snippet}
            {@render cardHead(i.ip, incidentHead, i.level === 'high' ? 'error' : 'warn')}
            {#if isOpen(i.ip)}
              <dl class="facts">
                <dt>무슨 일</dt><dd>{i.what}</dd>
                <dt>왜 위험</dt><dd>{i.why}</dd>
                <dt>추천 조치</dt><dd>{i.recommendLabel}</dd>
              </dl>
            {/if}
          </div>
          {#if c.message}
            <div class="acts">
              <span class="done">{c.message}</span>
              {#if canManage}
                <form method="POST" action="?/unblock" use:enhance={submitUndo(i.ip)}>
                  <input type="hidden" name="ip" value={i.ip} />
                  <button type="submit" class="btn btn-quiet">되돌리기</button>
                </form>
              {/if}
            </div>
          {:else if canManage}
            <div class="acts">
              <form method="POST" action="?/block" use:enhance={submitBlock(i, '24시간 차단했습니다.')}>
                <input type="hidden" name="ip" value={i.ip} />
                <input type="hidden" name="minutes" value="1440" />
                <input type="hidden" name="reason" value="사건 카드에서 수동 차단(점수 {i.score})" />
                <button type="submit" class="btn btn-danger">24시간 차단</button>
              </form>
              {#if controls}
                <form method="POST" action="?/ipControl" use:enhance={submitPlain}>
                  <input type="hidden" name="ip" value={i.ip} />
                  <input type="hidden" name="kind" value="throttle" />
                  <button type="submit" class="btn btn-main">1시간 제한</button>
                </form>
                <form method="POST" action="?/ipControl" use:enhance={submitPlain}>
                  <input type="hidden" name="ip" value={i.ip} />
                  <input type="hidden" name="kind" value="normal" />
                  <button type="submit" class="btn btn-quiet">정상으로 표시</button>
                </form>
              {:else}
                <form method="POST" action="?/block" use:enhance={submitBlock(i, '1시간 차단했습니다.')}>
                  <input type="hidden" name="ip" value={i.ip} />
                  <input type="hidden" name="minutes" value="60" />
                  <input type="hidden" name="reason" value="사건 카드에서 수동 차단(점수 {i.score})" />
                  <button type="submit" class="btn btn-main">1시간 차단</button>
                </form>
              {/if}
            </div>
          {/if}
        </li>
      {/each}
      {#each controls ?? [] as c (c.ip)}
        <li class="card tone-quiet" class:card-open={isOpen(c.ip)} class:card-on={detailIp === c.ip}>
          <!-- 키보드는 머리 줄 버튼으로 연다 -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div class="card-pick" onclick={(e) => pickCard(e, c.ip)}>
            {#snippet controlHead()}
              <b class="ip">{c.ip}</b>
              <span class="when">{fmt(c.expiresAt)}까지</span>
            {/snippet}
            {@render cardHead(c.ip, controlHead, 'quiet')}
          </div>
          <div class="acts">
            <span class="done">{CONTROL_LABEL[c.kind]}</span>
            {#if canManage}
              <form method="POST" action="?/ipControlRelease" use:enhance={submitPlain}>
                <input type="hidden" name="ip" value={c.ip} />
                <button type="submit" class="btn btn-quiet">되돌리기</button>
              </form>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    {#if panelOpen}
      <div class="detail-panel-wrap">
        <div class="panel">
          <div class="panel-header">
            <b class="panel-title">{detailIp}</b>
            <button class="close-btn" type="button" aria-label="패널 닫기" onclick={() => detailClose?.()}>✕</button>
          </div>
          <div class="panel-body">{@render detail?.()}</div>
        </div>
      </div>
    {/if}
    </div>
  {/if}
</section>

{#if chart}
  <section class="console-section">
    <div class="head">
      <h3 class="title">평소와 비교</h3>
      {#if chart.ready}<span class="legend"><span class="lg-band"></span>평소 범위</span>{/if}
      <span class="legend"><span class="lg-line"></span>오늘</span>
    </div>
    <div class="chart" role="img" aria-label="오늘 시간대별 탐지 건수{chart.ready ? '와 평소 범위' : ''}{spikeLabel ? ` — ${spikeLabel}` : ''}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {#if chart.ready}<polygon class="band" points={bandPoints} />{/if}
        <polyline class="line" points={todayPoints} vector-effect="non-scaling-stroke" />
      </svg>
      {#if chart.spike}
        <span class="spike-dot" style:left="{px(chart.spike.hour)}%" style:top="{py(chart.spike.value, chart.max)}%"></span>
        <span class="spike-text" class:flip={chart.spike.hour > 15} style:left="{px(chart.spike.hour)}%" style:top="{py(chart.spike.value, chart.max)}%">{spikeLabel}</span>
      {/if}
    </div>
    <p class="axis"><span>0시</span><span>12시</span><span>24시</span></p>
    {#if !chart.ready}<p class="note">평소 범위는 탐지 자료가 3일 이상 쌓이면 표시됩니다.</p>{/if}
  </section>
{/if}

{#if panel?.learning}
  <section class="console-section">
    <div class="head learn-head">
      <h3 class="title">학습 현황</h3>
      <span class="count-badge">대응 단계 · {MODE_LABEL[panel.learning.mode]}</span>
      {#if canManage && controls && panel.learning.canRollback}
        <form class="head-act" method="POST" action="?/learnRollback" bind:this={rollbackForm} use:enhance={submitPlain}>
          <button type="button" class="btn btn-quiet" onclick={askRollback}>이전 학습으로 되돌리기</button>
        </form>
      {/if}
    </div>
    <CmsKpiGrid cards={learnCards} />
  </section>
{/if}

<style>
  /* 구역·제목·배지는 보안 관제 화면의 기존 값과 같다(cms-uiux.md §7-4·§7-6) */
  .console-section { background: var(--cs-white); border-radius: var(--cms-radius-lg); padding: 34px 32px; }
  .head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
  .learn-head { margin-bottom: 18px; }
  .head-act { margin-left: auto; }
  .title { font: var(--text-pc-menu-kr-20); color: var(--cs-dark); margin: 0; }
  /* 숫자만 담는 원형 배지 — 뜻은 aria-label·title 로 남긴다 */
  .count-badge.num { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 32px; height: 32px; padding: 0 4px; line-height: 1; font-variant-numeric: tabular-nums; }
  .count-badge {
    background: var(--cs-lilac); color: var(--cs-purple); font: var(--text-pc-body-14); font-weight: 700;
    padding: 2px 10px; border-radius: var(--radius-full); white-space: nowrap;
  }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 8px; border-radius: var(--radius-sm);
    font: var(--text-pc-script-12); white-space: nowrap; line-height: 1.6;
  }
  .badge-error { background: rgba(255,53,53,0.10); color: var(--cs-red-badge); }
  .badge-warn  { background: rgba(255,69,0,0.08);  color: var(--cs-orange); }
  .badge-ok    { background: rgba(16,185,129,0.12); color: var(--cs-success-light); }
  .no-data { text-align: center; padding: 32px 20px; font: var(--text-m-script-14); color: var(--cs-text-light); margin: 0; }

  /* 접힌 한 줄 목록 — 머리 줄(접속지·등급·시각) 오른쪽에 버튼 묶음. 고른 줄만 펼쳐 설명과 버튼 줄을 아래에 보인다 */
  .cards { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .card { background: var(--cs-surface-gray); border-radius: var(--cms-radius-sm); overflow: hidden; display: flex; flex-wrap: wrap; align-items: center; }
  .card-pick { flex: 1 1 240px; min-width: 0; cursor: pointer; }
  .card-open .card-pick, .card-open .acts { flex-basis: 100%; }
  /* 펼친 줄의 버튼 묶음도 접힌 줄과 같은 오른쪽 자리 */
  .card-open .acts { justify-content: flex-end; }
  /* 접힌 줄은 줄 전체가 등급 색 면 — 머리 줄 면은 겹치지 않게 비운다 */
  .card.tone-error:not(.card-open) { background: rgba(255,53,53,0.10); }
  .card.tone-warn:not(.card-open) { background: rgba(255,69,0,0.08); }
  .card.tone-quiet:not(.card-open) { background: var(--cs-lilac); }
  .card:not(.card-open) .card-head { background: transparent; }
  /* 폭이 좁아 아래 줄로 내려가도 오른쪽에 붙는다 */
  .card:not(.card-open) .acts { margin-left: auto; gap: 12px; padding: 10px 20px 10px 12px; }
  /* 접힌 줄의 버튼은 폭을 줄인다(좌우 여백 20px → 12px, 가로폭 약 20% 축소) */
  .card:not(.card-open) .btn { padding: 0 12px; }
  .card:not(.card-open) .btn-quiet { background: var(--cs-white); }
  .card:not(.card-open) .btn-quiet:hover { background: var(--cs-purple-op10); }
  /* 머리 줄(접속지·등급·시각)은 등급 색 면의 바 — 배지와 같은 색 토큰 */
  .card-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 18px; }
  .head-error { background: rgba(255,53,53,0.10); }
  .head-warn  { background: rgba(255,69,0,0.08); }
  .head-quiet { background: var(--cs-lilac); }
  .card-head .badge { background: var(--cs-white); }
  .card-on .head-quiet { background: var(--cs-white); }
  /* 줄 선택 — 머리 줄이 버튼이고, 누르는 범위는 설명 줄까지(버튼 묶음 제외) */
  .card-head-btn { width: 100%; border: none; text-align: left; cursor: pointer; }
  .card-on { background: var(--cs-lilac); }
  /* 선택된 카드 위에서는 같은 색 버튼이 묻히지 않게 흰 면으로 */
  .card-on .btn-quiet { background: var(--cs-white); }
  .card-on .btn-quiet:hover { background: var(--cs-purple-op10); }

  /* 목록 + 우측 상세 패널 (cms-uiux.md §1 목록카드+DetailPanel 4:6, 패널은 상품목록 정본처럼 화면에 붙어 따라온다) */
  .content-area { display: flex; gap: 16px; min-height: 0; margin-top: 24px; }
  .content-area > .cards { flex: 4; min-width: 0; align-content: start; }
  .detail-panel-wrap { flex: 6; min-width: 0; position: sticky; top: 16px; align-self: flex-start; }
  .panel {
    max-height: calc(100vh - 126px); overflow: hidden; display: flex; flex-direction: column;
    background: var(--cs-white); border-radius: var(--cms-radius-md); box-shadow: 0px 1px 4px rgba(0,0,0,0.06);
  }
  .panel-header { flex-shrink: 0; display: flex; align-items: center; gap: 8px; padding: 16px 20px 0; }
  .panel-title { font: var(--text-pc-body-14); color: var(--cs-text); overflow-wrap: anywhere; }
  .panel-body { flex: 1; min-height: 0; overflow-y: auto; display: block; padding: 16px 20px 20px; }
  .close-btn {
    margin-left: auto; flex-shrink: 0;
    width: 28px; height: 28px; min-height: 28px;
    display: flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--radius-sm);
    color: var(--cs-text-light); font-size: 14px; cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .close-btn:hover { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }
  .ip { font: var(--text-pc-body-14); color: var(--cs-text); overflow-wrap: anywhere; }
  /* 접힌 줄의 한 줄 요약(무슨 일) — 남는 폭만 쓰고 넘치면 말줄임 */
  .brief { flex: 1 1 0; min-width: 0; margin-left: 8px; font: var(--text-pc-script-12); color: var(--cs-text-mid); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .when { margin-left: auto; font: var(--text-pc-script-12); color: var(--cs-text-mid); white-space: nowrap; }
  .facts { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 2px 8px; margin: 10px 18px 0; }
  .facts dt { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .facts dd { margin: 0; font: var(--text-pc-script-12); color: var(--cs-text); }
  .acts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: auto; padding: 12px 18px 14px; }
  .done { font: var(--text-pc-script-12); font-weight: 700; color: var(--cs-purple-dark); }

  /* 액션 소형 (cms-uiux.md §0-10 actionSave 34px) — 상태는 배경색으로만 */
  .btn {
    height: 34px; padding: 0 20px; border: none; border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12); font-weight: 700; line-height: 1; cursor: pointer; white-space: nowrap; transition: background 0.15s;
  }
  .btn-main { background: var(--crazy-shot-purple-100); color: var(--cs-white); }
  .btn-main:hover { background: var(--crazy-shot-purple-80); }
  .btn-danger { background: var(--cs-chat-in-bg); color: var(--cs-red-badge); }
  .btn-danger:hover { background: rgba(255,53,53,0.10); }
  .btn-quiet { background: var(--cs-lilac); color: var(--cs-purple-dark); }
  .btn-quiet:hover { background: var(--cs-purple-op10); }

  .legend { display: inline-flex; align-items: center; gap: 6px; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .lg-band { width: 14px; height: 10px; border-radius: 2px; background: rgba(59,47,138,0.12); }
  .lg-line { width: 14px; height: 2px; background: var(--cs-purple); }
  .chart { position: relative; height: 140px; }
  .chart svg { display: block; width: 100%; height: 100%; overflow: visible; }
  .band { fill: rgba(59,47,138,0.12); }
  .line { fill: none; stroke: var(--cs-purple); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
  .spike-dot { position: absolute; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: var(--radius-full); background: var(--cs-red-badge); }
  .spike-text { position: absolute; transform: translate(10px, -50%); font: var(--text-pc-script-12); line-height: 1; color: var(--cs-red-badge); white-space: nowrap; }
  .spike-text.flip { transform: translate(calc(-100% - 10px), -50%); }
  .axis { display: flex; justify-content: space-between; margin: 6px 0 0; font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .note { margin: 6px 0 0; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
</style>
