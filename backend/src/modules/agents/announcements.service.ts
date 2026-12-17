import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService } from '../../common/audit/audit.service';
import { Database, type Trx } from '../../common/db/database';
import type { AnnouncementAudience } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';

export interface AnnouncementInput {
  title: string;
  body: string;
  level: 'INFO' | 'WARNING' | 'PROMO';
  audience: AnnouncementAudience;
  tierId?: number | null;
  governorate?: string | null;
  /** أكواد الوكلاء (8 أرقام) لما الجمهور = وكلاء بعينهم */
  agentCodes?: string[];
  startsAt?: Date | null;
  endsAt?: Date | null;
}

export interface AnnouncementPatch {
  title?: string;
  body?: string;
  level?: 'INFO' | 'WARNING' | 'PROMO';
  startsAt?: Date | null;
  endsAt?: Date | null;
  isActive?: boolean;
}

const MAX_TARGETED_AGENTS = 500;

/**
 * رسائل وإعلانات بتظهر في تطبيق الوكيل: صيانة، عروض، تنبيهات أمنية...
 * الجمهور: الكل / شريحة عمولة / محافظة / وكلاء بأكوادهم. وكل قراية بتتسجل.
 */
@Injectable()
export class AnnouncementsService {
  constructor(private readonly database: Database, private readonly audit: AuditService) {}

  async list(q: { state?: 'LIVE' | 'SCHEDULED' | 'ENDED' | 'OFF'; page: number; pageSize: number }) {
    const now = new Date();
    let query = this.database.db.selectFrom('announcements as n')
      .innerJoin('admin_users as u', 'u.id', 'n.created_by')
      .leftJoin('commission_tiers as t', 't.id', 'n.tier_id');
    if (q.state === 'OFF') query = query.where('n.is_active', '=', false);
    else if (q.state) {
      query = query.where('n.is_active', '=', true);
      if (q.state === 'SCHEDULED') query = query.where('n.starts_at', '>', now);
      if (q.state === 'LIVE') query = query.where('n.starts_at', '<=', now).where((eb) => eb.or([eb('n.ends_at', 'is', null), eb('n.ends_at', '>', now)]));
      if (q.state === 'ENDED') query = query.where('n.ends_at', '<=', now);
    }
    const [rows, total] = await Promise.all([
      query.select(['n.id', 'n.title', 'n.body', 'n.level', 'n.audience', 'n.tier_id', 't.name_ar as tier', 'n.governorate', 'n.starts_at', 'n.ends_at',
        'n.is_active', 'n.created_at', 'n.updated_at', 'u.full_name as created_by'])
        .select((eb) => [
          eb.selectFrom('announcement_reads as r').select((x) => x.fn.countAll<number>().as('c')).whereRef('r.announcement_id', '=', 'n.id').as('reads'),
          eb.selectFrom('announcement_agents as aa').select((x) => x.fn.countAll<number>().as('c')).whereRef('aa.announcement_id', '=', 'n.id').as('targeted'),
        ])
        .orderBy('n.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    // عدد الوكلاء اللي الإعلان بيوصلهم (للمقارنة مع عدد اللي قروه)
    const audienceSize = await this.audienceSizes(rows);
    return {
      items: rows.map((r) => ({
        ...r, is_active: Boolean(r.is_active), reads: Number(r.reads ?? 0), audienceSize: audienceSize.get(r.id) ?? 0,
        state: !r.is_active ? 'OFF' : r.starts_at > now ? 'SCHEDULED' : r.ends_at && r.ends_at <= now ? 'ENDED' : 'LIVE',
      })),
      total: Number(total.n),
    };
  }

  private async audienceSizes(rows: { id: number; audience: AnnouncementAudience; tier_id: number | null; governorate: string | null; targeted?: unknown }[]) {
    const db = this.database.db;
    const live = db.selectFrom('agents').where('status', 'in', ['ACTIVE', 'SUSPENDED']);
    const [all, byTier, byGov] = await Promise.all([
      live.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
      live.select(['tier_id']).select((eb) => eb.fn.countAll<number>().as('n')).groupBy('tier_id').execute(),
      live.select(['governorate']).select((eb) => eb.fn.countAll<number>().as('n')).groupBy('governorate').execute(),
    ]);
    const tiers = new Map(byTier.map((t) => [t.tier_id, Number(t.n)]));
    const govs = new Map(byGov.map((g) => [g.governorate, Number(g.n)]));
    return new Map(rows.map((r) => [r.id,
      r.audience === 'ALL' ? Number(all.n)
        : r.audience === 'TIER' ? tiers.get(r.tier_id!) ?? 0
          : r.audience === 'GOVERNORATE' ? govs.get(r.governorate!) ?? 0
            : Number(r.targeted ?? 0)]));
  }

  async get(id: number) {
    const n = await this.database.db.selectFrom('announcements').selectAll().where('id', '=', id).executeTakeFirst();
    if (!n) throw Errors.notFound('ANNOUNCEMENT');
    const agents = n.audience === 'AGENTS'
      ? await this.database.db.selectFrom('announcement_agents as aa').innerJoin('agents as a', 'a.id', 'aa.agent_id')
        .select(['a.id', 'a.code', 'a.shop_name']).where('aa.announcement_id', '=', id).orderBy('a.code').execute()
      : [];
    return { ...n, is_active: Boolean(n.is_active), agents };
  }

  private validate(i: AnnouncementInput) {
    if (i.audience === 'TIER' && !i.tierId) throw Errors.badRequest('TIER_REQUIRED', 'اختار الشريحة');
    if (i.audience === 'GOVERNORATE' && !i.governorate?.trim()) throw Errors.badRequest('GOVERNORATE_REQUIRED', 'اختار المحافظة');
    if (i.audience === 'AGENTS' && !i.agentCodes?.length) throw Errors.badRequest('AGENTS_REQUIRED', 'اكتب كود وكيل واحد على الأقل');
    if (i.startsAt && i.endsAt && i.endsAt <= i.startsAt) throw Errors.badRequest('INVALID_RANGE', 'تاريخ النهاية لازم يكون بعد البداية');
    if (i.endsAt && i.endsAt <= new Date()) throw Errors.badRequest('INVALID_RANGE', 'تاريخ النهاية لازم يكون في المستقبل');
  }

  private async resolveAgents(trx: Trx, codes: string[]) {
    const unique = [...new Set(codes.map((c) => c.trim()).filter(Boolean))];
    if (unique.length > MAX_TARGETED_AGENTS) throw Errors.badRequest('TOO_MANY_AGENTS', `أقصى عدد ${MAX_TARGETED_AGENTS} وكيل في الإعلان الواحد`);
    const bad = unique.filter((c) => !/^[0-9]{8}$/.test(c));
    if (bad.length) throw Errors.badRequest('INVALID_AGENT_CODES', 'أكواد غير صحيحة', { codes: bad.slice(0, 20) });
    const rows = await trx.selectFrom('agents').select(['id', 'code']).where('code', 'in', unique).execute();
    const missing = unique.filter((c) => !rows.some((r) => r.code === c));
    if (missing.length) throw Errors.badRequest('UNKNOWN_AGENT_CODES', 'أكواد وكلاء مش موجودة', { codes: missing.slice(0, 20) });
    return rows.map((r) => r.id);
  }

  async create(adminId: number, i: AnnouncementInput, meta: RequestMeta) {
    this.validate(i);
    return this.database.tx(async (trx) => {
      if (i.audience === 'TIER') {
        const t = await trx.selectFrom('commission_tiers').select('id').where('id', '=', i.tierId!).executeTakeFirst();
        if (!t) throw Errors.notFound('TIER');
      }
      const agentIds = i.audience === 'AGENTS' ? await this.resolveAgents(trx, i.agentCodes!) : [];
      const r = await trx.insertInto('announcements').values({
        title: i.title.trim(), body: i.body.trim(), level: i.level, audience: i.audience,
        tier_id: i.audience === 'TIER' ? i.tierId! : null, governorate: i.audience === 'GOVERNORATE' ? i.governorate!.trim() : null,
        starts_at: i.startsAt ?? new Date(), ends_at: i.endsAt ?? null, is_active: true, created_by: adminId,
      }).executeTakeFirstOrThrow();
      const id = Number(r.insertId);
      if (agentIds.length) await trx.insertInto('announcement_agents').values(agentIds.map((agent_id) => ({ announcement_id: id, agent_id }))).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'announcement.create', targetType: 'announcement', targetId: id, meta, data: { audience: i.audience, level: i.level, agents: agentIds.length } }, trx);
      return { id };
    });
  }

  /**
   * تعديل النص والمستوى والمواعيد والتشغيل/الإيقاف بس.
   * الجمهور ثابت من وقت الإنشاء (عشان المراجعة تعرف الإعلان وصل لمين) — لتغييره: أوقفه واعمل واحد جديد.
   */
  async update(adminId: number, id: number, patch: AnnouncementPatch, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const cur = await trx.selectFrom('announcements').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!cur) throw Errors.notFound('ANNOUNCEMENT');
      const startsAt = patch.startsAt !== undefined ? patch.startsAt ?? cur.starts_at : cur.starts_at;
      const endsAt = patch.endsAt !== undefined ? patch.endsAt : cur.ends_at;
      if (endsAt && endsAt <= startsAt) throw Errors.badRequest('INVALID_RANGE', 'تاريخ النهاية لازم يكون بعد البداية');
      if (patch.endsAt && patch.endsAt <= new Date()) throw Errors.badRequest('INVALID_RANGE', 'تاريخ النهاية لازم يكون في المستقبل');
      await trx.updateTable('announcements').set({
        ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
        ...(patch.body !== undefined ? { body: patch.body.trim() } : {}),
        ...(patch.level !== undefined ? { level: patch.level } : {}),
        starts_at: startsAt, ends_at: endsAt,
        ...(patch.isActive !== undefined ? { is_active: patch.isActive } : {}),
      }).where('id', '=', id).execute();
      await this.audit.log({
        actorType: 'ADMIN', actorId: adminId, action: 'announcement.update', targetType: 'announcement', targetId: id, meta,
        data: { fields: Object.keys(patch), isActive: patch.isActive ?? null },
      }, trx);
    });
  }

  // ================================================================ تطبيق الوكيل
  /** الإعلانات الشغالة دلوقتي اللي تخص الوكيل ده، الأحدث الأول */
  async forAgent(agentId: number) {
    const now = new Date();
    const a = await this.database.db.selectFrom('agents').select(['tier_id', 'governorate']).where('id', '=', agentId).executeTakeFirstOrThrow();
    const rows = await this.database.db.selectFrom('announcements as n')
      .leftJoin('announcement_reads as r', (j) => j.onRef('r.announcement_id', '=', 'n.id').on('r.agent_id', '=', agentId))
      .select(['n.id', 'n.title', 'n.body', 'n.level', 'n.starts_at', 'n.ends_at', 'r.read_at'])
      .where('n.is_active', '=', true)
      .where('n.starts_at', '<=', now)
      .where((eb) => eb.or([eb('n.ends_at', 'is', null), eb('n.ends_at', '>', now)]))
      .where((eb) => eb.or([
        eb('n.audience', '=', 'ALL'),
        eb.and([eb('n.audience', '=', 'TIER'), eb('n.tier_id', '=', a.tier_id)]),
        eb.and([eb('n.audience', '=', 'GOVERNORATE'), eb('n.governorate', '=', a.governorate)]),
        eb.and([eb('n.audience', '=', 'AGENTS'), eb.exists(
          eb.selectFrom('announcement_agents as aa').select(sql`1`.as('x')).whereRef('aa.announcement_id', '=', 'n.id').where('aa.agent_id', '=', agentId),
        )]),
      ]))
      .orderBy('n.starts_at', 'desc').orderBy('n.id', 'desc').limit(20).execute();
    const items = rows.map((r) => ({ id: r.id, title: r.title, body: r.body, level: r.level, at: r.starts_at, endsAt: r.ends_at, read: r.read_at != null }));
    return { items, unread: items.filter((i) => !i.read).length };
  }

  async markRead(agentId: number, id: number) {
    const visible = (await this.forAgent(agentId)).items.some((i) => i.id === id);
    if (!visible) throw Errors.notFound('ANNOUNCEMENT');
    await this.database.db.insertInto('announcement_reads').values({ announcement_id: id, agent_id: agentId }).onDuplicateKeyUpdate({ agent_id: agentId }).execute();
  }
}
