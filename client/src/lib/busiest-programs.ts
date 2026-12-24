/**
 * Average processor use per program across the readings of a FiveM profile,
 * busiest first. Each reading lists only the five busiest programs at that
 * moment, so a program counts as zero in the readings where it was not listed.
 */
export function busiestProgramsAcrossSamples(
  samples: readonly { other_programs: readonly { name: string; cores: number }[] }[],
  limit = 8,
): { name: string; average_cores: number }[] {
  if (!samples.length) return [];
  const totals = new Map<string, { name: string; cores: number }>();
  for (const sample of samples) {
    for (const program of sample.other_programs) {
      if (!program?.name || !Number.isFinite(program.cores)) continue;
      const key = program.name.toLowerCase();
      const entry = totals.get(key) ?? { name: program.name, cores: 0 };
      entry.cores += program.cores;
      totals.set(key, entry);
    }
  }
  return Array.from(totals.values())
    .map(entry => ({ name: entry.name, average_cores: Math.round((entry.cores / samples.length) * 100) / 100 }))
    .filter(entry => entry.average_cores >= 0.05)
    .sort((a, b) => b.average_cores - a.average_cores || a.name.localeCompare(b.name))
    .slice(0, limit);
}
