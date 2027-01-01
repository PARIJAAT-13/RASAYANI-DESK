import type { HashtagRoute } from '@rasayani/shared/types';

export interface HashtagRouteLoader {
  listActiveRoutes(orgId: string): Promise<HashtagRoute[]>;
}

const DEFAULT_TTL_MS = 30_000;

export class HashtagRouteCache {
  private readonly cache = new Map<
    string,
    { expiresAt: number; routes: HashtagRoute[] }
  >();

  constructor(
    private readonly loader: HashtagRouteLoader,
    private readonly ttlMs: number = DEFAULT_TTL_MS
  ) {}

  async getActiveRoutes(
    orgId: string,
    forceRefresh = false
  ): Promise<HashtagRoute[]> {
    const now = Date.now();
    const hit = this.cache.get(orgId);
    if (!forceRefresh && hit && hit.expiresAt > now) {
      return hit.routes;
    }
    const routes = await this.loader.listActiveRoutes(orgId);
    this.cache.set(orgId, { expiresAt: now + this.ttlMs, routes });
    return routes;
  }

  invalidate(orgId?: string): void {
    if (orgId) this.cache.delete(orgId);
    else this.cache.clear();
  }
}
