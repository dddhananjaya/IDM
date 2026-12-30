import { defineConfig } from 'vitest/config'

// Each app test opens a real window and the fixed integration port, so those files take turns.
export default defineConfig({ test: { fileParallelism: !process.argv.some((a) => a.includes('test/app')) } })
