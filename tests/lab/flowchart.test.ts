// 전략 실험실: 순서도 봇의 필요 턴 계산과 실험 에이전트의 합법수 계약 (docs/STRATEGY_LAB.md)

import { describe, expect, it } from 'vitest'
import { applyAction, isLegal, playerView, setStateFreezing, setupGame, createRng } from '../../src/engine'
import type { Action, Card, PlayerState, TokenMap } from '../../src/engine'
import { minTokenTurns, netCost, turnsNeed } from '../../scripts/lab/agents/flowchart'
import { newStat, playGame, type Stat } from '../../scripts/lab/common'
import { factories } from '../../scripts/lab/registry'

setStateFreezing(false)

/** 독립 구현: 부족 벡터 상태 공간에서 한 턴 행동을 전부 시도하는 메모 재귀 */
function bruteTurns(start: readonly number[], canTwo: readonly boolean[]): number {
  const memo = new Map<string, number>()
  const f = (r: readonly number[]): number => {
    if (r.every((x) => x === 0)) return 0
    const key = r.join(',')
    const hit = memo.get(key)
    if (hit !== undefined) return hit
    let best = Infinity
    const idx = r.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0)
    // 서로 다른 색 1~3개 (부족 색만 고르면 충분)
    const pick = (from: number, chosen: number[]): void => {
      if (chosen.length > 0) {
        const next = [...r]
        for (const i of chosen) next[i]!--
        best = Math.min(best, 1 + f(next))
      }
      if (chosen.length === 3) return
      for (let k = from; k < idx.length; k++) pick(k + 1, [...chosen, idx[k]!])
    }
    pick(0, [])
    // 같은 색 2개
    for (const i of idx) {
      if (!canTwo[i]) continue
      const next = [...r]
      next[i] = Math.max(0, next[i]! - 2)
      best = Math.min(best, 1 + f(next))
    }
    memo.set(key, best)
    return best
  }
  return f(start)
}

function* vectors(max: number, sumMax: number): Generator<number[]> {
  const r = [0, 0, 0, 0, 0]
  function* go(i: number, sum: number): Generator<number[]> {
    if (i === 5) {
      yield [...r]
      return
    }
    for (let x = 0; x <= max && sum + x <= sumMax; x++) {
      r[i] = x
      yield* go(i + 1, sum + x)
    }
    r[i] = 0
  }
  yield* go(0, 0)
}

describe('minTokenTurns', () => {
  it('같은 색 2개가 모든 색에서 될 때, 완전 탐색과 전부 일치', () => {
    const all = [true, true, true, true, true]
    let n = 0
    for (const v of vectors(5, 11)) {
      expect(minTokenTurns(v, all), v.join(',')).toBe(bruteTurns(v, all))
      n++
    }
    expect(n).toBeGreaterThan(3000)
  })

  it('같은 색 2개가 일부 색에서만 될 때도 일치', () => {
    const masks = [
      [false, false, false, false, false],
      [true, false, true, false, false],
      [false, true, false, true, true],
    ]
    for (const m of masks) for (const v of vectors(4, 9)) expect(minTokenTurns(v, m), `${v} / ${m}`).toBe(bruteTurns(v, m))
  })

  it('사용자 예시: 하양 2 + 빨강 1은 2턴, 빨강 3은 2턴, 하양 2만이면 1턴', () => {
    const all = [true, true, true, true, true]
    expect(minTokenTurns([2, 0, 0, 1, 0], all)).toBe(2)
    expect(minTokenTurns([0, 0, 0, 3, 0], all)).toBe(2)
    expect(minTokenTurns([2, 0, 0, 0, 0], all)).toBe(1)
    expect(minTokenTurns([2, 0, 0, 0, 0], [false, true, true, true, true])).toBe(2)
  })
})

const gems = (g: Partial<Record<string, number>>) => ({ white: 0, blue: 0, green: 0, red: 0, black: 0, ...g })
const player = (bonuses: Partial<Record<string, number>>, tokens: Partial<Record<string, number>>): PlayerState =>
  ({ bonuses: gems(bonuses), tokens: { ...gems({}), gold: 0, ...tokens }, purchased: [], reserved: [], nobles: [], prestige: 0 }) as unknown as PlayerState
const card = (cost: Partial<Record<string, number>>): Card =>
  ({ id: 0, tier: 3, points: 4, bonus: 'white', cost: gems(cost) }) as unknown as Card
const fullSupply = { white: 7, blue: 7, green: 7, red: 7, black: 7, gold: 5 } as TokenMap

describe('turnsNeed', () => {
  it('보너스와 토큰을 빼고 셈 (하양 7, 보너스 4, 토큰 1 → 하양 2 부족 → 1턴)', () => {
    expect(turnsNeed(player({ white: 4 }, { white: 1 }), card({ white: 7 }), fullSupply, false)).toBe(1)
  })

  it('공급 반영 여부: 공급 3개면 같은 색 2개가 막혀 2턴', () => {
    const low = { ...fullSupply, white: 3 } as TokenMap
    const p = player({ white: 4 }, { white: 1 })
    expect(turnsNeed(p, card({ white: 7 }), low, false)).toBe(1)
    expect(turnsNeed(p, card({ white: 7 }), low, true)).toBe(2)
  })

  it('황금은 가장 많이 부족한 색부터 메움', () => {
    // 부족 빨강 3 → 황금 1로 빨강 2 → 같은 색 2개 1턴
    expect(turnsNeed(player({}, { gold: 1 }), card({ red: 3 }), fullSupply, false)).toBe(1)
  })

  it('netCost: 보너스로 깎은 뒤 낼 토큰 합 (10 초과면 지금은 못 삼)', () => {
    expect(netCost(player({ blue: 2 }, {}), card({ white: 6, blue: 3, black: 3 }))).toBe(10)
    expect(netCost(player({}, {}), card({ white: 7, black: 3, red: 3 }))).toBe(13)
  })
})

describe('실험 에이전트', () => {
  const fs = factories()

  it('순서도 봇 4인전: 끝까지 합법수만 두고 게임이 끝남', () => {
    let s = setupGame({ players: [0, 1, 2, 3].map((i) => ({ type: 'ai' as const, name: `F${i}`, difficulty: 'normal' as const })), seed: 4242 })
    let rng = createRng(1)
    const agents = [0, 1, 2, 3].map(() => fs.flowchart!())
    for (let step = 0; step < 3000 && s.phase.kind !== 'gameOver'; step++) {
      let a: Action
      ;[a, rng] = agents[s.currentPlayer]!.choose(playerView(s, s.currentPlayer), s.currentPlayer, rng)
      expect(isLegal(s, a)).toBe(true)
      s = applyAction(s, a).state
    }
    expect(s.phase.kind).toBe('gameOver')
  })

  it.each(['profile:engine', 'plan:neutral', 'opp:neutral'])('%s: 처음 30수 동안 합법수만 둠', (name) => {
    let s = setupGame({ players: [0, 1].map((i) => ({ type: 'ai' as const, name: `P${i}`, difficulty: 'normal' as const })), seed: 77 })
    let rng = createRng(2)
    const agents = [fs[name]!(), fs.flowchart!()]
    for (let step = 0; step < 30 && s.phase.kind !== 'gameOver'; step++) {
      let a: Action
      ;[a, rng] = agents[s.currentPlayer]!.choose(playerView(s, s.currentPlayer), s.currentPlayer, rng)
      expect(isLegal(s, a)).toBe(true)
      s = applyAction(s, a).state
    }
  })

  it('playGame 집계: 승 합계는 완주 판 수와 같고, 같은 시드면 결과가 같음', () => {
    const run = (): Record<string, Stat> => {
      const stats: Record<string, Stat> = {}
      for (let g = 0; g < 4; g++) playGame(900 + g, ['flowchart', 'profile:balanced', 'profile:rush'], fs, stats)
      return stats
    }
    const a = run()
    const total = Object.values(a).reduce((x, st) => x + st.wins, 0)
    const games = Object.values(a)[0]!.games
    expect(total).toBeCloseTo(games, 6)
    expect(run()).toEqual(a)
    expect(newStat().winActions).toHaveLength(4)
  })
})
