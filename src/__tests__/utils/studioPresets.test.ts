import { describe, expect, it } from 'vitest'
import {
  PURPOSES,
  buildConvertArgs,
  buildPreviewArgs,
  defaultPurpose,
  estimateBytes,
  outputName,
  presetFor,
  qualityLabel,
} from '$lib/utils/studio/presets'

describe('용도별 프리셋', () => {
  it('영상 4종과 소리 2종을 원본 순서대로 제공한다', () => {
    expect(PURPOSES.map((p) => p.key)).toEqual(['android', 'iphone', 'pc', 'capcut', 'mp3', 'wav'])
  })

  it('접속 기기에 맞춰 기본 용도를 고른다', () => {
    expect(defaultPurpose('Mozilla/5.0 (Linux; Android 14) Mobile', 5)).toBe('android')
    expect(defaultPurpose('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)', 5)).toBe('iphone')
    expect(defaultPurpose('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('iphone') // 아이패드
    expect(defaultPurpose('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('pc')
  })

  it('눈금 위치에서는 해당 단계 설정을 그대로 쓴다', () => {
    const basic = presetFor('pc', 1)
    expect(basic.video).toContain('22')
    expect(basic.audioBitrate).toBe('192k')
    expect(qualityLabel('pc', 1)).toBe('기본')
  })

  it('눈금 사이에서는 CRF·음성 비트레이트를 섞고 "맞춤"으로 표시한다', () => {
    const mid = presetFor('pc', 0.5) // 26 ↔ 22, 128k ↔ 192k
    expect(mid.video![mid.video!.indexOf('-crf') + 1]).toBe('24')
    expect(mid.audioBitrate).toBe('160k')
    expect(qualityLabel('pc', 0.5)).toBe('맞춤')
  })

  it('해상도 상한이 있는 용도는 긴 변 값도 섞는다', () => {
    const mid = presetFor('android', 0.5) // 1080 ↔ 1920
    expect(mid.res).toBe('긴 변 최대 1500')
    expect(mid.vf).toContain("min(1500,iw)")
  })

  it('MP3 는 정해진 비트레이트 중 가까운 값을 고른다', () => {
    expect(presetFor('mp3', 1.5).acodecLabel).toBe('MP3 256kbps')
  })

  it('WAV 는 3가지 형식 중 하나만 고른다', () => {
    expect(presetFor('wav', 1.4).acodecLabel).toBe('PCM 16bit 48kHz')
    expect(qualityLabel('wav', 2)).toBe('24bit 고음질')
  })
})

describe('예상 용량', () => {
  const src = { duration: 60, width: 1920, height: 1080, fps: 30 }

  it('MP3 는 비트레이트 × 길이', () => {
    expect(estimateBytes(presetFor('mp3', 0), src)).toBe(60 * 128 * 125)
  })

  it('WAV 는 표본수 × 채널 × 바이트', () => {
    expect(estimateBytes(presetFor('wav', 0), src)).toBe(60 * 44100 * 2 * 2)
  })

  it('영상은 화소·프레임당 비트 경험값 + 음성', () => {
    expect(estimateBytes(presetFor('pc', 1), src)).toBeCloseTo(60 * ((1920 * 1080 * 30 * 0.065) / 8 + 192 * 125), 0)
  })

  it('길이를 모르면 계산하지 않는다', () => {
    expect(estimateBytes(presetFor('pc', 1), { ...src, duration: 0 })).toBeNull()
  })
})

describe('변환 명령', () => {
  it('영상은 MP4(H.264/AAC)로 만든다', () => {
    const args = buildConvertArgs(presetFor('iphone', 1), '/in1/a.mov', 'out_1.mp4')
    expect(args.slice(0, 6)).toEqual(['-i', '/in1/a.mov', '-map', '0:v:0', '-map', '0:a?'])
    expect(args).toContain('libx264')
    expect(args.join(' ')).toContain('-b:a 160k -ar 48000 -movflags +faststart -write_tmcd 0 out_1.mp4')
  })

  it('소리 용도는 영상을 버린다', () => {
    expect(buildConvertArgs(presetFor('mp3', 1), '/in1/a.mov', 'out_1.mp3')).toEqual([
      '-i', '/in1/a.mov', '-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '192k', 'out_1.mp3',
    ])
  })

  it('임시 미리보기는 복사(remux) 후 안 되면 720p·60초로 다시 만든다', () => {
    expect(buildPreviewArgs('remux', false, 'i', 'o').join(' ')).toContain('-c:v copy')
    expect(buildPreviewArgs('reencode', false, 'i', 'o').join(' ')).toContain('-t 60')
    expect(buildPreviewArgs('remux', true, 'i', 'o').join(' ')).toContain('-vn')
  })

  it('원본과 같은 확장자면 이름에 _converted 를 붙인다', () => {
    expect(outputName('clip.MP4', 'mp4')).toBe('clip_converted.mp4')
    expect(outputName('clip.mov', 'mp4')).toBe('clip.mp4')
    expect(outputName('noext', 'mp3')).toBe('noext.mp3')
  })
})
