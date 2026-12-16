import { Controller, Get } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from './common/db/database';

@Controller('health')
export class HealthController {
  constructor(private readonly database: Database) {}

  /** للـ load balancer — ما بيرجعش أي تفاصيل داخلية */
  @Get()
  async health() {
    await sql`SELECT 1`.execute(this.database.db);
    return { status: 'ok' };
  }
}
