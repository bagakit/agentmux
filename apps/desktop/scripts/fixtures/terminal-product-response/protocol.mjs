import assert from 'node:assert/strict'

// CSI 5 n is handled by this new Run's native profile. DECRQSS for SGR
// still requires the original xterm parser. The marker stream resets SGR.
export const nativeProbe = { owner: 'native', trigger: 0x1d, query: '\x1b[5n', reply: '\x1b[0n' }
export const rendererProbe = { owner: 'renderer', trigger: 0x1e, query: '\x1bP$qm\x1b\\', reply: '\x1bP1$r0m\x1b\\' }
export const hiddenReplyLine = bytes => 'PTY_REPLY_' + Buffer.from(bytes).toString('hex')
export const hiddenReplyRecord = bytes => '\r\n' + hiddenReplyLine(bytes) + '\r\n'

// A Native reply can be projected on reveal. Count through that point so
// replaying a cancelled query twice cannot hide behind a single PTY reply.
export function verifyRevealedWork(before, after, outputBytes) {
  const bytes = after.bytes - before.bytes
  assert.ok(bytes <= outputBytes, 'Reveal must not duplicate the original terminal bytes')
  assert.equal(after.replies - before.replies, 1, 'Only the Renderer query may emit a response through reveal')
  return bytes
}

export function verifyHiddenWork(probe, before, after, observation, output, triggerInput, replied) {
  assert.ok(probe.owner === 'native' || probe.owner === 'renderer')
  assert.equal(observation.run_id, replied.id)
  assert.equal(observation.process_id, replied.pid)
  assert.ok(observation.covers_after_output_byte <= output.startByte, 'The native reply ledger must cover the query')
  assert.equal(observation.through_output_byte, output.endByte)
  assert.equal(observation.applied_input_bytes, replied.applied_input_bytes)
  const replyInput = { startByte: triggerInput.end_byte, endByte: replied.applied_input_bytes }
  assert.equal(replyInput.endByte - replyInput.startByte, Buffer.byteLength(probe.reply), 'Exactly one reply must reach the PTY')
  assert.deepEqual(observation.replies, probe.owner === 'native' ? [{
    query_end_byte: output.startByte + Buffer.byteLength(probe.query),
    outcome: { state: 'applied', applied_range: { start_byte: replyInput.startByte, end_byte: replyInput.endByte } }
  }] : [], 'Native ownership must match the exact original query and input range')
  const work = { owner: probe.owner, output, triggerInput, replyInput, appliedInputBytes: replyInput.endByte - triggerInput.start_byte,
    nativeReplies: observation.replies, parsed: after.parsed - before.parsed, drawn: after.drawn - before.drawn,
    xtermWrites: after.writes - before.writes, xtermBytes: after.bytes - before.bytes,
    rendererReplyEmissions: after.replies - before.replies }
  const bytes = output.endByte - output.startByte
  assert.ok(work.xtermBytes >= 0 && work.xtermBytes <= bytes, 'At most one projection of the PTY output may reach the hidden canvas')
  if (probe.owner === 'renderer') {
    assert.ok(work.parsed > 0 && work.xtermWrites > 0, 'The hidden Renderer query parser must run before reveal')
    assert.equal(work.xtermBytes, bytes, 'Expected one projection through the observed Renderer reply record')
  }
  assert.equal(work.drawn, 0, 'Hidden protocol traffic must not draw terminal rows')
  assert.equal(work.rendererReplyEmissions, probe.owner === 'renderer' ? 1 : 0, 'Only the Renderer-owned query may emit a reply from xterm')
  return work
}
