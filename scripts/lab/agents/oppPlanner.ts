// 상대 인식 계획형 AI: 내 수 → 상대 전원 그리디 응수 → 내 수 ... 빔 탐색
// 리프 평가 = 내 가치 − lambda × 상대 최고 가치. 견제, 귀족 선점이 이득으로 잡힌다.

import { applyAction, legalActions, type Action, type GameState, type RngState } from '../../../src/engine'
import { determinize } from '../../../src/ai/moveGen'
import type { AgentFactory } from '../common'
import {
  PLAN_BASE,
  bestNonPlay,
  pickBeam,
  pruneActions,
  resolveFor,
  value,
  type PlanWeights,
} from './planner'

export interface OppWeights {
  /** 내 리프 평가 가중 */
  w: PlanWeights
  /** 상대 응수 시뮬레이션과 상대 평가에 쓰는 가중 */
  opp: PlanWeights
  /** 상대 최고 가치 차감 비율. 0.5가 4인전 최적, 2인전은 0.5~1 */
  lambda: number
  depth: number
  beam: number
}

export const OPP_BASE: OppWeights = { w: PLAN_BASE, opp: PLAN_BASE, lambda: 0.5, depth: 3, beam: 6 }

const WIN = 1e7

/** 상대 1명 그리디 1수 (즉승 우선) */
function oppMove(s: GameState, o: OppWeights): GameState {
  const who = s.currentPlayer
  let best: GameState | null = null
  let bestV = -Infinity
  for (const a of pruneActions(s, legalActions(s))) {
    const n = resolveFor(applyAction(s, a).state, who, o.opp)
    const v =
      n.phase.kind === 'gameOver'
        ? n.phase.result.winners.includes(who)
          ? WIN
          : -WIN
        : n.players[who]!.prestige >= 15
          ? WIN / 2 + n.players[who]!.prestige
          : value(n, who, o.opp)
    if (v > bestV) {
      bestV = v
      best = n
    }
  }
  return best ?? s
}

/** 내 차례가 다시 올 때까지 상대 응수 */
function untilMe(s: GameState, me: number, o: OppWeights): GameState {
  let cur = s
  for (let guard = 0; cur.phase.kind === 'play' && cur.currentPlayer !== me && guard < 8; guard++) {
    cur = oppMove(cur, o)
  }
  return cur
}

function score(s: GameState, me: number, o: OppWeights, depth: number): number {
  if (s.phase.kind === 'gameOver') return s.phase.result.winners.includes(me) ? WIN - depth * 1000 : -WIN
  let other = -Infinity
  for (let i = 0; i < s.players.length; i++) if (i !== me) other = Math.max(other, value(s, i, o.opp))
  return value(s, me, o.w) - o.lambda * other
}

interface Node {
  s: GameState
  first: Action
  score: number
}

export function oppChoose(view: GameState, me: number, o: OppWeights, rng: RngState): [Action, RngState] {
  const [root, r2] = determinize(view, rng)
  if (root.phase.kind !== 'play') return [bestNonPlay(root, me, o.w), r2]
  const acts = legalActions(root)
  if (acts.length === 1) return [acts[0]!, r2]

  // 깊이 0: 전 후보 즉시 평가 → 상위 2B개만 상대 응수 반영 재평가
  const first: Node[] = []
  for (const a of acts) {
    const s = resolveFor(applyAction(root, a).state, me, o.w)
    if (s.players[me]!.prestige >= 15 && !root.finalRound) {
      // 15점 도달: 라운드 끝까지 상대를 진행시켜 판정
      const end = untilMe(s, me, o)
      first.push({ s: end, first: a, score: score(end, me, o, 0) + (end.phase.kind === 'gameOver' ? 0 : WIN / 2) })
      continue
    }
    first.push({ s, first: a, score: score(s, me, o, 0) })
  }
  let beam = pickBeam(first, o.beam * 2, 1).map((n) => {
    if (n.score >= WIN / 2) return n
    const s = untilMe(n.s, me, o)
    return { s, first: n.first, score: score(s, me, o, 0) }
  })

  for (let d = 1; d < o.depth; d++) {
    const next: Node[] = []
    for (const n of beam) {
      if (n.s.phase.kind !== 'play' || n.score >= WIN / 2) {
        next.push(n)
        continue
      }
      for (const a of pruneActions(n.s, legalActions(n.s))) {
        const s = resolveFor(applyAction(n.s, a).state, me, o.w)
        const bonus = s.players[me]!.prestige >= 15 ? WIN / 4 - d * 1000 : 0
        next.push({ s, first: n.first, score: score(s, me, o, d) + bonus })
      }
    }
    beam = pickBeam(next, o.beam, 2).map((n) => {
      if (n.s.phase.kind !== 'play' || n.score >= WIN / 4) return n
      const s = untilMe(n.s, me, o)
      return { s, first: n.first, score: score(s, me, o, d) }
    })
  }
  beam.sort((a, b) => b.score - a.score)
  return [beam[0]!.first, r2]
}

export const oppAgent =
  (o: OppWeights): AgentFactory =>
  () => ({ choose: (view, me, rng) => oppChoose(view, me, o, rng) })

const W = PLAN_BASE
/** 같은 탐색, 성향만 다른 변형 (lam0, lam1은 견제 비율 비교용) */
export const OPP_VARIANTS: Readonly<Record<string, OppWeights>> = {
  neutral: OPP_BASE,
  noble: { ...OPP_BASE, w: { ...W, noble: 180 } },
  nobleMax: { ...OPP_BASE, w: { ...W, noble: 350 } },
  engine: { ...OPP_BASE, w: { ...W, bonus: 24, bonusCap: 6 } },
  tier3: { ...OPP_BASE, w: { ...W, tierMul: [0.6, 0.9, 1.6] } },
  tier2: { ...OPP_BASE, w: { ...W, tierMul: [0.6, 1.5, 0.9] } },
  reserve: { ...OPP_BASE, w: { ...W, reserve: 14, gold: 12 } },
  rush: { ...OPP_BASE, w: { ...W, bonus: 7, prestige: 130 } },
  lam0: { ...OPP_BASE, lambda: 0 },
  lam1: { ...OPP_BASE, lambda: 1 },
}
