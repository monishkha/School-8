import Redis from 'ioredis';

export interface RedisHealthSnapshot {
  provider: string;
  configured: boolean;
  connected: boolean;
  fallbackActive: boolean;
  host: string;
  port: number;
  keysCount: number;
}

const memoryStore = new Map<string, { value: string; expiresAt?: number }>();
let client: Redis | null = null;
let initialized = false;
let fallbackActive = true;

function parseRedisConfig() {
  const redisUrl = process.env.REDIS_URL?.trim();
  const host = process.env.REDIS_HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.REDIS_PORT || 6379);
  const password = process.env.REDIS_PASSWORD?.trim() || undefined;
  return { redisUrl, host, port, password };
}

function purgeExpiredMemoryKey(key: string): void {
  const entry = memoryStore.get(key);
  if (entry && typeof entry.expiresAt === 'number' && entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
  }
}

export async function initRedisStore(): Promise<void> {
  if (initialized) return;
  const { redisUrl, host, port, password } = parseRedisConfig();

  const options = {
    lazyConnect: true,
    connectTimeout: 500,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  };

  const instance = redisUrl
    ? new Redis(redisUrl, options)
    : new Redis({ host, port, password, ...options });

  instance.on('error', () => {
    // Handled via connect/ping fallback
  });

  try {
    await instance.connect();
    await instance.ping();
    client = instance;
    fallbackActive = false;
    initialized = true;
    console.log(`[redisStore] Connected to Redis (${redisUrl || `${host}:${port}`}).`);
  } catch (err: any) {
    console.warn(
      `[redisStore] Redis not reachable (${err?.code || err?.message || 'offline'}). Using in-memory fallback store.`,
    );
    await instance.quit().catch(() => {
      instance.disconnect();
    });
    client = null;
    fallbackActive = true;
    initialized = true;
  }
}

export async function getRedisHealthSnapshot(): Promise<RedisHealthSnapshot> {
  if (!initialized) {
    await initRedisStore().catch(() => undefined);
  }
  const { redisUrl, host, port } = parseRedisConfig();
  const configured = Boolean(redisUrl || process.env.REDIS_HOST || process.env.REDIS_PORT);

  if (!fallbackActive && client && client.status === 'ready') {
    try {
      const dbsize = await client.dbsize();
      return {
        provider: 'Redis',
        configured: true,
        connected: true,
        fallbackActive: false,
        host,
        port,
        keysCount: Number(dbsize || 0),
      };
    } catch {
      return {
        provider: 'Redis',
        configured: true,
        connected: false,
        fallbackActive: false,
        host,
        port,
        keysCount: 0,
      };
    }
  }

  return {
    provider: 'Redis (In-Memory Fallback)',
    configured,
    connected: false,
    fallbackActive: true,
    host,
    port,
    keysCount: memoryStore.size,
  };
}

export const redisStore = {
  async get(key: string): Promise<string | null> {
    if (!initialized) await initRedisStore();
    if (!fallbackActive && client) {
      try {
        return await client.get(key);
      } catch {
        // fallback below
      }
    }
    purgeExpiredMemoryKey(key);
    return memoryStore.get(key)?.value ?? null;
  },

  async set(key: string, value: string, ttlSeconds?: number): Promise<'OK'> {
    if (!initialized) await initRedisStore();
    if (!fallbackActive && client) {
      try {
        if (ttlSeconds && ttlSeconds > 0) {
          await client.set(key, value, 'EX', Math.ceil(ttlSeconds));
        } else {
          await client.set(key, value);
        }
        return 'OK';
      } catch {
        // fallback below
      }
    }
    memoryStore.set(key, {
      value,
      expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : undefined,
    });
    return 'OK';
  },

  async del(key: string): Promise<number> {
    if (!initialized) await initRedisStore();
    if (!fallbackActive && client) {
      try {
        return await client.del(key);
      } catch {
        // fallback below
      }
    }
    return memoryStore.delete(key) ? 1 : 0;
  },

  async incr(key: string): Promise<number> {
    if (!initialized) await initRedisStore();
    if (!fallbackActive && client) {
      try {
        return await client.incr(key);
      } catch {
        // fallback below
      }
    }
    purgeExpiredMemoryKey(key);
    const current = Number(memoryStore.get(key)?.value || 0) || 0;
    const next = current + 1;
    memoryStore.set(key, { value: String(next), expiresAt: memoryStore.get(key)?.expiresAt });
    return next;
  },
};
