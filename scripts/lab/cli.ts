// 전략 실험실 CLI (docs/STRATEGY_LAB.md)
//
//   npm run lab -- list
//   npm run lab -- league --players 4 --games 200 --pool opp:neutral,opp:tier3,plan:neutral,repo:hard300
//   npm run lab -- league --players 2 --games 160 --lineup flowchart,opp:neutral --out a.json
//   npm run lab -- merge a.json b.json
//   npm run lab -- solo flowchart --games 24
//
// --pool: 판마다 풀에서 서로 다른 에이전트를 인원수만큼 시드 RNG로 뽑고 좌석도 섞음
// --lineup: 고정 구성, 판마다 좌석을 한 칸씩 돌림
// 병렬 실행은 --seed를 겹치지 않게 나눠 여러 프로세스로 돌린 뒤 merge로 합침

import { readFileSync, writeFileSync } from 'node:fs'
import { applyAction, createRng, nextInt, playerView, setStateFreezing, setupGame, type Action } from '../../src/engine'
import { formatReport, mergeStat, newStat, playGame, type Stat } from './common'
import { AGENTS, factories } from './registry'

setStateFreezing(false)

const argv = process.argv.slice(2)
const cmd = argv[0]

function opt(name: string, fallback?: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : fallback
}
function num(name: string, fallback: number): number {
  const v = Number(opt(name, String(fallback)))
  if (!Number.isFinite(v)) throw new Error(`--${name} 값이 숫자가 아님`)
  return v
}
function names(list: string): string[] {
  const out = list.split(',').map((x) => x.trim()).filter(Boolean)
  for (const n of out) if (!AGENTS[n]) throw new Error(`알 수 없는 에이전트: ${n} (npm run lab -- list)`)
  return out
}

function runLeague(): void {
  const players = num('players', 4)
  const games = num('games', 100)
  const seed = num('seed', 1000)
  const pool = opt('pool')
  const lineup = opt('lineup')
  if (!pool === !lineup) throw new Error('--pool 또는 --lineup 중 하나만 지정')
  const fs = factories()
  const stats: Record<string, Stat> = {}
  let rng = createRng(seed ^ 0x1ea9)
  let skipped = 0
  for (let g = 0; g < games; g++) {
    let seats: string[]
    if (lineup) {
      const base = names(lineup)
      if (base.length !== players) throw new Error('--lineup 인원과 --players가 다름')
      const k = g % base.length
      seats = [...base.slice(k), ...base.slice(0, k)]
    } else {
      const left = names(pool!)
      if (left.length < players) throw new Error('--pool 에이전트 수가 인원보다 적음')
      seats = []
      for (let k = 0; k < players; k++) {
        let u: number
        ;[u, rng] = nextInt(rng, left.length)
        seats.push(left.splice(u, 1)[0]!)
      }
    }
    if (!playGame(seed + g, seats, fs, stats)) skipped++
    if ((g + 1) % 20 === 0) console.error(`  ${g + 1}/${games}판`)
  }
  const out = opt('out')
  if (out) writeFileSync(out, JSON.stringify(stats))
  if (skipped) console.log(`(스텝 상한 초과로 제외 ${skipped}판)`)
  console.log(formatReport(stats))
}

function runMerge(): void {
  const all: Record<string, Stat> = {}
  for (const f of argv.slice(1)) {
    const part = JSON.parse(readFileSync(f, 'utf8')) as Record<string, Stat>
    for (const [k, v] of Object.entries(part)) mergeStat((all[k] ??= newStat()), v)
  }
  console.log(formatReport(all))
}

/** 혼자 15점 도달 턴 수: 4인 셋업에서 상대는 움직이지 않음 (계획 효율만 측정) */
function runSolo(): void {
  const name = argv[1]
  if (!name || !AGENTS[name]) throw new Error('사용: solo <에이전트> [--games N] [--seed S]')
  const games = num('games', 24)
  const seed = num('seed', 300)
  const results: number[] = []
  for (let g = 0; g < games; g++) {
    let s = setupGame({
      players: [0, 1, 2, 3].map((i) => ({ type: 'ai' as const, name: `P${i}`, difficulty: 'normal' as const })),
      seed: seed + g,
    })
    let rng = createRng((seed + g) ^ 77)
    const agent = AGENTS[name]!.factory()
    let turns = 0
    for (let step = 0; step < 300 && s.players[0]!.prestige < 15 && s.phase.kind !== 'gameOver'; step++) {
      let a: Action
      ;[a, rng] = agent.choose(playerView(s, 0), 0, rng)
      if (s.phase.kind === 'play') turns++
      s = applyAction(s, a).state
      if (s.phase.kind === 'play' && s.currentPlayer !== 0) s = { ...s, currentPlayer: 0 }
    }
    results.push(s.players[0]!.prestige >= 15 ? turns : Number.NaN)
  }
  const ok = results.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b)
  const mean = ok.reduce((a, b) => a + b, 0) / Math.max(1, ok.length)
  console.log(
    `${name}: 평균 ${mean.toFixed(1)}턴, 중앙 ${ok[ok.length >> 1] ?? '-'}, 최소 ${ok[0] ?? '-'}, 실패 ${games - ok.length}/${games}`,
  )
}

function runList(): void {
  for (const [k, v] of Object.entries(AGENTS)) console.log(`${k.padEnd(18)} ${v.note}`)
}

switch (cmd) {
  case 'league':
    runLeague()
    break
  case 'merge':
    runMerge()
    break
  case 'solo':
    runSolo()
    break
  case 'list':
    runList()
    break
  default:
    console.log('사용: npm run lab -- <list | league | merge | solo> (scripts/lab/cli.ts 머리말 참고)')
    process.exitCode = cmd ? 1 : 0
}
