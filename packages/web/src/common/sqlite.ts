export function quoteSqlIdentifier(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}
