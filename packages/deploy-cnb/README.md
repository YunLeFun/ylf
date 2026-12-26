# @yunlefun/deploy-cnb

Build and verify candidate container images for YunLeFun services on CNB.
Requires Node.js 22.18+ and Git. No npm runtime dependencies. Cloud builds
also require an authenticated CNB CLI with access to the dedicated private repository.

```sh
pnpm add -D @yunlefun/deploy-cnb
pnpm exec deploy-cnb preview storage
```

Create a trusted `cnb.config.ts` in the service repository root. The CLI executes
this file. Only use a repository and scripts you have reviewed.

```ts
import { createPnpmMonorepoInputs, defineConfig } from '@yunlefun/deploy-cnb'

export default defineConfig({
  github: 'api',
  services: {
    storage: {
      repo: 'yunlefun/api-storage',
      dockerfile: 'services/storage/Dockerfile',
      inputs: createPnpmMonorepoInputs({
        npmrc: true,
        dockerignore: true,
        extra: ['services/storage/src'],
      }),
      smoke: 'scripts/cnb/storage.sh',
    },
  },
})
```

Adapt the input list to the Dockerfile. Preview uses committed inputs and cleans
up the temporary snapshot. A custom shell script in `context` can replace
`inputs` and receives the new context path. The smoke script receives an image
reference and must exit successfully before the image is pushed.

Run `deploy-cnb prepare storage --repo-id "$CNB_REPO_ID" --free-only` only after
checking the organization has no paid budget and enough free quota. The flag
records manual confirmation and cannot check billing. Use a dedicated private
CNB repository with an initial README on main. Preparation replaces its contents
with a snapshot after checking GitHub main, visibility and repository identity.

Only services configured with a `remote` callback (such as `createDokployRemote`
from `@yunlefun/deploy-dokploy`) can stage images and use `status`, `promote`,
or `rollback`. During `prepare`, `remote('stage', ...)` receives `registry`,
`repo`, `remoteImage`, `revision`, `snapshot`, `build`, `digest`, `imageId`, and
the short-lived pull `ticket`. Running `status`, `promote`, or `rollback` does
not require `repoId`, while `prepare` always validates a pinned `repoId` or
`--repo-id`. Never log the short-lived pull ticket. Switching requires
`--confirm sha256:<full-image-id>`. Pass `--actor <label>` on `prepare`,
`promote`, or `rollback` to forward actor metadata to the remote host.
