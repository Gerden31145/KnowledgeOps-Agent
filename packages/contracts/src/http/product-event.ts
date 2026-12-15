import { z } from 'zod'

import { entityIdSchema } from '../shared/primitives.js'

export const PRODUCT_EVENT_NAMES = [
  'goal_form_viewed',
  'goal_submitted',
  'course_content_viewed',
  'login_started',
  'login_succeeded',
  'login_failed',
  'learning_goal_created',
  'plan_ready',
  'plan_confirmed',
  'course_ready',
  'course_started',
  'exercise_submitted',
  'course_passed',
] as const

export const productEventNameSchema = z.enum(PRODUCT_EVENT_NAMES)
export const productEventDeviceSchema = z.enum(['desktop', 'mobile'])
const referrerOriginSchema = z
  .url()
  .max(200)
  .refine((value) => new URL(value).origin === value, 'must be an origin without path or query')

const eventEnvelope = {
  eventId: entityIdSchema,
} as const

export const submitProductEventInputSchema = z.discriminatedUnion('eventName', [
  z
    .object({
      ...eventEnvelope,
      eventName: z.literal('goal_form_viewed'),
      attributes: z
        .object({
          device: productEventDeviceSchema,
          entryRoute: z.literal('/app/plan'),
          referrerOrigin: referrerOriginSchema.nullable(),
          draftRestored: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...eventEnvelope,
      eventName: z.literal('goal_submitted'),
      attributes: z
        .object({
          device: productEventDeviceSchema,
          titleLength: z.number().int().min(0).max(160),
          currentLevelLength: z.number().int().min(0).max(500),
          weeklyMinutes: z.number().int().min(30).max(10_080),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...eventEnvelope,
      eventName: z.literal('course_content_viewed'),
      taskId: entityIdSchema,
      attributes: z.object({ device: productEventDeviceSchema }).strict(),
    })
    .strict(),
])

export const productEventAcceptedResponseSchema = z.object({ eventId: entityIdSchema }).strict()

export type ProductEventName = z.infer<typeof productEventNameSchema>
export type ProductEventDevice = z.infer<typeof productEventDeviceSchema>
export type SubmitProductEventInput = z.infer<typeof submitProductEventInputSchema>
export type ProductEventAcceptedResponse = z.infer<typeof productEventAcceptedResponseSchema>
