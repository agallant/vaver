// Types for scripts/catalog-stats.mjs, for its tests.
export function repoKey(value: unknown): string | null;
export function reposIn(catalog: unknown, hub: unknown): string[];
export function batchQuery(keys: string[]): string;
export function readBatch(keys: string[], data: unknown): Record<string, [number, string, string]>;
