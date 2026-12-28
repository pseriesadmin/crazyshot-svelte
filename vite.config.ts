/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';

// 개발 서버 첫 로딩 멈춤 방지(2026-12-10). SvelteKit 의 paths/internal/client.js 는 개발 전역값(__SVELTEKIT_PAYLOAD__)을
// 읽는데, 그 값을 심는 @vite/env 를 직접 불러오지 않아 로딩 순서에 따라 ReferenceError 로 화면이 반응하지 않았다.
// 개발 서버에서만 적용 — 빌드는 컴파일 때 치환되므로 해당 없음.
function ensureDevEnvFirst(): Plugin {
	return {
		name: 'crazyshot:dev-env-first',
		apply: 'serve',
		transform(code, id) {
			if (!id.includes('/@sveltejs/kit/src/runtime/app/paths/internal/client.js')) return;
			return { code: `import '@vite/env';\n${code}`, map: null };
		}
	};
}

export default defineConfig({
	plugins: [ensureDevEnvFirst(), sveltekit()],
	// 크레이지 스튜디오(/studio) 변환 엔진은 내부에서 Web Worker 를 만들므로 개발 서버의 사전 번들 대상에서 뺀다(빼지 않으면 worker.js 를 못 찾는다).
	optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
	server: {
		port: 5173,
		host: 'localhost'
	},
	test: {
		// memberCodeCombo.test.ts의 bulk_reissue_member_codes 테스트는 user_profiles 전체를
		// 대상으로 하는 시스템 전역 작업이라, payment.test.ts/contractSign.test.ts 등 다른
		// 통합테스트 파일이 동시에 ephemeral user를 만들고 지우면 경쟁 상태로 간헐적 실패가
		// 발생했다(2026-08-17 확인). 테스트 파일을 순차 실행해 원천 차단 — 전체 스위트가
		// 수 초 내로 끝나는 규모라 비용은 미미함.
		fileParallelism: false,
		// .claude/worktrees/**는 병렬 세션이 만든 별도 git worktree(각자 자기 복사본의
		// node_modules/소스를 가짐) — vitest 기본 include 패턴이 프로젝트 루트 전체를
		// 재귀 탐색해 이 경로의 구버전 테스트 파일까지 함께 실행시켜, 동일 테스트가 여러 번
		// 중복 실행되고 그 워크트리의 stale 코드 기준으로 실패하는 노이즈가 세션 내내 반복
		// 발생했다(CMS 전역 정밀검증 v3 STAGE 2 발견). 실제 프로젝트 코드는 항상 src/ 기준.
		// *.mount.test.ts는 jsdom 컴포넌트 전용 설정(vitest.component.config.ts, `npm run test:component`)으로만 실행한다.
		// 기본 설정에서는 Svelte가 서버 빌드로 해석돼 mount()가 실패하므로 제외한다.
		exclude: ['**/node_modules/**', '**/.git/**', '**/.claude/worktrees/**', '**/*.mount.test.ts', 'e2e/**']  // e2e/는 Playwright 전용(npm run test:e2e)
	}
});
