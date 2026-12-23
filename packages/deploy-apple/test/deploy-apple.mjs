import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  APPLE_SYSTEM_PATH,
  buildExportOptionsPlist,
  parseDevelopmentTeam,
  runCli,
} from '../src/index.ts'

test('parses DEVELOPMENT_TEAM from xcconfig and ignores comments', () => {
  assert.equal(parseDevelopmentTeam('// comment\nDEVELOPMENT_TEAM = QT792GAY4C // team\n'), 'QT792GAY4C')
  assert.equal(parseDevelopmentTeam('DEVELOPMENT_TEAM = INVALID\n'), undefined)
})

test('generates ExportOptions.plist and rejects invalid team IDs', () => {
  const plist = buildExportOptionsPlist({ teamId: 'QT792GAY4C' })
  assert.match(plist, /<string>QT792GAY4C<\/string>/)
  assert.match(plist, /<string>app-store-connect<\/string>/)
  assert.match(plist, /<string>upload<\/string>/)
  assert.throws(() => buildExportOptionsPlist({ teamId: 'bad' }))
})

test('testflight isolates APPLE_SYSTEM_PATH during exportArchive', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deploy-apple-tf-'))
  try {
    const xcconfig = join(root, 'Local.xcconfig')
    writeFileSync(xcconfig, 'DEVELOPMENT_TEAM = QT792GAY4C\n')
    const calls = []
    const lines = []
    const code = await runCli([
      'testflight',
      '--project',
      'apps/ios/YunBot.xcodeproj',
      '--scheme',
      'YunBot',
      '--xcconfig',
      xcconfig,
      '--app',
      '6832057985',
    ], {
      cwd: root,
      env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin' },
      stdout: line => lines.push(line),
      exec(invocation) {
        calls.push(invocation)
        return { status: 0, stdout: '', stderr: '' }
      },
    })
    assert.equal(code, 0)
    assert.equal(calls.length, 3)
    assert.equal(calls[0].command, 'xcodebuild')
    assert.equal(calls[0].args[0], 'archive')
    assert.equal(calls[1].command, 'xcodebuild')
    assert.equal(calls[1].args[0], '-exportArchive')
    assert.equal(calls[1].env.PATH, APPLE_SYSTEM_PATH)
    assert.equal(calls[2].command, 'asc')
    assert.deepEqual(calls[2].args.slice(0, 2), ['builds', 'list'])
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('review-sync caches contact with mode 0600 and never prints PII or passwords', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deploy-apple-rs-'))
  try {
    const contactFile = join(root, 'apple-review-contact.json')
    const demoFile = join(root, 'demo.json')
    const secretPassword = 'super-secret-password-value-1234567890'
    writeFileSync(demoFile, JSON.stringify({
      accounts: [{
        oidc: { identifier: '00050139543@sim.auth.invalid', password: secretPassword },
      }],
    }))

    const calls = []
    const lines = []
    const code = await runCli([
      'review-sync',
      '--to-version-id',
      'target-ver',
      '--from-version-id',
      'source-ver',
      '--contact-file',
      contactFile,
      '--save-contact',
      '--demo-file',
      demoFile,
    ], {
      cwd: root,
      stdout: line => lines.push(line),
      exec(invocation) {
        calls.push(invocation)
        if (invocation.args[1] === 'details-for-version' && invocation.args[3] === 'source-ver') {
          return {
            status: 0,
            stderr: '',
            stdout: JSON.stringify({
              data: {
                id: 'src-detail',
                attributes: {
                  contactFirstName: 'Alice',
                  contactLastName: 'Tester',
                  contactEmail: 'alice@example.invalid',
                  contactPhone: '+8613800000000',
                },
              },
            }),
          }
        }
        if (invocation.args[1] === 'details-for-version' && invocation.args[3] === 'target-ver') {
          return { status: 0, stderr: '', stdout: JSON.stringify({ data: { id: 'dst-detail', attributes: {} } }) }
        }
        return {
          status: 0,
          stderr: '',
          stdout: JSON.stringify({
            data: {
              id: 'dst-detail',
              attributes: {
                contactFirstName: 'Alice',
                contactLastName: 'Tester',
                contactEmail: 'alice@example.invalid',
                contactPhone: '+8613800000000',
                demoAccountRequired: true,
                demoAccountName: '00050139543',
                demoAccountPassword: secretPassword,
                notes: '',
              },
            },
          }),
        }
      },
    })

    assert.equal(code, 0)
    assert.equal(statSync(contactFile).mode & 0o777, 0o600)
    const cached = JSON.parse(readFileSync(contactFile, 'utf8'))
    assert.equal(cached.contact.email, 'alice@example.invalid')

    const printed = lines.join('\n')
    assert.equal(printed.includes('alice@example.invalid'), false)
    assert.equal(printed.includes('+8613800000000'), false)
    assert.equal(printed.includes(secretPassword), false)
    const updateCall = calls.find(c => c.args[1] === 'details-update')
    assert.ok(updateCall)
    assert.ok(updateCall.args.includes('00050139543'))
    assert.ok(updateCall.args.includes(secretPassword))
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})
