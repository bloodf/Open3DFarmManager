interface Bucket {
  tokens: number
  updatedAt: number
}

export class IntegrationLimits {
  private readonly buckets = new Map<string, Bucket>()

  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  take(key: string, limit: number) {
    const now = this.now()
    let bucket = this.buckets.get(key)
    if (!bucket) {
      if (this.buckets.size >= 10_000) {
        for (const [id, entry] of this.buckets)
          if (now - entry.updatedAt >= 60_000) this.buckets.delete(id)
      }
      if (this.buckets.size >= 10_000) {
        const oldest = this.buckets.keys().next().value
        if (oldest !== undefined) this.buckets.delete(oldest)
      }
      bucket = { tokens: limit, updatedAt: now }
      this.buckets.set(key, bucket)
    }
    const elapsed = Math.max(0, now - bucket.updatedAt)
    bucket.tokens = Math.min(limit, bucket.tokens + (elapsed * limit) / 60_000)
    // Never move the refill watermark back: that time would be credited twice.
    bucket.updatedAt = Math.max(bucket.updatedAt, now)
    const allowed = bucket.tokens >= 1
    if (allowed) bucket.tokens -= 1
    // Seconds before refill resumes when the clock is behind the watermark.
    const lag = (bucket.updatedAt - now) / 1_000
    // A token already stored is spendable without waiting for the watermark.
    const wait =
      bucket.tokens >= 1 ? 0 : lag + ((1 - bucket.tokens) * 60) / limit
    return {
      allowed,
      limit,
      remaining: Math.floor(bucket.tokens),
      reset: Math.ceil(lag + ((limit - bucket.tokens) * 60) / limit),
      retry: Math.max(1, Math.ceil(wait)),
    }
  }
}
