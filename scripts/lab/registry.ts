// 에이전트 등록부: CLI에서 이름으로 고른다 (npm run lab -- list)

import type { Difficulty } from '../../src/engine'
import { chooseActionSync } from '../../src/ai/greedy'
import { createHardAgent } from '../../src/ai/mcts'
import type { AgentFactory } from './common'
import { FLOW_DEFAULT, flowAgent } from './agents/flowchart'
import { OPP_VARIANTS, oppAgent } from './agents/oppPlanner'
import { PLAN_VARIANTS, planAgent } from './agents/planner'
import { PROFILES, profileAgent } from './agents/profiles'

const repoSync =
  (d: Exclude<Difficulty, 'hard'>): AgentFactory =>
  () => ({ choose: (view, me, rng) => chooseActionSync(view, me, d, rng) })

const repoHard =
  (budgetMs: number): AgentFactory =>
  () => {
    const agent = createHardAgent()
    return {
      choose: (view, me, rng) => {
        const [a, next] = agent.chooseAction(view, me, budgetMs, rng)
        return [a, next]
      },
    }
  }

export interface AgentEntry {
  factory: AgentFactory
  note: string
}

function build(): Record<string, AgentEntry> {
  const out: Record<string, AgentEntry> = {
    'repo:easy': { factory: repoSync('easy'), note: '레포 쉬움 (1수 softmax)' },
    'repo:normal': { factory: repoSync('normal'), note: '레포 보통 (2수)' },
    'repo:hard150': { factory: repoHard(150), note: '레포 어려움 MCTS, 수당 150ms' },
    'repo:hard300': { factory: repoHard(300), note: '레포 어려움 MCTS, 수당 300ms' },
    'repo:hard1000': { factory: repoHard(1000), note: '레포 어려움 MCTS, 수당 1000ms (앱 기본)' },
    flowchart: { factory: flowAgent(FLOW_DEFAULT), note: '순서도 봇 (사람용 턴 판단표를 그대로 구현)' },
  }
  for (const [k, w] of Object.entries(PROFILES)) {
    out[`profile:${k}`] = { factory: profileAgent(w), note: `성향 봇 1수 평가, 성향 ${k}` }
  }
  for (const [k, w] of Object.entries(PLAN_VARIANTS)) {
    out[`plan:${k}`] = { factory: planAgent(w), note: `계획형 빔 탐색 (상대 생략), 성향 ${k}` }
  }
  for (const [k, o] of Object.entries(OPP_VARIANTS)) {
    out[`opp:${k}`] = { factory: oppAgent(o), note: `상대 인식 빔 탐색, 성향 ${k}` }
  }
  return out
}

export const AGENTS: Readonly<Record<string, AgentEntry>> = build()

export function factories(): Record<string, AgentFactory> {
  return Object.fromEntries(Object.entries(AGENTS).map(([k, v]) => [k, v.factory]))
}
