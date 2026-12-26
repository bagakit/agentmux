/** Shared by the identity check and browser-safe display of the saved CLI profile. */
export const profileName = /^[^\s\p{Cc}/\\]{1,64}$/u

export function parseAccount(id: string) {
  if (typeof id !== 'string') return
  const parts = /^(feishu|lark):(.{1,64}):(cli_[\w-]{1,128}):(ou_[\w-]{1,128})$/u.exec(id)
  if (!parts || !profileName.test(parts[2]!)) return
  return { brand: parts[1]!, profile: parts[2]!, appId: parts[3]!, openId: parts[4]! }
}
