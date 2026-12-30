import { Module } from '@nestjs/common'

import { API_ENVIRONMENT } from '../config/config.module.js'
import type { ApiEnvironment } from '../config/environment.js'
import { DatabaseService } from '../database/database.service.js'
import { CourseExerciseController } from './course-exercise.controller.js'
import { CourseExerciseService } from './course-exercise.service.js'
import { CourseGenerationController } from './course-generation.controller.js'
import { CourseGenerationRepository } from './course-generation.repository.js'
import { CourseQuestionController } from './course-question.controller.js'
import { CourseQuestionService } from './course-question.service.js'

@Module({
  controllers: [CourseGenerationController, CourseQuestionController, CourseExerciseController],
  providers: [
    {
      provide: CourseGenerationRepository,
      inject: [DatabaseService, API_ENVIRONMENT],
      useFactory: (database: DatabaseService, environment: ApiEnvironment) =>
        new CourseGenerationRepository(
          database.client,
          environment.COURSE_GENERATION_TIMEOUT_MS,
          () => new Date(),
          environment.PLAN_GENERATION_MODELS_JSON,
          environment.CONTINUOUS_COURSES,
          environment.COURSE_REVIEW_ENABLED,
        ),
    },
    {
      provide: CourseQuestionService,
      inject: [DatabaseService, API_ENVIRONMENT],
      useFactory: (database: DatabaseService, environment: ApiEnvironment) =>
        new CourseQuestionService(
          database.client,
          () => new Date(),
          environment.PLAN_GENERATION_MODELS_JSON,
        ),
    },
    {
      provide: CourseExerciseService,
      inject: [DatabaseService, API_ENVIRONMENT],
      useFactory: (database: DatabaseService, environment: ApiEnvironment) =>
        new CourseExerciseService(
          database.client,
          () => new Date(),
          environment.APP_VERSION,
          environment.PLAN_GENERATION_MODELS_JSON,
        ),
    },
  ],
})
export class CoursesModule {}
