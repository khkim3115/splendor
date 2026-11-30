/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Node 25+ 내장 localStorage가 jsdom 것을 가림 (--localstorage-file 없으면 undefined, CI lts/* = 26에서 86건 실패).
// 테스트 워커에서만 끔. 옵션이 없는 Node(22.4 미만)에는 넘기지 않음
const testExecArgv = process.allowedNodeEnvironmentFlags.has('--experimental-webstorage')
  ? ['--no-experimental-webstorage']
  : []

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pages 프로젝트 사이트 경로 (https://<user>.github.io/splendor/)
  base: '/splendor/',
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        tray: 'tray.html',
      },
    },
  },
  worker: {
    format: 'es',
  },
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    environment: 'node',
    execArgv: testExecArgv,
    coverage: {
      provider: 'v8',
      include: ['src/engine/**'],
      // M3부터 활성 게이트 (docs/ROADMAP.md): engine/ 한정 라인 95% / 브랜치 90%
      thresholds: {
        lines: 95,
        branches: 90,
      },
    },
  },
})
