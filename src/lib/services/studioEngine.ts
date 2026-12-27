/**
 * 크레이지 스튜디오 변환 엔진 — ffmpeg.wasm(싱글 스레드)을 브라우저 안에서만 실행한다. 파일은 서버로 보내지 않는다.
 * 미리보기·정보 읽기·변환이 함께 쓰므로 작업을 한 번에 하나씩 순서대로 실행한다.
 * 원본: CRAZYSHOT Media Studio 아트팩트의 core.js Engine.
 */
import type { FFmpeg } from '@ffmpeg/ffmpeg'
import coreURL from '@ffmpeg/core?url'
import wasmURL from '@ffmpeg/core/wasm?url'

export type EngineStatus = 'wait' | 'ok' | 'err'

export interface EngineInput {
  path: string
  cleanup: () => Promise<void>
}

type LogListener = (message: string) => void

export function createStudioEngine(onState: (status: EngineStatus, text: string) => void) {
  let ff: FFmpeg | null = null
  let ready = false
  let disposed = false
  let logFn: LogListener | null = null
  let chain: Promise<unknown> = Promise.resolve()
  let epoch = 0
  let waiters: (() => void)[] = []
  let seq = 0

  async function load(): Promise<void> {
    ready = false
    onState('wait', '로딩 중 (처음 한 번 약 32MB)')
    try {
      const { FFmpeg } = await import('@ffmpeg/ffmpeg')
      if (disposed) return
      const next = new FFmpeg()
      ff = next
      next.on('log', ({ message }) => logFn?.(message))
      await next.load({ coreURL, wasmURL })
      if (ff !== next) return
      ready = true
      onState('ok', '준비 완료')
      waiters.splice(0).forEach((resolve) => resolve())
    } catch (error) {
      if (!disposed) onState('err', `로딩 실패: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const whenReady = (): Promise<void> => (ready ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve)))

  function run<T>(job: (ffmpeg: FFmpeg, setLog: (fn: LogListener) => void) => Promise<T>): Promise<T> {
    const next = chain.then(async () => {
      await whenReady()
      try {
        return await job(ff as FFmpeg, (fn) => (logFn = fn))
      } finally {
        logFn = null
      }
    })
    chain = next.catch(() => undefined)
    return next
  }

  function terminate(): void {
    try {
      ff?.terminate()
    } catch {
      // 이미 종료된 엔진
    }
    ff = null
    ready = false
    logFn = null
  }

  /** 진행 중인 작업을 강제로 멈추고 엔진을 다시 준비한다(메모리도 함께 해제) */
  function restart(): Promise<void> {
    terminate()
    chain = Promise.resolve()
    epoch++
    return load()
  }

  function dispose(): void {
    disposed = true
    epoch++
    terminate()
  }

  /** 입력 파일을 엔진 안에서 읽게 연결한다(파일 전체를 복사하지 않는 WORKERFS 우선, 안 되면 복사) */
  async function attach(ffmpeg: FFmpeg, file: File): Promise<EngineInput> {
    const n = ++seq
    const dir = `/in${n}`
    try {
      await ffmpeg.createDir(dir)
      // 타입 정의의 열거형은 패키지 입구에서 내보내지 않는다 — mount 의 첫 인자 타입을 빌려 쓴다
      await ffmpeg.mount('WORKERFS' as Parameters<FFmpeg['mount']>[0], { files: [file] }, dir)
      return {
        path: `${dir}/${file.name}`,
        cleanup: async () => {
          await ffmpeg.unmount(dir).catch(() => undefined)
          await ffmpeg.deleteDir(dir).catch(() => undefined)
        },
      }
    } catch {
      const ext = file.name.match(/\.[^.]+$/)?.[0] ?? '.bin'
      const path = `in_${n}${ext}`
      await ffmpeg.writeFile(path, new Uint8Array(await file.arrayBuffer()))
      return {
        path,
        cleanup: async () => {
          await ffmpeg.deleteFile(path).catch(() => undefined)
        },
      }
    }
  }

  return {
    load,
    run,
    restart,
    dispose,
    attach,
    get ready() {
      return ready
    },
    get epoch() {
      return epoch
    },
  }
}

export type StudioEngine = ReturnType<typeof createStudioEngine>
