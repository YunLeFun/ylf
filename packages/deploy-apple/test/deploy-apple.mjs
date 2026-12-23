import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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

test('enforces strict boolean and unknown flags and supports subcommand --help', async () => {
  const lines = []
  const helpCode = await runCli(['testflight', '--help'], { stdout: line => lines.push(line) })
  assert.equal(helpCode, 0)
  assert.match(lines.join('\n'), /deploy-apple <command>/)

  const unexpectedExec = () => {
    throw new Error('unexpected command execution')
  }
  await assert.rejects(() => runCli(['testflight', '--project', 'a.xcodeproj', '--scheme', 'App', '--dry-run', 'true'], { exec: unexpectedExec }), /Unexpected argument: true/)
  await assert.rejects(() => runCli(['testflight', '--project', 'a.xcodeproj', '--scheme', 'App', '--dry-run=maybe'], { exec: unexpectedExec }), /Invalid boolean value for --dry-run/)
  await assert.rejects(() => runCli(['testflight', '--project', 'a.xcodeproj', '--scheme', 'App', '--team-id', 'QT792GAY4C', '--app', '-h'], { exec: unexpectedExec }), /Missing value for --app/)
  await assert.rejects(() => runCli(['review-sync', '--to-version-id', 'v1', '--unknown-flag'], { exec: unexpectedExec }), /Unknown flag: --unknown-flag/)

  const dryLines = []
  const dryCalls = []
  const root = mkdtempSync(join(tmpdir(), 'deploy-apple-dry-'))
  try {
    const code = await runCli([
      'testflight',
      '--spec',
      'specs/project.yml',
      '--project',
      'apps/ios/YunBot.xcodeproj',
      '--scheme',
      'YunBot',
      '--team-id',
      'QT792GAY4C',
      '--dry-run=true',
    ], {
      cwd: root,
      stdout: line => dryLines.push(line),
      exec: (inv) => {
        dryCalls.push(inv)
        return { status: 0, stdout: '', stderr: '' }
      },
    })
    assert.equal(code, 0)
    assert.equal(dryCalls.length, 0)
    const parsed = JSON.parse(dryLines.join('\n'))
    assert.equal(parsed.dryRun, true)
    assert.deepEqual(parsed.generate.args, ['generate', '--spec', resolve(root, 'specs/project.yml'), '--project', resolve(root, 'apps/ios')])
    assert.ok(parsed.archive.args.includes('DEVELOPMENT_TEAM=QT792GAY4C'))
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('testflight passes teamId to archive, isolates export rsync PATH, and reports post-upload check failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deploy-apple-tf-'))
  try {
    const xcconfig = join(root, 'Local.xcconfig')
    writeFileSync(xcconfig, 'DEVELOPMENT_TEAM = QT792GAY4C\n')
    const calls = []
    const errors = []
    const code = await runCli([
      'testflight',
      '--spec',
      'configs/project.yml',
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
      stderr: line => errors.push(line),
      exec(invocation) {
        calls.push(invocation)
        if (invocation.command === 'asc')
          return { status: 127, stdout: '', stderr: '' }
        return { status: 0, stdout: '', stderr: '' }
      },
    })
    assert.equal(code, 127)
    assert.equal(calls.length, 4)
    assert.equal(calls[0].command, 'xcodegen')
    assert.deepEqual(calls[0].args, ['generate', '--spec', resolve(root, 'configs/project.yml'), '--project', resolve(root, 'apps/ios')])
    assert.equal(calls[1].command, 'xcodebuild')
    assert.equal(calls[1].args[0], 'archive')
    assert.ok(calls[1].args.includes('DEVELOPMENT_TEAM=QT792GAY4C'))
    assert.equal(calls[2].command, 'xcodebuild')
    assert.equal(calls[2].args[0], '-exportArchive')
    assert.equal(calls[2].env.PATH, APPLE_SYSTEM_PATH)
    assert.match(errors.join('\n'), /Upload succeeded, but post-upload asc builds list failed/)
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('review-sync passes secrets via @file, enforces atomic 0600 contact cache, resolves cwd, and sanitizes JSON errors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deploy-apple-rs-'))
  try {
    const contactFile = join(root, 'apple-review-contact.json')
    writeFileSync(contactFile, '{}')
    chmodSync(contactFile, 0o644)

    const demoFile = join(root, 'demo.json')
    const secretPassword = 'super-secret-password-value-1234567890'
    writeFileSync(demoFile, JSON.stringify({
      accounts: [{
        oidc: { identifier: '00050139543@sim.auth.invalid', password: secretPassword },
      }],
    }))
    const notesFile = join(root, 'notes.txt')
    writeFileSync(notesFile, 'Switch to Password tab.')

    const calls = []
    const lines = []
    const secretPaths = []
    const code = await runCli([
      'review-sync',
      '--to-version-id',
      'target-ver',
      '--from-version-id',
      'source-ver',
      '--contact-file',
      'apple-review-contact.json',
      '--save-contact',
      '--demo-file',
      'demo.json',
      '--notes-file',
      'notes.txt',
    ], {
      cwd: root,
      stdout: line => lines.push(line),
      exec(invocation) {
        calls.push(invocation)
        if (invocation.args[1] === 'details-for-version') {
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
        assert.equal(invocation.args[1], 'details-create')
        assert.ok(invocation.args.includes('--if-exists'))
        assert.ok(invocation.args.includes('update'))
        for (const arg of invocation.args) {
          assert.equal(arg.includes(secretPassword), false)
          assert.equal(arg.includes('alice@example.invalid'), false)
          assert.equal(arg.includes('+8613800000000'), false)
          if (arg.startsWith('@file:'))
            secretPaths.push(arg.slice(6))
        }
        const pwdArg = invocation.args[invocation.args.indexOf('--demo-account-password') + 1]
        assert.equal(readFileSync(pwdArg.slice(6), 'utf8'), secretPassword)
        assert.equal(statSync(pwdArg.slice(6)).mode & 0o777, 0o600)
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
                notes: 'Switch to Password tab.',
              },
            },
          }),
        }
      },
    })

    assert.equal(code, 0)
    assert.equal(statSync(contactFile).mode & 0o777, 0o600)
    for (const secretPath of secretPaths)
      assert.equal(existsSync(secretPath), false)

    const printed = lines.join('\n')
    assert.equal(printed.includes('alice@example.invalid'), false)
    assert.equal(printed.includes('+8613800000000'), false)
    assert.equal(printed.includes(secretPassword), false)

    const badContact = join(root, 'bad.json')
    writeFileSync(badContact, '{"contact":{"phone":"+8613812345678')
    await assert.rejects(
      () => runCli(['review-sync', '--to-version-id', 'target-ver', '--contact-file', badContact], { cwd: root }),
      (error) => {
        assert.equal(error.message, 'Invalid JSON in contact cache file')
        assert.equal(error.message.includes('13812345678'), false)
        return true
      },
    )
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})
