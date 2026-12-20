// Only lift restrictions set by this board. Repeating the same request
// (e.g. after a proxy timeout) must never reverse the intended change.
export function loginDecision(input: {
  disabled: boolean
  admin: boolean
  missing: boolean
  banned: boolean
  managed: boolean
}) {
  if (input.admin) return 'Administrator accounts are protected'
  if (input.banned && !input.managed) return 'Account restricted outside this board'
  if (input.disabled && !input.missing) return 'Employee no longer missing from API'
  if (input.disabled === input.banned) return 'unchanged'
  return 'update'
}
