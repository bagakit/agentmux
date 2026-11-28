export const hiddenQueryTrigger = 0x1d
export const hiddenQuery = '\x1b[5n'
export const hiddenReply = '\x1b[0n'
export const hiddenReplyRecord = bytes => '\r\nPTY_REPLY_' + Buffer.from(bytes).toString('hex') + '\r\n'
