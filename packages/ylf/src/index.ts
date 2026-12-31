import process from 'node:process'
import { parseCli } from './cli'
import 'dotenv/config'

export * from './auth'
export * from './pages'
export * from './release'

export async function main() {
  try {
    await parseCli()
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (process.argv[2] === 'app' && process.argv.includes('--json'))
      console.error(JSON.stringify({ error: message }))
    else
      console.error(`✖ ${message}`)
    process.exitCode = 1
  }
}
