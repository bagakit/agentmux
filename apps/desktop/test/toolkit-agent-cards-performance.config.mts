import base from '../scripts/lib/vitest-desktop-source.mts'
export default {...base,resolve:{...base.resolve,conditions:['browser','module','development|production']},esbuild:{jsx:'automatic'},test:{...base.test,include:['apps/desktop/test/toolkit-agent-cards-performance.test.tsx']}}
