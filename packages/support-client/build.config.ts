import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: ['src/index', 'src/server', 'src/feishu', 'src/cli'],
  declaration: 'node16',
  clean: true,
})
