// 성향 봇: 1수 앞만 보는 가중 평가 (전략 성향 비교용 기준선)
// 같은 탐색 위에서 평가 가중치만 바꿔 "어떤 성향이 유리한가"를 본다.

import {
  CARDS,
  GEM_COLORS,
  NOBLES,
  applyAction,
  legalActions,
  nextInt,
  paymentNeed,
  tokenTotal,
  type Action,
  type GameState,
  type RngState,
} from '../../../src/engine'
import { determinize } from '../../../src/ai/moveGen'
import type { AgentFactory } from '../common'

export interface Profile {
  prestige: number
  /** 색별 보너스 (4개까지) */
  bonus: number
  /** 4개 초과분 */
  bonusOver: number
  /** 최다 2색 보너스 제곱 가중 (한 색 깊게 파기) */
  depth: number
  /** 귀족 진행도 가중 */
  noble: number
  /** 진행도를 합산할 귀족 수 */
  nobleTop: number
  token: number
  gold: number
  /** 목표 카드 티어별 기본 가치 */
  tierW: [number, number, number]
  /** 목표 카드 점수당 가치 */
  pointW: number
  /** 예약 카드 보유 가치 */
  reserve: number
  /** 상대 최고 평가 차감 비율 */
  opp: number
  /** 초반 가중 덮어쓰기 (전체 턴 수 기준) */
  early?: { until: number; prestige: number; bonus: number }
}

const BASE: Profile = {
  prestige: 120, bonus: 12, bonusOver: 6, depth: 0, noble: 26, nobleTop: 1,
  token: 2, gold: 3, tierW: [8, 8, 8], pointW: 10, reserve: 3, opp: 1,
}

export const PROFILES: Readonly<Record<string, Profile>> = {
  balanced: BASE,
  noble: { ...BASE, noble: 70, nobleTop: 2, bonus: 10 },
  tier3: { ...BASE, tierW: [2, 6, 18], pointW: 16, depth: 1.2, reserve: 8, bonus: 10 },
  engine: { ...BASE, bonus: 20, bonusOver: 10, early: { until: 32, prestige: 60, bonus: 24 } },
  tier2: { ...BASE, tierW: [3, 16, 8], pointW: 14 },
  reserver: { ...BASE, reserve: 14, gold: 8 },
  rush: { ...BASE, bonus: 6, bonusOver: 3, noble: 10, tierW: [10, 6, 4], pointW: 18 },
}

/** 마지막 라운드에서 해당 플레이어의 차례가 남았는가 (src/ai/evaluate.ts와 같은 정의) */
function hasRemainingTurn(s: GameState, i: number): boolean {
  if (!s.finalRound) return true
  const n = s.players.length
  return (i - s.currentPlayer + n) % n <= (s.startPlayer - 1 - s.currentPlayer + n) % n
}

function playerValue(s: GameState, i: number, w: Profile): number {
  const p = s.players[i]!
  if (!hasRemainingTurn(s, i)) return p.prestige * w.prestige
  const early = w.early !== undefined && s.turn < w.early.until
  const prestigeW = early ? w.early!.prestige : w.prestige
  const bonusW = early ? w.early!.bonus : w.bonus
  let v = p.prestige * prestigeW

  const total = tokenTotal(p.tokens)
  v += (total - p.tokens.gold) * w.token + p.tokens.gold * w.gold
  if (total > 8) v -= (total - 8) * 3

  const bonuses: number[] = []
  for (const g of GEM_COLORS) {
    const b = p.bonuses[g]
    v += Math.min(b, 4) * bonusW + Math.max(0, b - 4) * w.bonusOver
    bonuses.push(b)
  }
  if (w.depth) {
    bonuses.sort((a, b) => b - a)
    v += w.depth * (bonuses[0]! ** 2 + bonuses[1]! ** 2)
  }

  const nobleValues: number[] = []
  for (const nid of s.nobles) {
    const req = NOBLES[nid]!.requirement
    let missing = 0
    for (const g of GEM_COLORS) missing += Math.max(0, req[g] - p.bonuses[g])
    nobleValues.push(w.noble / (1 + missing))
  }
  nobleValues.sort((a, b) => b - a)
  for (let k = 0; k < Math.min(w.nobleTop, nobleValues.length); k++) v += nobleValues[k]! / (k + 1)

  let bestCard = 0
  const consider = (id: number): void => {
    const c = CARDS[id]!
    const need = paymentNeed(p, c)
    let dist = 0
    for (const g of GEM_COLORS) dist += Math.max(0, need[g] - p.tokens[g])
    dist = Math.max(0, dist - p.tokens.gold)
    bestCard = Math.max(bestCard, (w.tierW[c.tier - 1]! + c.points * w.pointW) / (1 + dist))
  }
  for (const row of s.board) for (const id of row) if (id !== null && id >= 0) consider(id)
  for (const r of p.reserved) if (r.cardId >= 0) consider(r.cardId)
  // 덧셈 순서 유지: 바꾸면 부동소수점 끝자리가 달라져 근소차 판정이 뒤집힘
  v += bestCard
  v += p.reserved.length * w.reserve
  if (p.reserved.length >= 3) v -= 8
  return v
}

function evaluateFor(s: GameState, me: number, w: Profile): number {
  if (s.phase.kind === 'gameOver') return s.phase.result.winners.includes(me) ? 1e6 : -1e6
  let other = -Infinity
  for (let i = 0; i < s.players.length; i++) if (i !== me) other = Math.max(other, playerValue(s, i, BASE))
  return playerValue(s, me, w) - w.opp * other
}

/** discard, chooseNoble을 같은 평가로 해소 */
function resolve(s: GameState, a: Action, me: number, w: Profile): GameState {
  let cur = applyAction(s, a).state
  while (cur.phase.kind === 'discard' || cur.phase.kind === 'chooseNoble') {
    cur = applyAction(cur, argmax(cur, me, w)).state
  }
  return cur
}

function argmax(s: GameState, me: number, w: Profile): Action {
  const acts = legalActions(s)
  let best = acts[0]!
  let bestV = -Infinity
  for (const a of acts) {
    const next = s.phase.kind === 'play' ? resolve(s, a, me, w) : applyAction(s, a).state
    const v = evaluateFor(next, me, w)
    if (v > bestV) {
      bestV = v
      best = a
    }
  }
  return best
}

/** 1수 평가 최선. 상위 2수가 근소차(3 미만)면 시드 RNG로 섞음 */
export function profileChoose(view: GameState, me: number, w: Profile, rng: RngState): [Action, RngState] {
  const [s, r0] = determinize(view, rng)
  let r = r0
  if (s.phase.kind !== 'play') return [argmax(s, me, w), r]
  const scored = legalActions(s)
    .map((a) => ({ a, v: evaluateFor(resolve(s, a, me, w), me, w) }))
    .sort((x, y) => y.v - x.v)
  let pick = scored[0]!.a
  if (scored.length > 1 && scored[0]!.v - scored[1]!.v < 3) {
    let u: number
    ;[u, r] = nextInt(r, 2)
    pick = scored[u]!.a
  }
  return [pick, r]
}

export const profileAgent =
  (w: Profile): AgentFactory =>
  () => ({ choose: (view, me, rng) => profileChoose(view, me, w, rng) })
