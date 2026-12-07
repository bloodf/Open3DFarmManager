export default defineNuxtConfig({
  compatibilityDate: '2026-11-04',
  devtools: { enabled: false },
  // The Spoolman websocket feeds (#545) are served by Nitro's websocket support.
  nitro: { preset: 'node-server', experimental: { websocket: true } },
  hooks: {
    // impressoras.vue is a page, not a layout: serve the detail route beside
    // it instead of nesting it in a parent that has no <NuxtPage />.
    'pages:resolved'(pages) {
      const parent = pages.find((page) => page.path === '/impressoras')
      const children = parent?.children ?? []
      if (!parent || !children.length) return
      parent.children = []
      pages.push(
        ...children.map((child) => ({
          ...child,
          path: `/impressoras/${child.path}`,
        })),
      )
    },
  },
  app: { head: { htmlAttrs: { lang: 'pt-BR' }, title: 'Open3DFarmManager' } },
  routeRules: Object.fromEntries(
    [
      '/primeiro-acesso',
      '/criar-conta',
      '/convites',
      '/api/auth/oidc/start',
      '/api/auth/oidc/callback',
      '/api/auth/google/start',
      '/api/auth/google/link/start',
      '/api/auth/google/callback',
    ].map((path) => [path, { headers: { 'Referrer-Policy': 'no-referrer' } }]),
  ),
  runtimeConfig: {
    spoolReadKeyMetadata: {
      enabled: false,
      keyConfig: {
        enabled: false,
        purpose: '',
        path: '',
        issuer: '',
        keyId: '',
        publicKeySpki: '',
        publicFingerprint: '',
        otherPurposeFingerprints: [],
      },
      metadata: {
        schema: '',
        v: 1,
        purpose: '',
        issuer: '',
        key_id: '',
        public_key_spki: '',
        not_before: 0,
        not_after: 0,
      },
    },
    database: {
      enabled: false,
      databaseUrl: '',
      migrations: 'verify',
      migrationsDir: '',
    },
    auth: {
      enabled: false,
      origin: '',
      sessionSecret: '',
      credentialEncryptionKey: '',
      credentialEncryptionPreviousKey: '',
      databaseUrl: '',
      bootstrapToken: '',
      /** NUXT_AUTH_PASSWORD_RESET=true enables owner-issued reset links. */
      passwordReset: false,
      /** NUXT_AUTH_OIDC=true enables one OpenID Connect provider. Off by default. */
      oidc: false,
      oidcIssuer: '',
      oidcClientId: '',
      oidcClientSecret: '',
    },
    /** NUXT_BAMBU_CLOUD=true enables Bambu cloud import. Off and offline by default. */
    bambuCloud: false,
    integrationAuth: {
      enabled: false,
      /** Use a dedicated login in the farm_integration_apps role. */
      databaseUrl: '',
      /** NUXT_INTEGRATION_AUTH_SIGNING_KEY is 32 random bytes encoded as base64url. */
      signingKey: '',
      tokenTtlSeconds: 300,
      /** NUXT_INTEGRATION_AUTH_READ_LIMIT: per-app read requests per minute. */
      readLimit: 120,
      /** NUXT_INTEGRATION_AUTH_WRITE_LIMIT: per-app write requests per minute. */
      writeLimit: 30,
    },
    integrationJobs: {
      enabled: false,
      /** A login that is a member of farm_integration_jobs, farm_integration_approvals and farm_integration_delivery. */
      databaseUrl: '',
      /** NUXT_INTEGRATION_JOBS_ENVELOPE_SIGNING_KEY: the API issuer's Ed25519 PKCS#8 key, base64url. Empty holds jobs only. */
      envelopeSigningKey: '',
      /** The key id the Connector's trusted-key set knows the issuer by. */
      envelopeKid: '',
      /** Largest file size a job may declare, in bytes. */
      maxFileBytes: 17179869184,
      /** How long an undelivered envelope stays valid, in milliseconds. */
      envelopeTtlMs: 300000,
    },
    connectorInventory: { enabled: false, databaseUrl: '' },
    browserDevices: { enabled: false, databaseUrl: '' },
    printerAssignments: { enabled: false, databaseUrl: '' },
    /** A farm_library login; `directory` is OPENFARM_LIBRARY_DIR (absolute) and enables server mode. */
    library: { enabled: false, databaseUrl: '', directory: '' },
    /** A login that is a member of farm_spoolman_settings. */
    spoolmanSettings: { enabled: false, databaseUrl: '' },
    /** A login that is a member of farm_spool_library and farm_spool_features. */
    spoolLibrary: { enabled: false, databaseUrl: '' },
    /**
     * A login that is a member of farm_spool_import (migration 0086). `allowedOrigins` is a
     * comma-separated list of exact Spoolman origins the server may read for an API import;
     * empty means only JSON and CSV uploads are accepted.
     */
    spoolLibraryImport: { enabled: false, databaseUrl: '', allowedOrigins: '' },
    spoolFeatures: { enabled: false, databaseUrl: '' },
    /** A login that is a member of the roles listed in server/services/spool-usage-role.ts. */
    spoolUsage: { enabled: false, databaseUrl: '' },
    printerStates: { enabled: false, databaseUrl: '' },
    jobHistory: { enabled: false, databaseUrl: '' },
    telemetryPrune: {
      enabled: false,
      databaseUrl: '',
      intervalMs: 3600000,
      telemetryRetentionDays: 30,
      jobHistoryRetentionDays: 365,
      batchSize: 500,
    },
    /** A login that is a member of farm_library_retention (migration 0057). */
    libraryRetention: {
      enabled: false,
      databaseUrl: '',
      intervalMs: 3600000,
      batchSize: 100,
    },
    pauseAuthority: {
      enabled: false,
      databaseUrl: '',
      issuerKeyPath: '',
      issuerPublicKeySpki: '',
      issuer: '',
      kid: '',
      audience: '',
      credentialIssuer: '',
      credentialAudience: '',
    },
    connectorTelemetry: {
      enabled: false,
      databaseUrl: '',
      origin: '',
      issuer: '',
      audience: '',
      publicKeyRegistryPath: '',
      tokenTtlSeconds: '',
      proofTtlMs: '',
      bodyTimeoutMs: '',
    },
    connectorPairing: {
      enabled: false,
      origin: '',
      databaseUrl: '',
      proofDatabaseUrl: '',
      revocationDatabaseUrl: '',
      audience: '',
      issuer: '',
      signingKeyId: '',
      signingKeyPath: '',
      tokenTtlSeconds: '',
    },
    connectorRenewal: {
      enabled: false,
      databaseUrl: '',
      origin: '',
      issuer: '',
      audience: '',
      proofAudience: '',
      signingKeyId: '',
      signingKeyPath: '',
      publicKeyRegistryPath: '',
      tokenTtlSeconds: '',
      proofTtlMs: '',
      bodyTimeoutMs: '',
    },
  },
  typescript: { strict: true },
  css: ['~/assets/css/main.css'],
})
