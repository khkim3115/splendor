// 순서도 봇: 사람이 테이블에서 셀 수 있는 기준만으로 판단 (탐색 없음)
// docs/STRATEGY_LAB.md §4의 턴 판단 순서를 그대로 구현한다. 기준값은 상대 인식 AI와의
// 같은 시드 대국으로 한 번에 하나씩 바꿔 가며 정했다.

import {
  CARDS,
  GEM_COLORS,
  NOBLES,
  legalActions,
  tokenTotal,
  type Action,
  type Card,
  type GameState,
  type GemColor,
  type PlayerState,
  type TokenMap,
} from '../../../src/engine'
import type { AgentFactory } from '../common'

export interface FlowParams {
  /** 견제 대상 카드 최소 점수 (4인전) */
  blockPts: number
  /** 견제는 상대 점수가 이 이상일 때만 (15점 위협은 항상, 4인전) */
  blockOppMin: number
  /** 상대 부족 토큰이 이 이하이면 "곧 산다"로 봄 */
  blockShort: number
  /** 2인전은 견제 기준 완화 (카드 2점 이상, 상대 점수 무관) */
  block2pLoose: boolean
  /** 0점 카드는 내 점수가 이 미만일 때만 삼 */
  earlyBuy0: number
  /** 0점 카드: 그 색을 요구하는 보드 점수 카드가 이 장수 이상 */
  engineNeed: number
  /** 노리고 하는 예약 허용 턴 (0이면 안 함. 견제, 황금 확보 예약은 별개) */
  reserveUntil: number
  reserveMinPts: number
  reserveMax: number
  /** 귀족까지 3개 이하 남았을 때 그 색 카드 보정 점수 (1개 남으면 6배) */
  nobleHelp: number
  /** 목표가 한 색을 이만큼 이상 부족할 때만 같은 색 2개 */
  take2Min: number
  /** 필요 턴 계산에 지금 공급(같은 색 2개는 4개 이상)을 반영할지. 반영하면 약해짐 */
  respectSupply: boolean
}

export const FLOW_DEFAULT: FlowParams = {
  blockPts: 3, blockOppMin: 9, blockShort: 1, block2pLoose: true,
  earlyBuy0: 6, engineNeed: 1, reserveUntil: 0, reserveMinPts: 2, reserveMax: 2,
  nobleHelp: 0.5, take2Min: 2, respectSupply: false,
}

type ColorCounts = Record<GemColor, number>

/** 색별 부족 토큰 (황금 미반영) */
function shortColors(p: PlayerState, c: Card): ColorCounts {
  const r = { white: 0, blue: 0, green: 0, red: 0, black: 0 }
  for (const g of GEM_COLORS) r[g] = Math.max(0, c.cost[g] - p.bonuses[g] - p.tokens[g])
  return r
}

/** 부족 토큰 합 (황금 반영) */
export function shortfall(p: PlayerState, c: Card): number {
  let d = 0
  for (const g of GEM_COLORS) d += Math.max(0, c.cost[g] - p.bonuses[g] - p.tokens[g])
  return Math.max(0, d - p.tokens.gold)
}

/** 보너스로 깎은 뒤 토큰으로 내야 하는 양. 10 초과면 토큰 상한 때문에 지금은 못 삼 */
export function netCost(p: PlayerState, c: Card): number {
  let t = 0
  for (const g of GEM_COLORS) t += Math.max(0, c.cost[g] - p.bonuses[g])
  return t
}

/**
 * 부족 벡터를 채우는 최소 턴. 한 턴 = 서로 다른 색 최대 3개(색당 1개) 또는
 * 같은 색 2개(canTakeTwo인 색만). "한 턴씩 상상해서 세기"와 같은 값
 * (tests/lab/flowchart.test.ts에서 전수 검증).
 */
export function minTokenTurns(shortages: readonly number[], canTakeTwo: readonly boolean[]): number {
  const differentOnly = (r: readonly number[]): number => {
    let total = 0
    let max = 0
    for (const x of r) {
      total += x
      if (x > max) max = x
    }
    return total === 0 ? 0 : Math.max(max, Math.ceil(total / 3))
  }
  let best = differentOnly(shortages)
  const rec = (i: number, cur: readonly number[], used: number): void => {
    if (used >= best) return
    if (i === cur.length) {
      best = Math.min(best, used + differentOnly(cur))
      return
    }
    rec(i + 1, cur, used)
    if (!canTakeTwo[i]) return
    for (let x = 1; 2 * x <= cur[i]! + 1; x++) {
      const next = [...cur]
      next[i] = Math.max(0, next[i]! - 2 * x)
      rec(i + 1, next, used + x)
    }
  }
  rec(0, shortages, 0)
  return best
}

/** 카드를 사기까지 토큰을 모으는 턴 수. 황금은 가장 많이 부족한 색부터 메움 */
export function turnsNeed(p: PlayerState, c: Card, supply: TokenMap, respectSupply: boolean): number {
  const sc = shortColors(p, c)
  const r = GEM_COLORS.map((g) => sc[g])
  for (let gold = p.tokens.gold; gold > 0; gold--) {
    let mi = 0
    for (let i = 1; i < r.length; i++) if (r[i]! > r[mi]!) mi = i
    if (r[mi] === 0) break
    r[mi]!--
  }
  return minTokenTurns(
    r,
    GEM_COLORS.map((g) => !respectSupply || supply[g] >= 4),
  )
}

/** 귀족 보정: 귀족까지 3개 이하 남고 이 카드 색이 필요하면. 여러 귀족이면 최대값 */
function nobleBonus(s: GameState, p: PlayerState, c: Card, w: FlowParams): number {
  let best = 0
  for (const nid of s.nobles) {
    const req = NOBLES[nid]!.requirement
    let missing = 0
    for (const g of GEM_COLORS) missing += Math.max(0, req[g] - p.bonuses[g])
    if (missing <= 3 && req[c.bonus] > p.bonuses[c.bonus]) {
      best = Math.max(best, w.nobleHelp * (missing === 1 ? 6 : 1))
    }
  }
  return best
}

function boardCards(s: GameState): number[] {
  const out: number[] = []
  for (const row of s.board) for (const id of row) if (id !== null && id >= 0) out.push(id)
  return out
}

/** 이 색을 요구하는 보드 점수 카드 수 */
function colorDemand(s: GameState, g: GemColor): number {
  let n = 0
  for (const id of boardCards(s)) {
    const c = CARDS[id]!
    if (c.points > 0 && c.cost[g] > 0) n++
  }
  return n
}

/** 효율 = (점수 + 귀족 보정) / (1 + 필요 턴). 지금 못 사는 카드(토큰 10개 초과)는 0 */
function efficiency(s: GameState, p: PlayerState, c: Card, w: FlowParams): number {
  if (netCost(p, c) > 10) return 0
  return (c.points + nobleBonus(s, p, c, w)) / (1 + turnsNeed(p, c, s.supply, w.respectSupply))
}

/** 구매 후 점수 (그 구매로 바로 오는 귀족 1명 포함) */
function pointsAfterBuy(s: GameState, p: PlayerState, c: Card): number {
  let pts = p.prestige + c.points
  const bon = { ...p.bonuses, [c.bonus]: p.bonuses[c.bonus] + 1 }
  for (const nid of s.nobles) {
    if (GEM_COLORS.every((g) => bon[g] >= NOBLES[nid]!.requirement[g])) {
      pts += 3
      break
    }
  }
  return pts
}

/** 목표 카드: 아직 못 사는 카드 중 효율 최고 (예약 카드 소폭 우대, 0점은 초반 엔진용으로만 약하게) */
function target(s: GameState, me: number, w: FlowParams): Card | null {
  const p = s.players[me]!
  let best: Card | null = null
  let bestE = -Infinity
  const cand = [...boardCards(s), ...p.reserved.map((r) => r.cardId).filter((x) => x >= 0)]
  for (const id of cand) {
    const c = CARDS[id]!
    if (shortfall(p, c) === 0 || netCost(p, c) > 10) continue
    const e =
      c.points > 0
        ? efficiency(s, p, c, w)
        : p.prestige < w.earlyBuy0
          ? (0.3 * colorDemand(s, c.bonus)) / (1 + turnsNeed(p, c, s.supply, w.respectSupply))
          : 0
    const reservedBonus = p.reserved.some((r) => r.cardId === id) ? 0.2 : 0
    if (e + reservedBonus > bestE) {
      bestE = e + reservedBonus
      best = c
    }
  }
  return best
}

function secondTarget(s: GameState, me: number, w: FlowParams, first: Card | null): Card | null {
  const p = s.players[me]!
  let best: Card | null = null
  let bestE = -Infinity
  for (const id of boardCards(s)) {
    const c = CARDS[id]!
    if ((first && c.id === first.id) || c.points === 0 || shortfall(p, c) === 0 || netCost(p, c) > 10) continue
    const e = efficiency(s, p, c, w)
    if (e > bestE) {
      bestE = e
      best = c
    }
  }
  return best
}

type Purchase = Extract<Action, { type: 'PURCHASE' }>

export function flowChoose(s: GameState, me: number, w: FlowParams): Action {
  const acts = legalActions(s)
  if (acts.length === 1) return acts[0]!
  const p = s.players[me]!
  const n = s.players.length

  if (s.phase.kind === 'chooseNoble') return acts[0]!
  if (s.phase.kind === 'discard') {
    // 목표 카드에 필요 없는 색부터 반납, 황금은 마지막
    const tgt = target(s, me, w)
    let best = acts[0]!
    let bestV = -Infinity
    for (const a of acts) {
      if (a.type !== 'DISCARD') continue
      let v = -a.tokens.gold * 10
      for (const g of GEM_COLORS) v -= a.tokens[g] * (1 + (tgt && tgt.cost[g] > p.bonuses[g] ? 3 : 0))
      if (v > bestV) {
        bestV = v
        best = a
      }
    }
    return best
  }

  const buys = acts.filter((a): a is Purchase => a.type === 'PURCHASE')

  // 1. 즉승: 15점 이상이 되는 구매 중 최고점
  let win: Action | null = null
  let winPts = 0
  for (const a of buys) {
    const pts = pointsAfterBuy(s, p, CARDS[a.cardId]!)
    if (pts >= 15 && pts > winPts) {
      winPts = pts
      win = a
    }
  }
  if (win) return win
  // 1-2. 마지막 라운드: 15점에 못 미쳐도 점수를 가장 많이 주는 구매
  if (s.finalRound) {
    let fb: Action | null = null
    let fp = p.prestige
    for (const a of buys) {
      const pts = pointsAfterBuy(s, p, CARDS[a.cardId]!)
      if (pts > fp) {
        fp = pts
        fb = a
      }
    }
    if (fb) return fb
  }

  // 2. 견제: 상대가 다음 턴에 거의 확실히 살 고득점 카드 또는 15점 카드
  const canReserve = p.reserved.length < 3
  const loose = n === 2 && w.block2pLoose
  const minPts = loose ? Math.max(2, w.blockPts - 1) : w.blockPts
  const oppMin = loose ? 0 : w.blockOppMin
  let block: { id: number; danger: number } | null = null
  for (let o = 0; o < n; o++) {
    if (o === me) continue
    const op = s.players[o]!
    for (const id of boardCards(s)) {
      const c = CARDS[id]!
      if (shortfall(op, c) > w.blockShort) continue
      const reach15 = pointsAfterBuy(s, op, c) >= 15
      if (!reach15 && !(c.points >= minPts && op.prestige >= oppMin)) continue
      const danger = (reach15 ? 100 : 0) + c.points
      if (!block || danger > block.danger) block = { id, danger }
    }
  }
  if (block) {
    const buyIt = buys.find((a) => a.cardId === block.id)
    if (buyIt) return buyIt
    if (canReserve) {
      const r = acts.find((a) => a.type === 'RESERVE_BOARD' && a.cardId === block.id)
      if (r) return r
    }
  }

  // 3~4. 구매: 점수 카드 우선, 0점 카드는 초반 + 수요 있는 색만
  let bestBuy: Action | null = null
  let bestBuyV = -Infinity
  for (const a of buys) {
    const c = CARDS[a.cardId]!
    const nb = nobleBonus(s, p, c, w)
    let v: number
    if (c.points > 0) v = 10 + c.points * 3 + nb * 3
    else {
      if (p.prestige >= w.earlyBuy0) continue
      const dem = colorDemand(s, c.bonus)
      if (dem < w.engineNeed && nb === 0) continue
      v = dem + nb * 3
    }
    v -= tokenTotal(a.payment) * 0.3 // 토큰을 덜 쓰는 쪽
    if (v > bestBuyV) {
      bestBuyV = v
      bestBuy = a
    }
  }
  if (bestBuy) return bestBuy

  // (선택) 노리고 하는 예약 — 기본값 reserveUntil 0으로 꺼짐 (검증상 손해)
  const myTurn = Math.floor(s.turn / n) + 1
  if (canReserve && p.reserved.length < w.reserveMax && myTurn <= w.reserveUntil && s.supply.gold > 0 && tokenTotal(p.tokens) <= 9) {
    let best: Action | null = null
    let bestE = -Infinity
    for (const a of acts) {
      if (a.type !== 'RESERVE_BOARD') continue
      const c = CARDS[a.cardId]!
      if (c.points < w.reserveMinPts) continue
      const e = efficiency(s, p, c, w)
      if (e > bestE) {
        bestE = e
        best = a
      }
    }
    if (best) return best
  }

  // 5. 토큰: 목표 카드의 부족 색, 남는 칸은 두 번째 목표
  const tgt = target(s, me, w)
  const takes = acts.filter((a) => a.type === 'TAKE_DIFFERENT' || a.type === 'TAKE_SAME')
  if (takes.length) {
    const sc = tgt ? shortColors(p, tgt) : null
    const second = secondTarget(s, me, w, tgt)
    const sc2 = second ? shortColors(p, second) : null
    let best = takes[0]!
    let bestV = -Infinity
    for (const a of takes) {
      const got: ColorCounts = { white: 0, blue: 0, green: 0, red: 0, black: 0 }
      if (a.type === 'TAKE_DIFFERENT') for (const g of a.colors) got[g]++
      else if (a.type === 'TAKE_SAME') got[a.color] += 2
      let v = 0
      for (const g of GEM_COLORS) {
        const need1 = sc ? sc[g] : 0
        const need2 = sc2 ? sc2[g] : 0
        v += Math.min(got[g], need1) * 10 + Math.min(Math.max(0, got[g] - need1), need2) * 4 + got[g] * colorDemand(s, g) * 0.2
      }
      if (a.type === 'TAKE_SAME' && sc && sc[a.color] < w.take2Min) v -= 5
      const over = tokenTotal(p.tokens) + (a.type === 'TAKE_SAME' ? 2 : a.colors.length) - 10
      if (over > 0) v -= over * 6
      if (v > bestV) {
        bestV = v
        best = a
      }
    }
    // 가져올 쓸모 있는 토큰이 없으면 목표 카드를 예약해 황금
    if (bestV <= 0 && canReserve && s.supply.gold > 0 && tgt) {
      const r = acts.find((a) => a.type === 'RESERVE_BOARD' && a.cardId === tgt.id)
      if (r) return r
    }
    return best
  }
  return acts[0]!
}

export const flowAgent =
  (w: FlowParams): AgentFactory =>
  () => ({ choose: (view, me, rng) => [flowChoose(view, me, w), rng] })
