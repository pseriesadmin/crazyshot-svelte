# cms-3d-charts.md — 입체(3D) 원형·막대 그래프 제작 지침
# 정본 구현: `CmsStatRing3D.svelte` · `CmsStatBars3D.svelte` (`src/lib/components/cms/`) | 최초 적용: `/cms/set/security` 첫 섹션 | 2026-12-17

> 이 문서는 현재 구현된 두 컴포넌트의 **스타일·모션 값을 그대로 다른 화면·다른 그래프에 응용**하기 위한 지침이다.
> 값은 두 컴포넌트 소스에서 그대로 옮겼다. 값을 바꾸고 싶으면 먼저 Stephen에게 확인한다(임의 변경 금지).
> 기존 `CmsStatRing`·`CmsStatBars`(평면, `cms-uiux.md §7-17`)는 그대로 있다 — 이 3D 변형은 "필요한 화면에서만 쓰는 별도 변형"이다.

---

## 1. 언제 쓰나 / 언제 쓰지 않나

```
쓴다   : 대시보드 최상단 히어로 시각화(KPI 3~4칸), 구간 비율을 눈에 띄게 보여줄 때
쓰지 않는다: 표·목록 안의 작은 그래프, 한 화면에 3칸을 넘겨 여러 개(부하 — §8), 모바일 전용 화면(PC 전용으로 만들어졌고 모바일 검증 안 됨)
⛔ 차트 라이브러리 설치 금지 — 원형은 SVG, 막대는 HTML+CSS 만 쓴다
⛔ 신규 쿼리 금지 — 이미 불러온 값에서 파생해 넘긴다
```

---

## 2. 사용법 (두 컴포넌트는 같은 props — 서로 바꿔 끼울 수 있다)

```svelte
<script lang="ts">
  import CmsStatRing3D from '$lib/components/cms/CmsStatRing3D.svelte'
  import CmsStatBars3D from '$lib/components/cms/CmsStatBars3D.svelte'
</script>

<CmsStatRing3D
  segments={[{ label: 'AI·자동화 접속', value: 52, color: 'var(--cs-purple-light)' }, ...]}
  centerValue={80} unit="건" label="탐지된 징후" sub="접속지 29곳" />
```

| prop | 뜻 | 비고 |
|---|---|---|
| `segments` | `{label, value, color}[]` — `color`는 `var(--cs-*)` 토큰 문자열 | 값 0인 구간은 원형·막대(여러 개) 모두 그리지 않음 |
| `max` | 전체 기준값. 없거나 0이면 구간 합계 | 합계보다 크면 남는 만큼 빈 칸(원형은 빈 홈, 막대는 낮은 높이) |
| `centerValue` | 가운데(막대는 맨 위) 큰 숫자 — 값이 바뀌면 0.9초 카운트업 | |
| `unit` · `label` · `sub` · `note` | 단위 · 아래 제목 · 보조 2줄 | |
| `alert` | `true`면 위험 연출(붉은 빛·바닥 파동) | 위험 등급 카드처럼 1칸에만 |
| `size` | (원형만) 지름, 기본 236px | 링 굵기(36)·숫자(76)·튀어나오는 거리(11)·깊이(15)는 크기 비율(size÷236)로 함께 줄고 커진다. 236px에서는 기존과 동일. 대시보드 적용 값: 상담·오늘 통계 168px, 구독 200px |
| (비율 게이지로 쓸 때) | `segments=[{label,value:건수,color}]` + `max=분모` + `centerValue=건수` | 분모가 0이면 `value`를 0으로 넘겨 빈 링(가운데는 건수 그대로) |

- **구간 1개**(`segments.length === 1`): 원형은 비율 게이지, 막대는 가운데 굵은 막대 1개(너비 64px, 값·이름 글자 없음).
- **구간 여러 개**: 원형은 도넛(조각 사이 3px 틈), 막대는 막대 여러 개(너비 34px, 값 위·이름 아래).
- 색은 색마다 `color-mix`로 명암 단계를 만든다 — 구간 색에 토큰만 넘기면 된다(HEX 하드코딩 금지).

### 화면(페이지) 쪽에서 해야 하는 일 — 정본: `src/routes/cms/set/security/+page.svelte`

```
① 컴포넌트들을 감싸는 그리드(`.ring-grid`, 3열 `repeat(3, 1fr)` · gap 14px)에 "옆 카드 반응" CSS 를 둔다:
   .ring-grid:has(> :global(.raised)) > :global(:not(.raised)) { transform: scale(0.95); opacity: 0.7; }
   (한 카드가 `raised` 클래스를 가지면 나머지가 물러난다. Svelte 는 `:global()` 안에 선택자 2개를 허용하지 않으므로 위 모양 그대로 쓴다)
② 원형↔막대 보기 전환이 필요하면: `localStorage` 키 `cms.security.chartView`(`'ring' | 'bars'`, 기본 ring), 읽기·쓰기는 try/catch.
   화면 탭 이름은 "원형"·"막대"(`filter-tab`), 기간 탭 줄 오른쪽 끝(`margin-left:auto`).
③ 자동 갱신으로 값이 바뀌어도 컴포넌트를 다시 만들지 않는다(바뀐 값만 prop 으로 — 그래야 출렁임·카운트업이 동작한다).
```

---

## 3. 공통 뼈대 (원형·막대 동일)

```
카드(.s3d / .b3d)  배경 var(--cs-surface-gray) · 반경 var(--radius-lg)(20px) · padding 22px 16px 20px · gap 6px
                   perspective 800px · position relative · transition transform/opacity 0.3s ease
                   .raised → z-index 5 (확대된 그래프가 옆 카드·글자에 가려지지 않게)
stage              transform-style preserve-3d · transition transform 0.18s ease-out
floor-zone         높이 14px · margin-top(원형 -2px / 막대 4px) — 바닥 그림자 .floor 와 위험 파동 .wave 가 여기 있다
meta               제목(--text-pc-body-14, --cs-text) + 보조(--text-pc-script-12, --cs-text-mid)
                   margin-top 원형 22px(튀어나온 조각이 제목을 가리지 않게) / 막대 18px
숫자 폰트          var(--font-en-d-din)(숫자 전용 토큰) · weight 700 · tabular-nums
                   기본 76px — 자리수가 4 이상이면 floor(76 × 3 ÷ 자리수)로 줄인다(numSize)
배경 스타일        그래프 뒤에 받침 판·배경 막대를 두지 않는다(2026-12-17 Stephen 지시로 막대 배경 제거). 원형의 받침 판(plate)과 홈(groove)은 원형 전용 요소다
```

---

## 4. 모션 값 일람 (그대로 복사해 쓰는 표)

| 모션 | 값 | 비고 |
|---|---|---|
| 처음 열림(조각이 차례로 솟음) | 조각 `--i` × **140ms** 지연, 0.7s `cubic-bezier(0.22,1,0.36,1)` backwards | `intro` 클래스는 **2400ms 뒤 제거**(그 뒤 갱신엔 지연 없음) |
| 원형 rise | `opacity 0, translate(-18px,0) scale(0.94)` → `none` | 막대: `translateY(14px) scale(0.96)` → `none` |
| 채워지는 길이/높이 | 0 → 실제값, **1.1s** `cubic-bezier(0.22,1,0.36,1)` | 마운트 다음 프레임에 `ready = true`로 실제값을 넣어야 전환이 보인다 |
| 숫자 카운트업 | 900ms, ease-out cubic `1-(1-t)^3` | 값이 바뀔 때마다 이전 값에서 이어서 |
| 값 변경 출렁임(bump) | 해당 조각만 **750ms**, 0.7s `cubic-bezier(0.34,1.56,0.64,1)` | 원형 `scale(1→1.09→1)` / 막대 `scale(1→1.06→1)` (35% 지점이 정점) |
| 떠다님(float) | 5s ease-in-out infinite, `translateY(0 ↔ -3px)` | 원형은 `.ring-box`, 막대는 `.panel` |
| 바닥 그림자(floor) | 5s, `scaleX(1↔0.88)` + `opacity(1↔0.75)`, `blur(3px)`, 너비 62% | |
| 호버 확대 | 스프링 `cubic-bezier(0.34,1.56,0.64,1)` 0.32~0.38s | 원형 전체 `translateZ(60px) scale(1.25)` + drop-shadow(0 22px 20px .3) / 막대 그룹 `translateZ(40px) scale(1.04)` |
| 호버한 구간 | 원형: 바깥쪽으로 **11px**(조각 중앙 각도 방향) + `scale(1.12)` + drop-shadow(0 8px 6px .45) / 막대: 그 막대만 `translateZ(70px) translateY(-6px) scale(1.12)`(바닥 기준 확대) | 나머지 구간은 `opacity 0.4` |
| 호버 시 두께 | 두께 깊이 `--d` 1 → 원형 **1.8** / 막대 **2** | |
| 위험 연출 | glow: opacity 0.2↔1, 2.4s / wave 2개: `scale(0.6→1.9)`+`opacity(0.9→0)`, 2.4s ease-out, 둘째는 지연 1.2s | 원형 glow = 붉은 그림자 링, 막대 glow = 붉은 안개(radial-gradient) |
| 막대 훑는 빛 | 3.4s, `translateY(120% → -320%)`(아래→위), 막대마다 지연 `--i` × 0.5s | 막대 전용 |
| 원형 훑는 빛(sweep) | 5s linear, conic-gradient 회전, 링 띠 안에만 보이도록 마스크 | 원형 전용(필요 없으면 제거 가능 — 모션 1개 감소) |

**위험 연출·색 규칙**: 붉은색은 `rgba(255,53,53,…)`(= `--cs-red-badge`)로 통일, 위험 의미가 있는 칸에만 `alert`를 켠다.

---

## 5. 원형 그래프 — 입체를 만드는 법

```
구성(아래→위)   plate(받침 판, radial #fff→#e6e4f1) → groove(홈, 선 #cdc9e2→#f6f5fb, 굵기 = thickness) → dome(가운데 오목면) → arcs(조각들)
링 굵기         thickness = 36 (SVG stroke-width). 반지름 = (size - thickness) / 2 - 8
조각 그리기     원 1개 = 조각 1개. stroke-dasharray `길이 둘레` + stroke-dashoffset `-시작위치`. 전체 그룹을 rotate(-90°)해 12시에서 시작
두께(옆면)      같은 조각을 깊이별로 6겹 겹친다: LAYERS = [1, 0.84, 0.68, 0.52, 0.36, 0.2]
               각 겹 색 = color-mix(in srgb, 조각색 {48 + k×12}%, #0a0628), 위에 원래 색 원과 광택(shine) 원
               겹의 이동 = translate(oy·k·d·-1px, ox·k·d·1px) — 그룹이 -90° 돌아가 있어서 화면 (x,y)가 (-y, x)가 된다
               화면 기준 깊이 방향: sideX = -ry × 0.4, sideY = 15 + rx × 0.3 (px)
기본 기울임     .stage `--tilt: 24deg` → rotateX(rx + 24°) rotateY(ry). 마우스 기울임은 ±11°(rx·ry = (위치 비율 - 0.5) × 22)
광택(shine)     가로 방향 linearGradient: 0 → black .3, 0.5 → white 0, 1 → white .55 (그룹이 -90° 라 가로로 둬야 화면에서 위→아래)
구간 찾기       요소가 아니라 각도로 판정: 중심 거리가 반지름 안이면 그 각도가 속한 구간. 세로는 기울어 줄어든 만큼 b.width/b.height 로 보정
```

---

## 6. 막대 그래프 — 입체를 만드는 법

```
막대 1개(.bar)  앞면(.face) + 오른쪽 옆면(.bar::before) + 윗면(.bar::after) — 세 면을 CSS 로 만든다. 모서리는 모두 각지게(둥근 앞면 + 각진 옆면 = 깨져 보임)
깊이            --dx = --ox × --d (px), --dy = --oy × --d (px). 기본 ox = 10, oy = 8 → 앞면 오른쪽 위로 물러나 보이는 표준 입체 기둥
               옆면: width var(--dx) · height 100% · transform-origin left top · skewY(-atan2(oy, ox)) · 색 58%→34% + #0a0628
               윗면: height var(--dy) · width 100% · bottom 100% · skewX(-atan2(ox, oy)) · 색 40%→62% + #fff
앞면 색         위 color-mix 78% + #fff → 38% 구간색 → 아래 color-mix 78% + #0a0628 (180deg)
앞면 광택       ::before — 90deg: 왼쪽 white .42 → 24% .1 → 48% transparent → 오른쪽 #0a0628 .26 (왼쪽에서 빛을 받는 느낌)
막대 크기       너비 34px(여러 개) / 64px(1개) · 트랙 높이 124px · 막대 사이 gap 14px · 높이 = 값 ÷ 합계 × 100%, 값이 있는데 4% 미만이면 최소 4%
접촉 그림자     .track::after — 막대 바닥 아래 radial-gradient(rgba(16,11,50,.32)→transparent 70%), 높이 14px
값 숫자         막대 안(.bar > .r-val)에 absolute — bottom: calc(100% + var(--dy) + 6px) — 막대와 함께 오르내리고 튀어나온다. D-DIN 16px/700
이름            막대 아래, 12px, 2줄 말줄임, min-height 2.5em(1줄·2줄이어도 막대 바닥이 어긋나지 않게)
기본 자세       그룹 기울임 없음. 마우스 기울임도 쓰지 않는다(§7 떨림 원인) — 깊이는 고정값
```

---

## 7. 반드시 지킬 것 — 시행착오로 확정된 규칙

```
① 호버 판정은 "움직이지 않는 칸"으로 한다 (2026-12-17 떨림 사고)
   튀어나오는 막대·조각을 마우스가 맞혔는지로 판정하면, 요소가 움직이는 순간 판정이 풀렸다 다시 걸려 심하게 떨린다.
   막대: `.row, .row * { pointer-events: none }` + 포인터를 row 의 좌우(±7px)·상하(위 -40 / 아래 +8) 범위 좌표로 판정.
   원형: 각도 판정(요소 판정 아님). 어느 쪽이든 "구간 안쪽의 움직이는 요소를 판정 대상으로 삼지 않는다".
② 마우스를 따라 그래프를 기울이면 그 아래 요소가 움직여 같은 떨림이 난다 — 막대는 기울임을 끄고 깊이를 고정했다. 원형은 각도 판정이라 기울임 유지.
③ 막대의 3D 공간 연결: .panel · .rows · .row · .track 모두 `transform-style: preserve-3d`. 하나라도 빠지면 막대가 앞으로 안 나오고 평평하게 눌린다.
   perspective(800px)는 카드(.s3d/.b3d)에, 기울임은 stage 에 둔다.
④ 튀어나오는 건 "값 막대만" — 배경·이웃 막대는 같이 움직이지 않는다. 이웃은 opacity 0.4 로만 물러난다(뒤로 밀지 않는다).
⑤ 막대의 옆면·윗면은 앞면 바깥으로 뻗는다 — 앞면과 옆면·윗면의 모서리를 맞추지 못할 배경 요소(배경 막대 등)는 두지 않는다.
⑥ `$state(prop)` 초기화 금지(core-rules). 값 바뀜 감지는 이전 값 배열(prevVals)과 비교하는 $effect, bump 갱신은 untrack 으로(무한 루프 방지).
⑦ 버튼·그래프에 아웃라인(border) 추가 금지 — 면(fill)과 그림자로만 입체를 만든다.
⑧ 숫자는 반드시 D-DIN 토큰(`--font-en-d-din`). 색은 `var(--cs-*)` 토큰. 새 색 HEX 하드코딩 금지(그림자·광택용 rgba 는 위 표 값 그대로만).
```

---

## 8. 브라우저 부하 관리 — 새 그래프에도 그대로 적용 (필수)

```
· 화면 밖·가려진 탭이면 끝없는 모션을 멈춘다: IntersectionObserver + visibilitychange → `.idle` 클래스 → 모든 infinite 모션 animation-play-state: paused
· 포인터 이동은 rAF 로 프레임당 1회만 처리(pending 에 담아두고 apply). 기울임 값은 0.5° 단위로 반올림(불필요한 갱신 방지)
· 끝없이 도는 모션은 transform·opacity 만 바꾼다. 색·그림자·filter 를 계속 바꾸는 모션 금지(위험 연출도 glow/wave 요소의 opacity·transform 으로)
· `will-change`는 훑는 빛·glow·wave 에만(남발 금지)
· `prefers-reduced-motion: reduce` → infinite 모션 해제, wave 숨김, transition 해제, 카운트업은 즉시 값 표시
· 한 화면에 이 그래프를 3칸까지만(측정: 카드 3개·60fps 유지·긴 멈춤 0건, 원형 모션 12개/막대 17개, 요소 수 229/85개)
```

---

## 9. 새 그래프에 응용하기 (순서)

```
1) 같은 props(`StatRingSegment`)를 받게 만들어 원형·막대와 바꿔 끼울 수 있게 한다.
2) 카드 뼈대(§3)와 모션 표(§4)의 값을 그대로 복사한다 — 이름 접두사만 바꾼다(`.s3d-`/`.b3d-` → 새 이름, @keyframes 이름 충돌 주의. Svelte 가 스코프를 붙이므로 같은 이름이라도 컴포넌트마다 독립).
3) 입체 방식을 정한다 — 둥근 형태는 §5(겹치기), 각진 형태는 §6(면 3개). 새 형태의 윗면·옆면·두께 방향은 "앞면 오른쪽 위로 물러남"을 기본으로 한다.
4) 호버 판정은 §7-①(움직이지 않는 영역 기준)으로 만든다.
5) §8 부하 항목을 전부 넣는다. 구현 뒤 화면에서: 평소·마우스 이동 중 60fps / 길이 50ms 넘는 멈춤 0건 / 화면 밖에서 모션 정지 / 값 변경 시 출렁임 / 호버 가장자리 고정 시 구간 전환 0회를 확인한다.
```

---

## 10. GATE C 체크

```
[ ] 같은 props 로 원형·막대가 바뀌는가? 색은 토큰만인가?
[ ] 호버 판정이 움직이는 요소를 맞히는 방식이 아닌가? (가장자리에 마우스를 고정해도 구간이 안 바뀌는가)
[ ] .panel/.rows/.row/.track 에 preserve-3d 가 모두 있는가? 튀어나오는 건 값 막대/조각뿐인가?
[ ] 끝없는 모션이 transform·opacity 뿐인가? idle(화면 밖) 정지·reduced-motion 해제가 있는가?
[ ] 숫자가 D-DIN 토큰·76px 규칙(자리수 축소)인가? 아웃라인·차트 라이브러리를 쓰지 않았는가?
[ ] 한 화면에 3칸을 넘기지 않았는가?
```

*cms-3d-charts.md | 정본 코드가 바뀌면 이 문서의 값도 함께 갱신한다*
