<script lang="ts">
  // 보안 관제 — 외부 AI·자동화 공격 탐지 현황 · 차단 관리 · 설정. 열람 manager 이상, 차단·해제·설정은 마스터(superadmin)만.
  import { enhance } from '$app/forms'
  import { goto, invalidateAll } from '$app/navigation'
  import CmsKpiGrid from '$lib/components/cms/CmsKpiGrid.svelte'
  import { guardOffWarnings } from '$lib/utils/guardOffWarnings'
  import { csToast } from '$lib/utils/toast'
  import type { SubmitFunction } from '@sveltejs/kit'
  import type { PageData } from './$types'

  interface Props { data: PageData }
  let { data }: Props = $props()

  const CATEGORY_LABEL: Record<string, string> = {
    probe: '숨은 경로 탐색',
    scanner: '공격 도구·빈 접속정보',
    ai_agent: 'AI·자동화 접속',
    injection: '공격 문자열',
    login_attack: '로그인 공격',
    prompt_injection: 'AI 채팅 조작',
    abuse: '기능 남용·폭주',
    blocked: '차단 후 재시도',
  }
  const PERIODS: Array<{ hours: number; label: string }> = [
    { hours: 24, label: '24시간' },
    { hours: 168, label: '7일' },
    { hours: 336, label: '14일' }, // 탐지 기록 보관 기간(14일)과 같다
  ]
  const ALERT_KIND_LABEL: Record<string, string> = { attack: '경보', summary: '요약', test: '시험' }
  const ALERT_KIND_BADGE: Record<string, string> = { attack: 'badge-error', summary: 'badge-warn', test: 'badge-info' }
  /** 경보가 일부 관리자에게 닿지 못할 수 있는 상태 안내 */
  const alertWarnings = $derived.by(() => {
    const s = data.alert?.status
    if (!s) return [] as string[]
    const out: string[] = []
    if (s.recipients === 0) out.push('경보를 받을 매니저 이상 계정이 없습니다.')
    if (!s.smsConfigured) out.push('문자 발송 설정이 없어 문자 경보는 나가지 않습니다.')
    else if (s.smsCapExceeded) out.push(`문자 수신 대상이 너무 많아(${s.withPhone}명) 문자 경보는 나가지 않습니다.`)
    else if (s.recipients > 0 && s.withPhone < s.recipients) out.push(`휴대폰 번호가 없는 계정 ${s.recipients - s.withPhone}명은 문자 경보를 받지 못합니다.`)
    return out
  })
  /** 꺼져 있는 방어 항목 — 화면 맨 위에 알린다 */
  const offWarnings = $derived(guardOffWarnings({
    enabled: data.settings?.enabled ?? null,
    autoBlock: data.settings?.autoBlock ?? null,
    rateLimitEnabled: data.settings ? data.rateLimitEnabled : null,
    alert: data.alert?.settings ?? null,
  }))
  const SEVERITY_LABEL = ['정보', '낮음', '주의', '위험']
  const SEVERITY_BADGE = ['badge-info', 'badge-info', 'badge-warn', 'badge-error']

  const maxCategory = $derived(Math.max(1, ...data.summary.by_category.map((c) => c.events)))
  const maxTimeline = $derived(Math.max(1, ...data.summary.timeline.map((t) => t.events)))

  const kst = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  const kstHour = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', hour12: false })
  function fmt(dt: string | null, f: Intl.DateTimeFormat = kst): string {
    if (!dt) return '-'
    const d = new Date(dt)
    return Number.isNaN(d.getTime()) ? '-' : f.format(d)
  }
  function expiresLabel(exp: string | null): string {
    return exp ? `${fmt(exp)}까지` : '해제 전까지'
  }

  function selectPeriod(hours: number): void {
    void goto(`?hours=${hours}`, { keepFocus: true, noScroll: true })
  }

  const submit: SubmitFunction = () => {
    return async ({ result, update }) => {
      if (result.type === 'success') {
        const msg = (result.data as { message?: string } | undefined)?.message
        csToast.success(msg ?? '처리했습니다.')
        await invalidateAll()
      } else if (result.type === 'failure') {
        csToast.error((result.data as { error?: string } | undefined)?.error ?? '처리하지 못했습니다.')
      } else {
        await update()
      }
    }
  }

  let blockIpInput = $state('')

  /** 수동 차단 폼 — 성공했을 때만 입력칸을 비운다(실패하면 입력값 유지) */
  const submitManualBlock: SubmitFunction = () => {
    return async ({ result, update }) => {
      if (result.type === 'success') {
        csToast.success((result.data as { message?: string } | undefined)?.message ?? '처리했습니다.')
        blockIpInput = ''
        await invalidateAll()
      } else if (result.type === 'failure') {
        csToast.error((result.data as { error?: string } | undefined)?.error ?? '처리하지 못했습니다.')
      } else {
        await update()
      }
    }
  }
</script>

<svelte:head><title>보안 관제 — CMS</title></svelte:head>

<div class="page-wrap">
  <div class="sections">
    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">보안 관제</h2>
        <span class="section-badge">차단 중 {data.blocks.length}곳</span>
      </div>
      {#each offWarnings as w (w)}
        <p class="error-bar" role="alert">{w}</p>
      {/each}
      <div class="filter-row" role="tablist" aria-label="집계 기간">
        {#each PERIODS as p (p.hours)}
          <button type="button" role="tab" aria-selected={data.hours === p.hours} class="filter-tab" class:active={data.hours === p.hours} onclick={() => selectPeriod(p.hours)}>{p.label}</button>
        {/each}
      </div>

      {#if data.loadError}
        <p class="error-bar" role="alert">{data.loadError}</p>
      {/if}

      <CmsKpiGrid columns={3} cards={[
        { label: '탐지된 징후', value: data.summary.total.toLocaleString(), unit: '건', tone: 'primary', sub: `접속지 ${data.summary.unique_ips.toLocaleString()}곳` },
        { label: '위험 등급', value: data.summary.high_severity.toLocaleString(), unit: '건', tone: data.summary.high_severity > 0 ? 'danger' : 'neutral', sub: '공격 도구·공격 문자열 등' },
        { label: '자동 차단', value: data.summary.auto_blocks.toLocaleString(), unit: '건', tone: data.summary.auto_blocks > 0 ? 'warn' : 'neutral', sub: `현재 차단 중 ${data.summary.active_blocks.toLocaleString()}곳` },
      ]} />
    </section>

    <section class="setting-section">
      <h3 class="sub-title">유형별 · 시간대별</h3>
      <div class="two-col">
        <div>
          {#if data.summary.by_category.length === 0}
            <p class="no-data">탐지된 징후가 없습니다.</p>
          {:else}
            <ul class="bar-list">
              {#each data.summary.by_category as c (c.category)}
                <li class="bar-row">
                  <span class="bar-label">{CATEGORY_LABEL[c.category] ?? c.category}</span>
                  <span class="bar-track"><span class="bar-fill" style:width="{Math.max(3, (c.events / maxCategory) * 100)}%"></span></span>
                  <span class="bar-num">{c.events.toLocaleString()}건 · {c.ips.toLocaleString()}곳</span>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
        <div>
          {#if data.summary.timeline.length === 0}
            <p class="no-data">기록이 없습니다.</p>
          {:else}
            <div class="timeline" role="img" aria-label="시간대별 탐지 건수">
              {#each data.summary.timeline as t (t.bucket)}
                <span class="tl-col" title="{fmt(t.bucket, kstHour)} · {t.events}건">
                  <span class="tl-bar" class:high={t.high > 0} style:height="{Math.max(4, (t.events / maxTimeline) * 100)}%"></span>
                </span>
              {/each}
            </div>
            <p class="tl-axis"><span>{fmt(data.summary.timeline[0].bucket, kstHour)}</span><span>{fmt(data.summary.timeline[data.summary.timeline.length - 1].bucket, kstHour)}</span></p>
          {/if}
        </div>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="sub-title">위험 접속지 상위</h3>
      {#if data.summary.top_ips.length === 0}
        <p class="no-data">기간 내 탐지된 접속지가 없습니다.</p>
      {:else}
        <div class="rt-list">
          <div class="rt-row rt-head ip-row"><span>접속지</span><span>점수</span><span>건수</span><span>유형</span><span>마지막 탐지</span><span></span></div>
          {#each data.summary.top_ips as r (r.ip)}
            <div class="rt-row ip-row">
              <span class="mono">{r.ip}</span>
              <span class="strong">{r.score}</span>
              <span>{r.events}건</span>
              <span class="chips">{#each r.categories as c (c)}<span class="chip">{CATEGORY_LABEL[c] ?? c}</span>{/each}</span>
              <span>{fmt(r.last_at)}</span>
              <span class="row-act">
                {#if r.blocked}
                  <span class="badge badge-error">차단 중</span>
                {:else if data.canManage}
                  <form method="POST" action="?/block" use:enhance={submit}>
                    <input type="hidden" name="ip" value={r.ip} />
                    <input type="hidden" name="minutes" value="1440" />
                    <input type="hidden" name="reason" value="대시보드에서 수동 차단(점수 {r.score})" />
                    <button type="submit" class="btn-mini">24시간 차단</button>
                  </form>
                {/if}
              </span>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <section class="setting-section">
      <h3 class="sub-title">차단 목록</h3>
      {#if data.blocks.length === 0}
        <p class="no-data">현재 차단 중인 접속지가 없습니다.</p>
      {:else}
        <div class="rt-list">
          <div class="rt-row rt-head blk-row"><span>접속지</span><span>구분</span><span>사유</span><span>기간</span><span></span></div>
          {#each data.blocks as b (b.ip)}
            <div class="rt-row blk-row">
              <span class="mono">{b.ip}</span>
              <span><span class="badge {b.source === 'auto' ? 'badge-warn' : 'badge-info'}">{b.source === 'auto' ? '자동' : '수동'}</span></span>
              <span class="reason">{b.reason ?? '-'}</span>
              <span>{expiresLabel(b.expiresAt)}</span>
              <span class="row-act">
                {#if data.canManage}
                  <form method="POST" action="?/unblock" use:enhance={submit}>
                    <input type="hidden" name="ip" value={b.ip} />
                    <button type="submit" class="btn-mini">해제</button>
                  </form>
                {/if}
              </span>
            </div>
          {/each}
        </div>
      {/if}

      {#if data.canManage}
        <form class="inline-form" method="POST" action="?/block" use:enhance={submitManualBlock}>
          <input class="field" name="ip" placeholder="차단할 IP 주소" bind:value={blockIpInput} maxlength="64" autocomplete="off" required />
          <select class="field" name="minutes" aria-label="차단 기간">
            <option value="60">1시간</option>
            <option value="1440" selected>24시간</option>
            <option value="10080">7일</option>
            <option value="0">해제 전까지</option>
          </select>
          <input class="field grow" name="reason" placeholder="사유(선택)" maxlength="200" autocomplete="off" />
          <button type="submit" class="btn-primary">수동 차단</button>
        </form>
      {/if}
    </section>

    <section class="setting-section">
      <h3 class="sub-title">최근 탐지 기록</h3>
      {#if data.events.length === 0}
        <p class="no-data">탐지 기록이 없습니다.</p>
      {:else}
        <div class="rt-list">
          <div class="rt-row rt-head ev-row"><span>시각</span><span>접속지</span><span>유형</span><span>징후</span><span>등급</span><span>경로</span></div>
          {#each data.events as e (e.id)}
            <div class="rt-row ev-row">
              <span>{fmt(e.created_at)}</span>
              <span class="mono">{e.ip_address}</span>
              <span>{CATEGORY_LABEL[e.category] ?? e.category}</span>
              <span class="mono small">{e.signature}</span>
              <span><span class="badge {SEVERITY_BADGE[e.severity] ?? 'badge-info'}">{SEVERITY_LABEL[e.severity] ?? '-'}</span></span>
              <span class="reason mono small">{e.path ?? '-'}</span>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    {#if data.alert}
      <section class="setting-section">
        <div class="section-head alert-head">
          <h3 class="sub-title flat">긴급 경보</h3>
          {#if data.alert.status}<span class="section-badge">수신 {data.alert.status.recipients}명</span>{/if}
          {#if data.canManage}
            <form class="head-act" method="POST" action="?/testAlert" use:enhance={submit}>
              <button type="submit" class="btn-mini on-white">내게 시험 발송</button>
            </form>
          {/if}
        </div>
        {#each alertWarnings as w (w)}
          <p class="error-bar" role="alert">{w}</p>
        {/each}
        {#if data.alert.logs.length === 0}
          <p class="no-data">발송된 경보가 없습니다.</p>
        {:else}
          <div class="rt-list">
            <div class="rt-row rt-head al-row"><span>시각</span><span>구분</span><span>유형</span><span>접속지</span><span>전달</span></div>
            {#each data.alert.logs as a (a.id)}
              <div class="rt-row al-row">
                <span>{fmt(a.created_at)}</span>
                <span><span class="badge {ALERT_KIND_BADGE[a.kind] ?? 'badge-info'}">{ALERT_KIND_LABEL[a.kind] ?? a.kind}</span></span>
                <span>{a.reason === 'auto_block' ? '자동 차단 · ' : ''}{a.category ? (CATEGORY_LABEL[a.category] ?? a.category) : '-'}</span>
                <span class="mono">{a.ip_masked ?? '-'}</span>
                <span>푸시 {a.push_sent} · 문자 {a.sms_sent} / 수신 {a.recipient_count}명{a.failed > 0 ? ` · 실패 ${a.failed}` : ''}</span>
              </div>
            {/each}
          </div>
        {/if}
        <form class="settings-form alert-form" method="POST" action="?/saveAlertSettings" use:enhance={submit}>
          <label class="check"><input type="checkbox" name="alert_enabled" checked={data.alert.settings.enabled} disabled={!data.canManage} /> 공격 의심 시 매니저 이상 전원에게 경보</label>
          <label class="check"><input type="checkbox" name="alert_push" checked={data.alert.settings.push} disabled={!data.canManage} /> 푸시</label>
          <label class="check"><input type="checkbox" name="alert_sms" checked={data.alert.settings.sms} disabled={!data.canManage} /> 문자</label>
          <div class="num-grid">
            <label>같은 접속지 재경보 간격(분)<input class="field" type="number" name="alert_cooldown_minutes" min="10" max="1440" value={data.alert.settings.cooldownMinutes} disabled={!data.canManage} /></label>
          </div>
          {#if data.canManage}
            <div><button type="submit" class="btn-primary">경보 설정 저장</button></div>
          {/if}
        </form>
      </section>
    {/if}

    {#if data.settings}
      <section class="setting-section">
        <h3 class="sub-title">방어 설정</h3>
        <form class="settings-form" method="POST" action="?/saveSettings" use:enhance={submit}>
          <label class="check"><input type="checkbox" name="enabled" checked={data.settings.enabled} disabled={!data.canManage} /> 보안 관제 사용</label>
          <label class="check"><input type="checkbox" name="auto_block" checked={data.settings.autoBlock} disabled={!data.canManage} /> 위험 접속지 자동 차단</label>
          <input type="hidden" name="rate_limit_field" value="1" />
          <label class="check"><input type="checkbox" name="rate_limit_enabled" checked={data.rateLimitEnabled} disabled={!data.canManage} /> 요청 횟수 제한 사용</label>
          <div class="num-grid">
            <label>차단 기준 점수<input class="field" type="number" name="block_threshold" min="20" max="1000" value={data.settings.blockThreshold} disabled={!data.canManage} /></label>
            <label>점수 합산 구간(분)<input class="field" type="number" name="window_minutes" min="1" max="120" value={data.settings.windowMinutes} disabled={!data.canManage} /></label>
            <label>자동 차단 시간(분)<input class="field" type="number" name="block_minutes" min="1" max="10080" value={data.settings.blockMinutes} disabled={!data.canManage} /></label>
          </div>
          <label class="block-label">예외 IP (쉼표·줄바꿈으로 구분, 차단하지 않음)
            <textarea class="field" name="allow_ips" rows="2" disabled={!data.canManage}>{data.settings.allowIps.join(', ')}</textarea>
          </label>
          {#if data.canManage}
            <div><button type="submit" class="btn-primary">설정 저장</button></div>
          {/if}
        </form>
      </section>
    {/if}
  </div>
</div>

<style>
  .page-wrap { flex: 1; overflow-y: auto; padding: 32px 16px; min-width: 0; }
  .sections { display: flex; flex-direction: column; gap: 32px; }
  .setting-section { background: var(--cs-white); border-radius: var(--cms-radius-lg); padding: 34px 32px; }
  .section-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
  .section-title { font: var(--text-pc-menu-kr-20); color: var(--cs-dark); margin: 0; }
  .sub-title { font: var(--text-pc-menu-kr-20); color: var(--cs-dark); margin: 0 0 18px; }
  .section-badge {
    background: var(--cs-lilac); color: var(--cs-purple); font: var(--text-pc-body-14); font-weight: 700;
    padding: 2px 10px; border-radius: var(--radius-full); white-space: nowrap;
  }
  .error-bar {
    background: var(--cs-bg-error); border-left: 3px solid var(--cs-red-badge); border-radius: var(--radius-sm);
    padding: 8px 12px; font: var(--text-m-script-12); color: var(--cs-error); margin: 12px 0;
  }
  .no-data { text-align: center; padding: 32px 20px; font: var(--text-m-script-14); color: var(--cs-text-light); margin: 0; }
  .filter-row { display: flex; gap: 0; margin: 0 0 20px; border-bottom: 1px solid #ECEBF4; }
  .filter-tab {
    width: 96px; height: 40px; background: transparent; border: none; border-bottom: 2px solid transparent;
    font: var(--text-pc-body-14); color: var(--cs-text-mid); cursor: pointer; transition: color 0.12s, border-color 0.12s;
  }
  .filter-tab:hover { color: var(--cs-text); }
  .filter-tab.active { color: var(--cs-purple); border-bottom-color: var(--cs-purple); font-weight: 700; }

  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; }
  @media (max-width: 900px) { .two-col { grid-template-columns: 1fr; } }
  .bar-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
  .bar-row { display: grid; grid-template-columns: 130px 1fr 110px; align-items: center; gap: 10px; font: var(--text-pc-body-14); color: var(--cs-text); }
  .bar-track { height: 10px; background: var(--cs-surface-gray); border-radius: var(--radius-full); overflow: hidden; }
  .bar-fill { display: block; height: 100%; background: var(--cs-purple); border-radius: var(--radius-full); }
  .bar-num { text-align: right; color: var(--cs-text-mid); font: var(--text-pc-script-12); white-space: nowrap; }
  .timeline { display: flex; align-items: flex-end; gap: 3px; height: 140px; }
  .tl-col { flex: 1; height: 100%; display: flex; align-items: flex-end; min-width: 2px; }
  .tl-bar { display: block; width: 100%; background: var(--cs-purple); border-radius: 2px 2px 0 0; }
  .tl-bar.high { background: var(--cs-red-badge); }
  .tl-axis { display: flex; justify-content: space-between; margin: 6px 0 0; font: var(--text-pc-script-12); color: var(--cs-text-light); }

  .rt-list { display: flex; flex-direction: column; gap: 6px; overflow-x: auto; }
  .rt-row {
    display: grid; align-items: center; gap: 12px; min-width: 760px;
    padding: 10px 18px; background: var(--cs-surface-gray); border-radius: var(--cms-radius-sm);
    font: var(--text-pc-body-14); color: var(--cs-text);
  }
  .rt-head { background: transparent; color: var(--cs-text-mid); padding-top: 0; padding-bottom: 0; }
  .ip-row { grid-template-columns: 150px 60px 70px 1.6fr 110px 110px; }
  .blk-row { grid-template-columns: 150px 70px 1.6fr 160px 80px; }
  .ev-row { grid-template-columns: 110px 140px 130px 190px 70px 1fr; }
  .al-row { grid-template-columns: 110px 70px 1.2fr 150px 1.6fr; }
  .alert-head { margin-bottom: 18px; }
  .sub-title.flat { margin: 0; }
  .head-act { margin: 0 0 0 auto; }
  .alert-form { margin-top: 24px; }
  .mono { font-family: monospace; }
  .small { font-size: 12px; }
  .strong { font-weight: 700; }
  .reason { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { background: var(--cs-white); border-radius: var(--radius-sm); padding: 1px 8px; font: var(--text-pc-script-12); color: var(--cs-text-mid); white-space: nowrap; }
  .row-act { display: flex; justify-content: flex-end; }
  .row-act form { margin: 0; }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 8px; border-radius: var(--radius-sm);
    font: var(--text-pc-script-12); white-space: nowrap; line-height: 1.6;
  }
  .badge-error { background: rgba(255,53,53,0.10); color: var(--cs-red-badge); }
  .badge-warn  { background: rgba(255,69,0,0.08);  color: var(--cs-orange); }
  .badge-info  { background: rgba(59,47,138,0.08); color: var(--cs-purple); }

  /* 초소형 라운드 버튼형 (cms-uiux.md §0-10-C) */
  .btn-mini {
    flex-shrink: 0; font-size: 11px; font-weight: 600; padding: 5px 10px; border: none; border-radius: var(--radius-full);
    background: var(--cs-white); color: var(--cs-text-mid); cursor: pointer; white-space: nowrap; transition: background 0.15s, color 0.15s;
  }
  .btn-mini.on-white { background: var(--cs-surface-gray); }
  .btn-mini:hover, .btn-mini.on-white:hover { background: var(--cs-text-mid); color: var(--cs-white); }
  /* CTA 기본 (cms-uiux.md §0-10 ctaPrimary 44px) */
  .btn-primary {
    height: 44px; padding: 0 30px; border: none; border-radius: var(--radius-md); background: var(--crazy-shot-purple-100);
    color: var(--cs-white); font: var(--text-pc-body-14); font-weight: 700; cursor: pointer; white-space: nowrap; transition: background 0.15s;
  }
  .btn-primary:hover { background: var(--crazy-shot-purple-80); }

  .inline-form { display: flex; gap: 10px; margin-top: 20px; flex-wrap: wrap; align-items: center; }
  .field {
    height: 44px; padding: 0 14px; border: none; border-radius: var(--radius-md); background: var(--cs-surface-gray);
    font: var(--text-pc-body-14); color: var(--cs-text); box-sizing: border-box;
  }
  textarea.field { height: auto; padding: 10px 14px; width: 100%; resize: vertical; }
  .field.grow { flex: 1; min-width: 180px; }
  .settings-form { display: flex; flex-direction: column; gap: 16px; max-width: 720px; }
  .check { display: flex; align-items: center; gap: 8px; font: var(--text-pc-body-14); color: var(--cs-text); }
  .num-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  @media (max-width: 700px) { .num-grid { grid-template-columns: 1fr; } }
  .num-grid label, .block-label { display: flex; flex-direction: column; gap: 6px; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .num-grid .field { width: 100%; }
</style>
