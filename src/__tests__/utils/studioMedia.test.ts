import { describe, expect, it } from 'vitest'
import {
  createProgressParser,
  extOf,
  fileHealth,
  fmtDur,
  fmtSize,
  fmtTimecode,
  isAudioFile,
  isRawFile,
  isVideoFile,
  parseProbeLog,
} from '$lib/utils/studio/media'

const f = (name: string, type = '') => ({ name, type })

describe('파일 종류', () => {
  it('확장자나 MIME 으로 영상·소리를 가린다', () => {
    expect(isVideoFile(f('a.MTS'))).toBe(true)
    expect(isAudioFile(f('a.flac'))).toBe(true)
    expect(isVideoFile(f('a.txt'))).toBe(false)
    expect(isAudioFile(f('x', 'audio/mpeg'))).toBe(true)
    expect(isRawFile('A001.braw')).toBe(true)
    expect(extOf('a.mp4')).toBe('MP4')
    expect(extOf('a')).toBe('?')
  })
})

describe('표기', () => {
  it('용량·시간·타임코드', () => {
    expect(fmtSize(1_500_000_000)).toBe('1.50 GB')
    expect(fmtSize(2_300_000)).toBe('2.3 MB')
    expect(fmtSize(4_200)).toBe('4 KB')
    expect(fmtDur(75)).toBe('01:15')
    expect(fmtDur(3661)).toBe('1:01:01')
    expect(fmtDur(null)).toBe('—')
    expect(fmtTimecode(61.5, 30)).toBe('00:01:01:15')
  })
})

const LOG = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '/in1/a.mov':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 100000 kb/s
  Stream #0:0: Video: hevc (Main 10), yuv420p10le(tv), 3840x2160, 59.94 fps
  Stream #0:1: Audio: aac (LC), 48000 Hz, stereo, fltp`

describe('ffmpeg 로그 읽기', () => {
  it('컨테이너·길이·코덱·해상도를 뽑는다', () => {
    const m = parseProbeLog(LOG)
    expect(m).toMatchObject({ container: 'MOV', duration: 62.5, vcodec: 'HEVC', res: '3840×2160', fps: 59.94, tenbit: true, acodec: 'AAC', ainfo: '48kHz · stereo' })
  })

  it('깨진 파일의 오류 문구를 남긴다', () => {
    expect(parseProbeLog('moov atom not found').err).toBe('moov atom not found')
  })

  it('진행률은 Duration 대비 time= 값(최대 99.9)', () => {
    const seen: number[] = []
    const parse = createProgressParser((p) => seen.push(p))
    parse('Duration: 00:00:10.00, start')
    parse('frame= 1 time=00:00:02.50 bitrate')
    parse('time=00:00:20.00')
    expect(seen).toEqual([25, 99.9])
  })
})

describe('파일 점검 판정', () => {
  const base = { status: 'ok' as const, isAudio: false, decodeErr: false, previewFailed: false, meta: null }
  const meta = { container: 'MOV', duration: 10, vcodec: 'HEVC', acodec: 'AAC' }

  it('바로 재생되면 정상', () => {
    expect(fileHealth(base).kind).toBe('good')
  })
  it('읽기 실패·재생 중 오류는 손상 의심', () => {
    expect(fileHealth({ ...base, status: 'error' }).kind).toBe('bad')
    expect(fileHealth({ ...base, decodeErr: true }).kind).toBe('bad')
  })
  it('브라우저가 못 열어도 ffmpeg 가 읽으면 코덱 미호환', () => {
    expect(fileHealth({ ...base, status: 'unsupported', meta }).kind).toBe('nosup')
  })
  it('ffmpeg 도 못 읽으면 손상 의심, 아직 안 읽었으면 확인 중', () => {
    expect(fileHealth({ ...base, status: 'unsupported', meta: {} }).kind).toBe('bad')
    expect(fileHealth({ ...base, status: 'unsupported' }).kind).toBe('check')
    expect(fileHealth({ ...base, status: 'loading' }).kind).toBe('check')
  })
})
