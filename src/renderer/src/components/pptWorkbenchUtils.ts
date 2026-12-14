export function normPath(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase()
}
