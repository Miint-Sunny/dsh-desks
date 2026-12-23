/** Paths and content that must stay out of Git review prompts. */
export const sensitiveReviewPath = path => /(^|\/)([^/]*\.env(?:\.[^/]*)?|\.envrc|\.credentials(?:\..*)?|(?:[^/]+\.)?credentials\.(?:json|ya?ml|ini|toml)|secrets?\.(?:json|ya?ml|toml|ini|env)|client_secret[^/]*\.json|service[-_]?account[^/]*\.json|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|\.netrc|_netrc|\.npmrc|\.pypirc|\.git-credentials|\.pgpass|\.vault-token|\.aws|\.ssh|\.gnupg|\.docker|\.kube)(\/|$)/i.test(path)
  || /\.(?:pem|key|p12|pfx|keystore|jks|ppk|p8|tfvars)$/i.test(path)

// Fold JSON string escapes (including nested JSON) before inspecting either key format.
const KEY_MARKER = /-----(BEGIN|END) ([A-Z0-9 ]{0,64}PRIVATE KEY)-----/g

export function privateKeyContent(text) {
  if (!text.includes('PRIVATE KEY-----') && !text.includes('PuTTY-User-Key-File-')) return false
  const decoded = text.replace(/\\+([rn/])?/g, (raw, escape) =>
    escape === 'n' || escape === 'r' ? '\n' : escape === '/' ? '/' : raw)
  const putty = /PuTTY-User-Key-File-\d+:[ \t]+[\w@.+-]+\s+Encryption:[ \t]+[\w-]+/.exec(decoded)
  if (putty && /Private-Lines:[ \t]+[1-9]\d*\s+[A-Za-z0-9+/]{16}/.test(decoded.slice(putty.index + putty[0].length))) return true

  let begin
  for (const marker of decoded.matchAll(KEY_MARKER)) {
    if (marker[1] === 'BEGIN') {
      begin = marker
      continue
    }
    if (begin && begin[2] === marker[2]) {
      const body = decoded.slice(begin.index + begin[0].length, marker.index)
        .replace(/^\s*Proc-Type:\s*4,ENCRYPTED\s+DEK-Info:\s*[\w-]+,[\da-f]+\s+/i, '')
        .replace(/\s+/g, '')
      if (/^[A-Za-z0-9+/]{32,}={0,2}$/.test(body)) return true
    }
    begin = undefined
  }
  return false
}
