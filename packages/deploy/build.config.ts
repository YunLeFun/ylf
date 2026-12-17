import { defineBuildConfig } from 'unbuild'

export default defineBuildConfig({
  entries: [
    './src/index',
  ],
  declaration: true,
  clean: true,
  // cilicili 是同仓私有小工具（devDependency），unbuild 默认会把它内联进产物，
  // 使 deploy 自包含、避免跨包发布版本错配；放行内联产生的 implicit-external 告警。
  failOnWarn: false,
  rollup: {
    emitCJS: true,
    // 飞书 SDK 仅在生成声明时使用，避免 CommonJS 插件把声明解析成 JS。
    commonjs: { exclude: [/\.d\.ts$/] },
  },
})
