import { createHash, timingSafeEqual } from "node:crypto"

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest()
}

export function isAuthorized(token: string, expected: string | undefined, allowInsecure: boolean): boolean {
  if (!expected) return allowInsecure
  if (!token) return false
  const given = digest(token)
  const wanted = digest(expected)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}
