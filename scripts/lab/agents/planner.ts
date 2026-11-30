// 계획형 AI: 내 차례만 여러 수 이어 보는 빔 탐색 (상대 수는 생략)
// 리프 평가 value()는 상대 인식형(oppPlanner)과 순서도 비교에서도 공용으로 쓴다.

import {
  CARDS,
  GEM_COLORS,
  NOBLES,
  applyAction,
  legalActions,
  paymentNeed,
  tokenTotal,
  type Action,
  type GameState,
  type RngState,
} from '../../../src/engine'
import { determinize } from '../../../src/ai/moveGen'
import type { AgentFactory } from '../common'

export interface PlanWeights {
  prestige: number
  bonus: number
  /** 이 개수까지는 bonus, 넘는 분은 bonusOver */
  bonusCap: number
  bonusOver: number
  token: number
  gold: number
  noble: number
  /** 목표 카드 가치 가중 */
  target: number
  /** 합산할 목표 카드 수 */
  targetK: number
  reserve: number
  /** 내 차례 기준 탐색 깊이 */
  depth: number
  beam: number
  /** 예약은 3점 이상 공개 카드만 (덱 예약 제외) */
  prune: boolean
  /** 목표 카드 티어별 배율 */
  tierMul: [number, number, number]
}

export const PLAN_BASE: PlanWeights = {
  prestige: 100, bonus: 14, bonusCap: 5, bonusOver: 4,
  token: 3, gold: 5, noble: 60, target: 1.8, targetK: 2,
  reserve: 2, depth: 4, beam: 8, prune: false, tierMul: [1, 1, 1],
}

const WIN = 1e6

/** 플레이어 i의 가치 (빔 탐색 리프) */
export function value(s: GameState, i: number, w: PlanWeights): number {
  const p = s.players[i]!
  let v = p.prestige * w.prestige
  const total = tokenTotal(p.tokens)
  v += (total - p.tokens.gold) * w.token + p.tokens.gold * w.gold
  if (total > 9) v -= (total - 9) * 4
  for (const g of GEM_COLORS) {
    const b = p.bonuses[g]
    v += Math.min(b, w.bonusCap) * w.bonus + Math.max(0, b - w.bonusCap) * w.bonusOver
  }
  // 귀족: 부족분 제곱으로 감쇠, 상위 2명
  let n1 = 0
  let n2 = 0
  for (const nid of s.nobles) {
    const req = NOBLES[nid]!.requirement
    let missing = 0
    for (const g of GEM_COLORS) missing += Math.max(0, req[g] - p.bonuses[g])
    const nv = w.noble / (1 + missing * missing * 0.5)
    if (nv > n1) {
      n2 = n1
      n1 = nv
    } else if (nv > n2) n2 = nv
  }
  v += n1 + n2 * 0.4
  // 목표 카드: (점수 가치 + 엔진 가치) / (1 + 부족 토큰), 상위 K장
  const targets: number[] = []
  const consider = (id: number, reserved: boolean): void => {
    const c = CARDS[id]!
    const need = paymentNeed(p, c)
    let dist = 0
    for (const g of GEM_COLORS) dist += Math.max(0, need[g] - p.tokens[g])
    dist = Math.max(0, dist - p.tokens.gold)
    targets.push(
      ((c.points * w.prestige * 0.35 + w.bonus * 0.8) / (1 + dist * 0.6)) *
        (reserved ? 1.1 : 1) *
        w.tierMul[c.tier - 1]!,
    )
  }
  for (const row of s.board) for (const id of row) if (id !== null && id >= 0) consider(id, false)
  for (const r of p.reserved) if (r.cardId >= 0) consider(r.cardId, true)
  targets.sort((a, b) => b - a)
  for (let k = 0; k < Math.min(w.targetK, targets.length); k++) v += (targets[k]! * w.target) / (k + 1)
  v += p.reserved.length * w.reserve
  return v
}

/** discard, chooseNoble을 who 관점 value 최대로 해소 */
export function resolveFor(s: GameState, who: number, w: PlanWeights): GameState {
  let cur = s
  while (cur.phase.kind === 'discard' || cur.phase.kind === 'chooseNoble') {
    let best: GameState | null = null
    let bestV = -Infinity
    for (const a of legalActions(cur)) {
      const next = applyAction(cur, a).state
      const v = value(next, who, w)
      if (v > bestV) {
        bestV = v
        best = next
      }
    }
    cur = best!
  }
  return cur
}

/** 후보 줄이기: 덱 예약 제외, 공개 예약은 3점 이상 + 예약 2장 미만일 때만 */
export function pruneActions(s: GameState, all: readonly Action[]): readonly Action[] {
  const p = s.players[s.currentPlayer]!
  const kept = all.filter(
    (a) =>
      a.type !== 'RESERVE_DECK' &&
      (a.type !== 'RESERVE_BOARD' || (CARDS[a.cardId]!.points >= 3 && p.reserved.length < 2)),
  )
  return kept.length ? kept : all
}

/** discard, chooseNoble phase: 1수 value 최대 */
export function bestNonPlay(s: GameState, me: number, w: PlanWeights): Action {
  let best = legalActions(s)[0]!
  let bestV = -Infinity
  for (const a of legalActions(s)) {
    const v = value(resolveFor(applyAction(s, a).state, me, w), me, w)
    if (v > bestV) {
      bestV = v
      best = a
    }
  }
  return best
}

/** 탐색 전용: 상대 차례를 건너뛰고 내 차례로 되돌림 */
function backToMe(s: GameState, me: number): GameState {
  return s.phase.kind === 'gameOver' ? s : { ...s, currentPlayer: me, phase: { kind: 'play' } }
}

interface Node {
  s: GameState
  first: Action
  score: number
  done: boolean
}

function leafScore(s: GameState, me: number, w: PlanWeights, depth: number): [number, boolean] {
  const p = s.players[me]!
  if (p.prestige >= 15) return [WIN + p.prestige * 1000 - depth * 50000, true]
  return [value(s, me, w), false]
}

/** 첫 수별 최대 perFirst개를 남기며 상위 width개 */
export function pickBeam<T extends { first: Action; score: number }>(nodes: T[], width: number, perFirst: number): T[] {
  nodes.sort((a, b) => b.score - a.score)
  const per = new Map<Action, number>()
  const out: T[] = []
  for (const n of nodes) {
    const c = per.get(n.first) ?? 0
    if (c >= perFirst) continue
    per.set(n.first, c + 1)
    out.push(n)
    if (out.length >= width) break
  }
  return out
}

export function planChoose(view: GameState, me: number, w: PlanWeights, rng: RngState): [Action, RngState] {
  const [root, r2] = determinize(view, rng)
  if (root.phase.kind !== 'play') return [bestNonPlay(root, me, w), r2]
  const acts = legalActions(root)
  if (acts.length === 1) return [acts[0]!, r2]

  let beam: Node[] = acts.map((a) => {
    const s = resolveFor(applyAction(root, a).state, me, w)
    const [score, done] = leafScore(s, me, w, 0)
    return { s, first: a, score, done }
  })
  beam.sort((x, y) => y.score - x.score)
  if (beam[0]!.done) return [beam[0]!.first, r2] // 즉승
  beam = beam.slice(0, w.beam * 2) // 루트 후보는 넓게

  for (let d = 1; d < w.depth; d++) {
    const next: Node[] = []
    for (const n of beam) {
      if (n.done || n.s.phase.kind === 'gameOver') {
        next.push(n)
        continue
      }
      const s = backToMe(n.s, me)
      const cands = w.prune ? pruneActions(s, legalActions(s)) : legalActions(s)
      for (const a of cands) {
        const after = resolveFor(applyAction(s, a).state, me, w)
        const [score, done] = leafScore(after, me, w, d)
        next.push({ s: after, first: n.first, score, done })
      }
    }
    beam = pickBeam(next, w.beam, 2)
  }
  return [beam[0]!.first, r2]
}

export const planAgent =
  (w: PlanWeights): AgentFactory =>
  () => ({ choose: (view, me, rng) => planChoose(view, me, w, rng) })

/** 같은 탐색, 성향만 다른 변형 */
export const PLAN_VARIANTS: Readonly<Record<string, PlanWeights>> = {
  neutral: PLAN_BASE,
  noble: { ...PLAN_BASE, noble: 180 },
  engine: { ...PLAN_BASE, bonus: 24, bonusCap: 6 },
  tier3: { ...PLAN_BASE, tierMul: [0.6, 0.9, 1.6] },
  tier2: { ...PLAN_BASE, tierMul: [0.6, 1.5, 0.9] },
  reserve: { ...PLAN_BASE, reserve: 14, gold: 12 },
  rush: { ...PLAN_BASE, bonus: 7, prestige: 130 },
}
