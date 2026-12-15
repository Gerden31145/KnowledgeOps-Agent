import tailwindcss from '@tailwindcss/vite'
import { defineNuxtConfig } from 'nuxt/config'
import { z } from 'zod'

const publicEnvironmentSchema = z.object({
  NUXT_PUBLIC_API_BASE_URL: z.string().url().default('http://127.0.0.1:4000'),
  NUXT_PUBLIC_APP_VERSION: z.string().trim().min(1).max(64).default('development'),
  NUXT_PUBLIC_SENTRY_DSN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  NUXT_PUBLIC_SENTRY_ENVIRONMENT: z
    .enum(['development', 'test', 'production'])
    .default(process.env.NODE_ENV === 'production' ? 'production' : 'development'),
})

const environmentResult = publicEnvironmentSchema.safeParse(process.env)

if (!environmentResult.success) {
  const invalidFields = environmentResult.error.issues
    .map((issue) => issue.path.join('.'))
    .join(', ')
  throw new Error(`Invalid Web environment fields: ${invalidFields}`)
}

const sourceMapSettingNames = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT'] as const
const configuredSourceMapSettings = sourceMapSettingNames.filter((name) =>
  Boolean(process.env[name]),
)
if (configuredSourceMapSettings.length !== 0 && configuredSourceMapSettings.length !== 3) {
  throw new Error('SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT must be configured together')
}
const uploadSourceMaps = configuredSourceMapSettings.length === 3

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  modules: ['@sentry/nuxt/module'],
  css: ['~/assets/css/main.css'],
  devtools: { enabled: true },
  sourcemap: {
    client: uploadSourceMaps ? 'hidden' : false,
    server: uploadSourceMaps ? 'hidden' : false,
  },
  sentry: {
    telemetry: false,
    org: process.env.SENTRY_ORG,
    project: process.env.SENTRY_PROJECT,
    authToken: process.env.SENTRY_AUTH_TOKEN,
    release: {
      name: environmentResult.data.NUXT_PUBLIC_APP_VERSION,
      inject: false,
    },
    sourcemaps: { upload: uploadSourceMaps, delete: true },
  },
  app: {
    head: {
      link: [
        { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
        { rel: 'icon', type: 'image/png', sizes: '96x96', href: '/favicon-96x96.png' },
      ],
    },
  },
  runtimeConfig: {
    public: {
      apiBaseUrl: environmentResult.data.NUXT_PUBLIC_API_BASE_URL,
      appVersion: environmentResult.data.NUXT_PUBLIC_APP_VERSION,
      sentry: {
        dsn: environmentResult.data.NUXT_PUBLIC_SENTRY_DSN,
        environment: environmentResult.data.NUXT_PUBLIC_SENTRY_ENVIRONMENT,
      },
    },
  },
  routeRules: {
    '/app/**': { ssr: false },
  },
  nitro: {
    compressPublicAssets: { gzip: true, brotli: true },
  },
  typescript: {
    strict: true,
    typeCheck: true,
  },
  vite: {
    plugins: [tailwindcss()],
  },
})
