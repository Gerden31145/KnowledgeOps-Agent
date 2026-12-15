import { Module } from '@nestjs/common'

import { API_ENVIRONMENT } from '../config/config.module.js'
import type { ApiEnvironment } from '../config/environment.js'
import { DatabaseService } from '../database/database.service.js'
import { AuthService } from '../identity/auth.service.js'
import { ProductEventsController } from './product-events.controller.js'
import { ProductEventsService } from './product-events.service.js'

@Module({
  controllers: [ProductEventsController],
  providers: [
    {
      provide: ProductEventsService,
      inject: [DatabaseService, AuthService, API_ENVIRONMENT],
      useFactory: (database: DatabaseService, auth: AuthService, environment: ApiEnvironment) =>
        new ProductEventsService(database, auth, environment),
    },
  ],
})
export class AnalyticsModule {}
