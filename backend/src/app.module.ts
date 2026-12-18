import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import { env } from './config/env';
import { AuditModule } from './common/audit/audit.service';
import { TokensModule } from './common/auth/tokens.service';
import { CryptoModule } from './common/crypto/crypto.service';
import { DatabaseModule } from './common/db/database';
import { GlobalExceptionFilter } from './common/errors/errors';
import { HealthController } from './health.controller';
import {
  AdminAgentsController, AdminAuditController, AdminLedgerController, AdminProvidersController, AdminServicesController,
  AdminTopupsController, AdminTransactionsController, AdminUsersController, DashboardController,
} from './modules/admin-api.controllers';
import {
  AdminAdjustmentsController, AdminCatalogController, AdminMySessionsController, CatalogLogosController, AdminProviderSetupController, AdminReportsController,
} from './modules/admin-tools.controllers';
import { AdjustmentsService } from './modules/adjustments/adjustments.service';
import {
  AdminAgentControlsController, AdminAnnouncementsController, AdminCreditController, AdminProviderHealthController, AdminTiersController,
  ProviderCallbacksController,
} from './modules/admin-controls.controllers';
import { AgentControlsService } from './modules/agents/agent-controls.service';
import { AnnouncementsService } from './modules/agents/announcements.service';
import { FavoritesService } from './modules/agents/favorites.service';
import { ProviderHealthService } from './modules/providers/provider-health.service';
import { AdminsService } from './modules/admins/admins.service';
import { ReportsService } from './modules/reports/reports.service';
import { AgentApiController } from './modules/agent-api.controllers';
import { AdminDisputesController, AdminReconciliationController, AdminRiskController } from './modules/ops-api.controllers';
import { DisputesService } from './modules/disputes/disputes.service';
import { ReconciliationService } from './modules/reconciliation/reconciliation.service';
import { RiskService } from './modules/risk/risk.service';
import { AgentsService } from './modules/agents/agents.service';
import { AdminAuthService } from './modules/auth/admin-auth.service';
import { AgentAuthService } from './modules/auth/agent-auth.service';
import { AgentCredentialsService } from './modules/auth/agent-credentials.service';
import { AdminAuthController, AgentAuthController, AgentSignupController } from './modules/auth/auth.controllers';
import { AgentSignupService } from './modules/agents/agent-signup.service';
import { CatalogService } from './modules/catalog/catalog.service';
import { DashboardService } from './modules/dashboard/dashboard.service';
import { LedgerModule } from './modules/ledger/ledger.service';
import { PaymentsService } from './modules/payments/payments.service';
import { ProvidersService } from './modules/providers/providers.service';
import { SmsModule } from './modules/sms/sms.service';
import { TopupsService } from './modules/topups/topups.service';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env().NODE_ENV === 'production' ? 'info' : 'debug',
        genReqId: (req) => (req.headers['x-request-id'] as string)?.slice(0, 64) || randomUUID(),
        // ممنوع أي بيانات حساسة توصل للوج
        redact: {
          paths: [
            'req.headers.authorization', 'req.headers.cookie', 'req.headers["x-signature"]', 'res.headers["set-cookie"]',
            '*.password', '*.pin', '*.newPassword', '*.currentPassword', '*.refreshToken', '*.accessToken',
            '*.nationalId', '*.phone', '*.billingAccount', '*.mfaToken', '*.secret',
          ],
          censor: '[REDACTED]',
        },
        serializers: {
          req: (req: { id: string; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url?.split('?')[0] }),
        },
        transport: env().NODE_ENV === 'development' ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
      },
    }),
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }],
      // في الاختبارات الآلية بس (NODE_ENV=test) — مستحيل يتقفل في الإنتاج
      skipIf: () => env().NODE_ENV === 'test',
    }),
    ScheduleModule.forRoot(),
    DatabaseModule, CryptoModule, AuditModule, TokensModule, LedgerModule, SmsModule,
  ],
  controllers: [
    HealthController,
    AdminAuthController, AgentAuthController, AgentSignupController,
    DashboardController, AdminAgentsController, AdminTopupsController, AdminProvidersController, AdminServicesController,
    AdminTransactionsController, AdminLedgerController, AdminAuditController, AdminUsersController,
    AdminAdjustmentsController, AdminReportsController, AdminCatalogController, CatalogLogosController, AdminProviderSetupController, AdminMySessionsController,
    AdminRiskController, AdminDisputesController, AdminReconciliationController,
    // بعد الكنترولرز القديمة: مسارات ثابتة زي provider-admin/adapters لازم تتسجل قبل :id
    AdminAgentControlsController, AdminCreditController, AdminTiersController, AdminAnnouncementsController, AdminProviderHealthController,
    ProviderCallbacksController,
    AgentApiController,
  ],
  providers: [
    AdminAuthService, AgentAuthService, AgentCredentialsService, AgentsService, AgentSignupService, TopupsService, ProvidersService,
    CatalogService, PaymentsService, DashboardService, AdminsService, AdjustmentsService, ReportsService,
    RiskService, DisputesService, ReconciliationService,
    AgentControlsService, AnnouncementsService, FavoritesService, ProviderHealthService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
  ],
})
export class AppModule {}
