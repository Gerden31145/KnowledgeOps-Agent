import { Module, type Provider } from '@nestjs/common'

import { API_ENVIRONMENT } from '../config/config.module.js'
import type { ApiEnvironment } from '../config/environment.js'
import { DatabaseService } from '../database/database.service.js'
import { CreateLearningGoalService } from './create-learning-goal.service.js'
import { LearningGoalController } from './learning-goal.controller.js'
import { LearningGoalRepository } from './learning-goal.repository.js'

const learningGoalRepositoryProvider: Provider<LearningGoalRepository> = {
  provide: LearningGoalRepository,
  inject: [DatabaseService, API_ENVIRONMENT],
  useFactory: (database: DatabaseService, environment: ApiEnvironment) =>
    new LearningGoalRepository(database.client, environment.APP_VERSION),
}

const createLearningGoalProvider: Provider<CreateLearningGoalService> = {
  provide: CreateLearningGoalService,
  inject: [LearningGoalRepository],
  useFactory: (repository: LearningGoalRepository) => new CreateLearningGoalService(repository),
}

@Module({
  controllers: [LearningGoalController],
  providers: [learningGoalRepositoryProvider, createLearningGoalProvider],
})
export class LearningGoalsModule {}
