import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

// Operator-only. The packaging owner runs the build and Mac installation.
// Sending is separate from installation and requires an explicit operation.
export async function requestPackage({ sourceCommit, request }, cli, run = exec) {
  const { session, approval, operationId } = request ?? {}
  if (!/^[a-f0-9]{40}$/.test(sourceCommit) || ![session, approval, operationId].every(
    value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value)) || request.allowInterruption !== true)
    throw Error('Expected an approved operation, owner, commit and explicit interruption authorization')
  await run('git', ['merge-base', '--is-ancestor', sourceCommit, 'main'])
  const body = [
    '请按用户授权 ' + approval + ' 交付同一批 Mobile 制品。锁定 main 已合入的 ' + sourceCommit + '。',
    '请你作为唯一打包人执行 Mac 签名安装，允许短暂中断并核验原工作面和授权。',
    '同一批目录提供 standalone.json（sourceCommit、directory、audit）和 portable-proof.json',
    '（sourceCommit、sha256、archive、fullArtifact），分别为独立静态网页和 Linux x64 portable Core。',
    '回复批次目录和安装回执。远端和公网由原请求方执行。'
  ].join('')
  const prior = JSON.parse((await run(cli, ['message', 'read', '--host', 'local', '--operation-id', operationId])).stdout)
  if (!prior.ok || !prior.result || !Object.hasOwn(prior.result, 'message')) throw Error('Request status unknown')
  const original = prior.result.message?.envelope
  if (original) {
    if (original.body !== body || original.recipientSessionId !== session) throw Error('Review original packaging operation')
    return { operationId, messageId: original.messageId, state: 'submitted' }
  }
  const args = ['agent', 'send', '--to-session', session, '--operation-id', operationId, '--text', body]
  const receipt = JSON.parse((await run(cli, args)).stdout)
  if (!receipt.ok || !receipt.result?.messageId) throw Error('Inspect the original packaging operation')
  return { operationId, messageId: receipt.result.messageId, state: 'submitted' }
}
