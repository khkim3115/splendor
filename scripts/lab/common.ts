// 전략 실험실 공용: 좌석 에이전트, 대국 실행, 통계 집계 (docs/STRATEGY_LAB.md)
// 엔진 공개 API만 쓰고, 에이전트에는 항상 playerView 마스킹 상태를 넘긴다.

import {
  CARDS,
  applyAction,
  createRng,
  playerView,
  setupGame,
  type Action,
  type GameState,
  type RngState,
} from '../../src/engine'

export interface SeatAgent {
  /** view = playerView 결과. 반환 액션은 legalActions(view)의 원소 */
  choose(view: GameState, me: number, rng: RngState): [Action, RngState]
}
/** 게임마다 새로 만듦 (에이전트 내부 상태가 판을 넘지 않게) */
export type AgentFactory = () => SeatAgent

export const PHASE_LABELS = ['1~6턴', '7~12턴', '13~18턴', '19턴~'] as const
export const ACTION_KINDS = ['take3', 'take2', 'reserve', 'buy1', 'buy2', 'buy3', 'pass'] as const
export type ActionKind = (typeof ACTION_KINDS)[number]
export type KindCounts = Record<ActionKind, number>

export interface Stat {
  games: number
  /** 공동 승리는 1/n 승으로 셈 */
  wins: number
  prestige: number
  /** 점수 출처 합계: 1단계, 2단계, 3단계, 귀족 */
  points: [number, number, number, number]
  /** 이긴 판의 내 턴 수 */
  winTurns: number[]
  /** 이긴 판의 국면별 행동 횟수 */
  winActions: KindCounts[]
  reserves: number
}

const zeroKinds = (): KindCounts =>
  ({ take3: 0, take2: 0, reserve: 0, buy1: 0, buy2: 0, buy3: 0, pass: 0 }) as KindCounts

export function newStat(): Stat {
  return {
    games: 0,
    wins: 0,
    prestige: 0,
    points: [0, 0, 0, 0],
    winTurns: [],
    winActions: PHASE_LABELS.map(zeroKinds),
    reserves: 0,
  }
}

export function mergeStat(into: Stat, from: Stat): void {
  into.games += from.games
  into.wins += from.wins
  into.prestige += from.prestige
  into.reserves += from.reserves
  from.points.forEach((x, i) => (into.points[i] = into.points[i]! + x))
  into.winTurns.push(...from.winTurns)
  from.winActions.forEach((b, i) => {
    for (const k of ACTION_KINDS) into.winActions[i]![k] += b[k]
  })
}

export function phaseIndex(turn: number): number {
  return turn <= 6 ? 0 : turn <= 12 ? 1 : turn <= 18 ? 2 : 3
}

export function actionKind(action: Action): ActionKind | null {
  switch (action.type) {
    case 'TAKE_DIFFERENT':
      return 'take3'
    case 'TAKE_SAME':
      return 'take2'
    case 'RESERVE_BOARD':
    case 'RESERVE_DECK':
      return 'reserve'
    case 'PURCHASE':
      return (['buy1', 'buy2', 'buy3'] as const)[CARDS[action.cardId]!.tier - 1]!
    case 'PASS':
      return 'pass'
    default:
      return null // discard, chooseNoble
  }
}

export interface GameRecord {
  seats: readonly string[]
  winners: readonly number[]
  /** 좌석별 play 행동 수 */
  turns: number[]
}

const MAX_STEPS = 3000

/**
 * 한 판 진행 후 stats에 누적. MAX_STEPS 안에 안 끝나면 null (집계 제외).
 * 좌석 이름이 같은 에이전트는 같은 stats 행에 합산된다.
 */
export function playGame(
  seed: number,
  seats: readonly string[],
  factories: Readonly<Record<string, AgentFactory>>,
  stats: Record<string, Stat>,
): GameRecord | null {
  let s = setupGame({
    players: seats.map((name, i) => ({ type: 'ai', name: `${name}#${i}`, difficulty: 'normal' })),
    seed,
  })
  let rng = createRng(seed ^ 0x5eed)
  const agents = seats.map((name) => {
    const f = factories[name]
    if (!f) throw new Error(`알 수 없는 에이전트: ${name}`)
    return f()
  })
  const turns = seats.map(() => 0)
  const logs: { kind: ActionKind; turn: number }[][] = seats.map(() => [])

  for (let step = 0; step < MAX_STEPS && s.phase.kind !== 'gameOver'; step++) {
    const me = s.currentPlayer
    let action: Action
    ;[action, rng] = agents[me]!.choose(playerView(s, me), me, rng)
    if (s.phase.kind === 'play') {
      turns[me]!++
      const kind = actionKind(action)
      if (kind) logs[me]!.push({ kind, turn: turns[me]! })
    }
    s = applyAction(s, action).state
  }
  if (s.phase.kind !== 'gameOver') return null

  const winners = s.phase.result.winners
  seats.forEach((name, i) => {
    const st = (stats[name] ??= newStat())
    const p = s.players[i]!
    const won = winners.includes(i)
    st.games++
    st.prestige += p.prestige
    for (const id of p.purchased) {
      const c = CARDS[id]!
      st.points[c.tier - 1] = st.points[c.tier - 1]! + c.points
    }
    st.points[3] += p.nobles.length * 3
    for (const e of logs[i]!) if (e.kind === 'reserve') st.reserves++
    if (won) {
      st.wins += 1 / winners.length
      st.winTurns.push(turns[i]!)
      for (const e of logs[i]!) st.winActions[phaseIndex(e.turn)]![e.kind]++
    }
  })
  return { seats, winners, turns }
}

const avg = (xs: readonly number[]): number =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0

/** 승률 표 + 승자 국면별 행동 프로필 (콘솔) */
export function formatReport(stats: Readonly<Record<string, Stat>>): string {
  const rows = Object.entries(stats).sort((a, b) => b[1].wins / b[1].games - a[1].wins / a[1].games)
  const out: string[] = []
  out.push('에이전트              판수   승률   ±오차  승리턴  평균점수  점수(1단계/2단계/3단계/귀족)  예약/판')
  for (const [name, st] of rows) {
    const g = st.games
    const p = st.wins / g
    const se = Math.sqrt((p * (1 - p)) / g)
    out.push(
      `${name.padEnd(20)} ${String(g).padStart(5)}  ${(p * 100).toFixed(1).padStart(5)}%  ${(se * 100).toFixed(1).padStart(4)}  ` +
        `${avg(st.winTurns).toFixed(1).padStart(6)}  ${(st.prestige / g).toFixed(1).padStart(7)}   ` +
        `${st.points.map((x) => (x / g).toFixed(1)).join(' / ').padEnd(28)} ${(st.reserves / g).toFixed(1)}`,
    )
  }
  let wins = 0
  const total = PHASE_LABELS.map(zeroKinds)
  for (const st of Object.values(stats)) {
    wins += st.winTurns.length
    st.winActions.forEach((b, i) => {
      for (const k of ACTION_KINDS) total[i]![k] += b[k]
    })
  }
  if (wins > 0) {
    out.push('', `[승자 국면별 행동] 승리 ${wins}회 기준, 1명당 평균 횟수`)
    out.push('국면      토큰3  토큰2  예약  1단계  2단계  3단계')
    total.forEach((b, i) => {
      const f = (k: ActionKind) => (b[k] / wins).toFixed(2).padStart(5)
      out.push(`${PHASE_LABELS[i]!.padEnd(8)} ${f('take3')}  ${f('take2')}  ${f('reserve')}  ${f('buy1')}  ${f('buy2')}  ${f('buy3')}`)
    })
  }
  return out.join('\n')
}
