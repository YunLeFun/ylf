# @yunlefun/deploy-dokploy

Stage, verify, promote, and roll back Dokploy Compose services with digest
pinning, fail-closed drift detection, sibling isolation, and live health probes.
Requires Node.js 22.18+ locally and Python 3 + Docker on the Dokploy host.
Zero third-party runtime dependencies.

## Standalone CLI

Create `dokploy.config.ts` in the service repository root:

```ts
import { defineConfig } from '@yunlefun/deploy-dokploy'

export default defineConfig({
  services: {
    'main-api': {
      composeId: 'imf_g-7vF49qsZ3yGuCUC',
      appName: 'yunlefun-main-api-bqemx3',
      composeServices: ['api'],
      containers: { api: { name: 'yunlefun-main-api', health: 'docker' } },
      localRepo: 'yunlefun/main-api',
      remoteRepo: 'docker.cnb.cool/yunlefun/main-api',
      stateDir: '/etc/yunlefun/main-api/releases/dokploy',
      lockName: 'main-api',
      syncTags: ['yunlefun/main-api:current'],
    },
  },
})
```

Run read-only status checks, stage a verified digest, promote, or roll back:

```sh
pnpm exec deploy-dokploy status main-api
pnpm exec deploy-dokploy stage main-api \
  --digest sha256:<64-hex> \
  --image-id sha256:<64-hex> \
  --revision <40-hex> \
  --remote-image docker.cnb.cool/yunlefun/main-api \
  --registry-token-env REGISTRY_PULL_TOKEN \
  --actor ai:codex
pnpm exec deploy-dokploy promote main-api --confirm sha256:<image-id> --actor ai:codex
pnpm exec deploy-dokploy rollback main-api --confirm sha256:<image-id>
```

Mutating actions accept `--actor <label>` (or `DEPLOY_ACTOR` env var) and append
an allowlisted audit record (without pull tickets or env secrets) to
`<stateDir>/history.jsonl` with mode `0600`. `status` prints the latest valid
entry as `LastRelease:`.

For shell smoke scripts containing a Node.js heredoc (`<<'JS' ... JS`), reuse
`createNodeSmokeSpec` or `extractNodeSmoke`:

```ts
import { createNodeSmokeSpec, defineConfig } from '@yunlefun/deploy-dokploy'

export default defineConfig({
  services: {
    'main-api': {
      // ...
      smoke: createNodeSmokeSpec('scripts/cnb/main-api.sh'),
    },
  },
})
```

## Pairing with `@yunlefun/deploy-cnb`

Attach `createDokployRemote` to `cnb.config.ts` so `pnpm cnb prepare`
automatically stages verified candidates and `pnpm cnb status|promote|rollback`
delegate to Dokploy:

```ts
import { defineConfig } from '@yunlefun/deploy-cnb'
import { createDokployRemote } from '@yunlefun/deploy-dokploy'
import dokploy from './dokploy.config.ts'

export default defineConfig({
  github: 'api',
  services: {
    'main-api': {
      repo: 'yunlefun/main-api',
      dockerfile: 'Dockerfile',
      inputs: ['package.json', 'pnpm-lock.yaml'],
      smoke: 'scripts/cnb/main-api.sh',
      remote: createDokployRemote(dokploy.services['main-api'], dokploy),
    },
  },
})
```
