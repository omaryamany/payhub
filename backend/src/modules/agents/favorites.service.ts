import { Injectable } from '@nestjs/common';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database, isDuplicateKey } from '../../common/db/database';
import { Errors } from '../../common/errors/errors';

const FIELD = 'agent_favorites.account';
/** نفس مفتاح بصمة رقم العميل في العمليات — عشان نقدر نطابق المفضلة مع آخر الأرقام */
const HASH_FIELD = 'billing_account';
export const MAX_FAVORITES = 200;
const RECENT_SCAN = 150;
const RECENT_LIMIT = 8;

/**
 * مفضلة التاجر وآخر الأرقام اللي اشتغل عليها.
 * الأرقام دي بيانات زباين التاجر نفسه (هو اللي كتبها)، فبترجعله كاملة — بس متشفرة في القاعدة.
 */
@Injectable()
export class FavoritesService {
  constructor(private readonly database: Database, private readonly crypto: CryptoService) {}

  async list(agentId: number) {
    const rows = await this.database.db.selectFrom('agent_favorites as f').innerJoin('services as s', 's.id', 'f.service_id')
      .select(['f.id', 'f.account_enc', 'f.label', 'f.created_at', 's.code', 's.name_ar', 's.kind', 's.status'])
      .where('f.agent_id', '=', agentId).where('f.is_active', '=', true)
      .orderBy('f.updated_at', 'desc').limit(MAX_FAVORITES).execute();
    return {
      items: rows.map((r) => ({
        id: r.id,
        service: { code: r.code, name: r.name_ar, kind: r.kind, active: r.status === 'ACTIVE' },
        account: this.crypto.decrypt(Buffer.from(r.account_enc), FIELD),
        label: r.label,
        createdAt: r.created_at,
      })),
    };
  }

  async add(agentId: number, input: { serviceCode: string; account: string; label?: string }) {
    const s = await this.database.db.selectFrom('services').select(['id', 'input_regex', 'input_label_ar'])
      .where('code', '=', input.serviceCode).where('status', '=', 'ACTIVE').executeTakeFirst();
    if (!s) throw Errors.notFound('SERVICE');
    const account = input.account.trim();
    if (!new RegExp(s.input_regex).test(account)) throw Errors.badRequest('INVALID_ACCOUNT', `${s.input_label_ar} غير صحيح`);
    const label = input.label?.trim() || null;
    const hash = this.crypto.blindIndex(account, HASH_FIELD);

    return this.database.tx(async (trx) => {
      await trx.selectFrom('agents').select('id').where('id', '=', agentId).forUpdate().executeTakeFirstOrThrow();
      const existing = await trx.selectFrom('agent_favorites').select(['id', 'is_active'])
        .where('agent_id', '=', agentId).where('service_id', '=', s.id).where('account_hash', '=', hash).executeTakeFirst();
      if (!existing || !existing.is_active) {
        const c = await trx.selectFrom('agent_favorites').select((eb) => eb.fn.countAll<number>().as('n'))
          .where('agent_id', '=', agentId).where('is_active', '=', true).executeTakeFirstOrThrow();
        if (Number(c.n) >= MAX_FAVORITES) throw Errors.conflict('TOO_MANY_FAVORITES', `أقصى عدد في المفضلة ${MAX_FAVORITES}`);
      }
      if (existing) {
        // اتضاف قبل كده (أو اتشال) → نرجّعه ونحدّث الاسم
        await trx.updateTable('agent_favorites').set({ is_active: true, label }).where('id', '=', existing.id).execute();
        return { id: existing.id };
      }
      try {
        const r = await trx.insertInto('agent_favorites').values({
          agent_id: agentId, service_id: s.id, account_enc: this.crypto.encrypt(account, FIELD), account_hash: hash, label, is_active: true,
        }).executeTakeFirstOrThrow();
        return { id: Number(r.insertId) };
      } catch (e) {
        if (isDuplicateKey(e)) throw Errors.conflict('ALREADY_FAVORITE', 'الرقم ده في المفضلة بالفعل');
        throw e;
      }
    });
  }

  async rename(agentId: number, id: number, label: string | null) {
    const r = await this.database.db.updateTable('agent_favorites').set({ label: label?.trim() || null })
      .where('id', '=', id).where('agent_id', '=', agentId).where('is_active', '=', true).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('FAVORITE');
  }

  /** الحذف = إخفاء (المستخدم ما عندوش صلاحية DELETE على الجدول) */
  async remove(agentId: number, id: number) {
    const r = await this.database.db.updateTable('agent_favorites').set({ is_active: false })
      .where('id', '=', id).where('agent_id', '=', agentId).where('is_active', '=', true).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('FAVORITE');
  }

  /** آخر الأرقام اللي التاجر اشتغل عليها في الخدمة دي (من عملياته الناجحة) + هل الرقم في المفضلة */
  async recent(agentId: number, serviceCode: string) {
    const db = this.database.db;
    const s = await db.selectFrom('services').select('id').where('code', '=', serviceCode).executeTakeFirst();
    if (!s) throw Errors.notFound('SERVICE');
    const [txs, favs] = await Promise.all([
      db.selectFrom('transactions').select(['billing_account_enc', 'billing_account_hash', 'amount', 'created_at'])
        .where('agent_id', '=', agentId).where('service_id', '=', s.id).where('status', '=', 'SUCCESS')
        .orderBy('id', 'desc').limit(RECENT_SCAN).execute(),
      db.selectFrom('agent_favorites').select(['id', 'account_hash', 'label'])
        .where('agent_id', '=', agentId).where('service_id', '=', s.id).where('is_active', '=', true).execute(),
    ]);
    const favBy = new Map(favs.map((f) => [Buffer.from(f.account_hash).toString('hex'), f]));
    const seen = new Map<string, { account: string; lastAmount: number; lastAt: Date; count: number; favoriteId: number | null; label: string | null }>();
    for (const t of txs) {
      const key = Buffer.from(t.billing_account_hash).toString('hex');
      const cur = seen.get(key);
      if (cur) { cur.count++; continue; }
      if (seen.size >= RECENT_LIMIT) continue;
      const fav = favBy.get(key);
      seen.set(key, {
        account: this.crypto.decrypt(Buffer.from(t.billing_account_enc), HASH_FIELD),
        lastAmount: Number(t.amount), lastAt: t.created_at, count: 1, favoriteId: fav?.id ?? null, label: fav?.label ?? null,
      });
    }
    return { items: [...seen.values()] };
  }
}
