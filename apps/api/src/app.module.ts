import { Module } from '@nestjs/common'

import { AppController } from './app.controller.js'
import { AnalyticsModule } from './analytics/analytics.module.js'
import { ConfigModule } from './config/config.module.js'
import { CoursesModule } from './courses/courses.module.js'
import { DatabaseModule } from './database/database.module.js'
import { HealthModule } from './health/health.module.js'
import { IdentityModule } from './identity/identity.module.js'
import { LearningGoalsModule } from './learning-goals/learning-goals.module.js'
import { PlanGenerationModule } from './plan-generation/plan-generation.module.js'
import { PlansModule } from './plans/plans.module.js'
import { RepositoriesModule } from './repositories/repositories.module.js'
import { GitHubWebhookModule } from './webhooks/github-webhook.module.js'
import { NoteVerificationModule } from './verification/note-verification.module.js'

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    IdentityModule,
    AnalyticsModule,
    LearningGoalsModule,
    HealthModule,
    PlanGenerationModule,
    PlansModule,
    CoursesModule,
    RepositoriesModule,
    GitHubWebhookModule,
    NoteVerificationModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
