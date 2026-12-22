export function accountKey(session) {
  return `${session.uid || session.accountId}@${session.orgId}`;
}
