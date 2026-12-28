# valaxy-addon-yunle-comments

Valaxy 插件，接入云言（Yunle Comments）。同时支持：

- **默认样式开箱即用**：自动映射 `valaxy-theme-yun` 等 Valaxy 主题的 CSS 变量（亮色 / `html.dark` 暗色）。
- **内置视觉预设与 Token 定制**：提供 `default`、`minimal`、`card`、`glass`、`unstyled` 五种预设和 26 个语义 `--ylc-*` 变量。
- **纯无头（零 CSS）与插槽定制**：通过 `valaxy-addon-yunle-comments/headless` 与 `YunleCommentsHeadless.vue` 完全接管 DOM 与样式。
- **AI 快速定制契约**：随包内置 [llms.txt](./llms.txt)，让编程 Agent 精准读取全部预设、Token、`data-ylc-part` 钩子和插槽约束。

## 快速开始（默认样式）

```ts
// valaxy.config.ts
import { defineValaxyConfig } from 'valaxy'
import { addonYunleComments } from 'valaxy-addon-yunle-comments'

export default defineValaxyConfig({
  addons: [
    addonYunleComments({
      spaceKey: 'blog:yunyoujun',
      // baseUrl: 'https://api.yunle.fun',
      // preset: 'default' | 'minimal' | 'card' | 'glass' | 'unstyled',
    }),
  ],
})
```

```vue
<script setup lang="ts">
import YunleComments from 'valaxy-addon-yunle-comments/components/YunleComments.vue'
import { useRoute } from 'vue-router'

const route = useRoute()
</script>

<template>
  <YunleComments space-key="blog:yunyoujun" :thread-key="route.path" />
</template>
```

在客户端组件中读取 `valaxy.config.ts` 的插件配置：

```ts
import { useAddonYunleComments } from 'valaxy-addon-yunle-comments/client/options'

const addon = useAddonYunleComments()
```

## 预设与主题定制

```ts
addonYunleComments({
  spaceKey: 'blog:yunyoujun',
  preset: 'glass',
  tokens: {
    '--ylc-brand': '#fb7299',
    '--ylc-radius': '1rem',
    '--ylc-backdrop': 'blur(16px) saturate(160%)',
    '--ylc-avatar-radius': '0.5rem',
  },
})
```

也支持 `preset: 'unstyled'` 搭配 UnoCSS / Tailwind `classes`：

```vue
<YunleCommentsHeadless
  space-key="blog:yunyoujun"
  :thread-key="route.path"
  :classes="{
    root: 'flex flex-col gap-4',
    composer: 'rounded-xl border p-4',
    button: 'rounded-lg px-4 py-1.5 bg-sky-600 text-white',
  }"
/>
```

## 纯无头（零 CSS）模式

```vue
<script setup lang="ts">
import { useCommentThread } from 'valaxy-addon-yunle-comments/headless'

const { comments, contentMd, submit, toggleLike, approvedCount } = useCommentThread({
  spaceKey: 'blog:yunyoujun',
  threadKey: '/about',
})
</script>
```

## 用 AI 快速定制主题样式

直接把下面这句话发给你的编程 Agent：

> 请先阅读 `node_modules/valaxy-addon-yunle-comments/llms.txt`，再检查我当前 Valaxy 主题的配色、圆角、暗色模式和样式体系，帮我把云言评论区定制成与全站风格一致的样子（优先用 `preset` + `tokens` 或 CSS 覆写，需要改结构时再使用 `unstyled` 或无头插槽）。
