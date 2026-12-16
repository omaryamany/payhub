import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';

/** أنواع الجداول لـ Kysely — لازم تفضل مطابقة لـ database/schema.sql */

type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
type TsNull = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Bool = ColumnType<boolean, boolean | number | undefined, boolean | number>;
type Json = ColumnType<unknown, string | undefined | null, string | null>;

export type SubjectType = 'ADMIN' | 'AGENT';
export type ActorType = 'SYSTEM' | 'ADMIN' | 'AGENT';
export type TxStatus = 'HELD' | 'SENT' | 'SUCCESS' | 'FAILED' | 'UNKNOWN' | 'MANUAL_REVIEW' | 'REVERSED';
export type EntryType =
  | 'AGENT_TOPUP' | 'PROVIDER_FUNDING' | 'PAYMENT_HOLD' | 'PAYMENT_SETTLE'
  | 'PAYMENT_RELEASE' | 'AGENT_COMMISSION' | 'ADJUSTMENT' | 'REVERSAL';

export interface RolesTable { id: Generated<number>; code: string; name_ar: string; is_system: Bool; created_at: Generated<Date> }
export interface RolePermissionsTable { role_id: number; permission: string }

export interface AdminUsersTable {
  id: Generated<number>;
  email: string;
  full_name: string;
  password_hash: string;
  totp_secret_enc: Buffer | null;
  totp_enabled: Bool;
  totp_last_step: number | null;
  role_id: number;
  status: 'ACTIVE' | 'DISABLED';
  failed_logins: Generated<number>;
  locked_until: TsNull;
  must_change_password: Bool;
  password_changed_at: TsNull;
  last_login_at: TsNull;
  last_login_ip: string | null;
  allowed_ips: Json;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CommissionTiersTable { id: Generated<number>; code: string; name_ar: string; created_at: Generated<Date> }

export type AgentStatus = 'PENDING_KYC' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
export interface AgentsTable {
  id: Generated<number>;
  code: string;
  shop_name: string;
  owner_name_enc: Buffer;
  national_id_enc: Buffer;
  national_id_hash: Buffer;
  phone_enc: Buffer;
  phone_hash: Buffer;
  phone_last4: string;
  address_enc: Buffer | null;
  commercial_reg_enc: Buffer | null;
  governorate: string;
  city: string;
  tier_id: number;
  status: AgentStatus;
  kyc_reviewed_by: number | null;
  kyc_reviewed_at: TsNull;
  daily_limit: number;
  per_txn_limit: number;
  password_hash: string | null;
  pin_hash: string | null;
  pin_failed: Generated<number>;
  pin_locked_until: TsNull;
  failed_logins: Generated<number>;
  locked_until: TsNull;
  max_devices: Generated<number>;
  created_by: number | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AgentDevicesTable {
  id: Generated<number>;
  agent_id: number;
  device_uid: string;
  public_key: string;
  model: string | null;
  os_version: string | null;
  app_version: string | null;
  status: 'PENDING' | 'ACTIVE' | 'REVOKED';
  approved_at: TsNull;
  revoked_at: TsNull;
  revoked_reason: string | null;
  last_seen_at: TsNull;
  last_ip: string | null;
  created_at: Generated<Date>;
}

export interface SessionsTable {
  id: Generated<number>;
  subject_type: SubjectType;
  subject_id: number;
  device_id: number | null;
  family_id: string;
  token_hash: Buffer;
  ip: string | null;
  user_agent: string | null;
  expires_at: Ts;
  rotated_at: TsNull;
  revoked_at: TsNull;
  revoke_reason: string | null;
  created_at: Generated<Date>;
}

export interface OtpChallengesTable {
  id: Generated<number>;
  subject_type: SubjectType;
  subject_id: number;
  purpose: 'DEVICE_BINDING' | 'PASSWORD_RESET' | 'PIN_RESET';
  code_hash: Buffer;
  context: Json;
  attempts: Generated<number>;
  expires_at: Ts;
  consumed_at: TsNull;
  created_at: Generated<Date>;
}

export interface RequestNoncesTable { nonce: string; device_id: number; expires_at: Ts }

export interface ProvidersTable {
  id: Generated<number>;
  code: string;
  name: string;
  adapter: string;
  config_enc: Buffer | null;
  status: 'ACTIVE' | 'DISABLED';
  timeout_ms: number;
  low_float_alert: number;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ServiceCategoriesTable {
  id: Generated<number>; code: string; name_ar: string; name_en: string; icon: string | null; sort_order: number; is_active: Bool;
}

export interface ServicesTable {
  id: Generated<number>;
  code: string;
  category_id: number;
  name_ar: string;
  name_en: string;
  kind: 'TOPUP' | 'BILL' | 'VOUCHER';
  requires_inquiry: Bool;
  input_label_ar: string;
  input_regex: string;
  min_amount: number;
  max_amount: number;
  customer_fee: number;
  status: 'ACTIVE' | 'DISABLED';
  sort_order: number;
  created_at: Generated<Date>;
}

export interface ProviderServicesTable {
  id: Generated<number>;
  provider_id: number;
  service_id: number;
  provider_service_code: string;
  commission_bp: number;
  commission_fixed: number;
  priority: number;
  status: 'ACTIVE' | 'DISABLED';
}

export interface TierCommissionsTable { tier_id: number; service_id: number; agent_bp: number; agent_fixed: number }

export interface LedgerAccountsTable {
  id: Generated<number>;
  code: string;
  name: string;
  type: 'ASSET' | 'LIABILITY' | 'INCOME' | 'EXPENSE' | 'EQUITY';
  normal_side: 'D' | 'C';
  owner_type: 'SYSTEM' | 'AGENT' | 'PROVIDER';
  owner_id: number | null;
  currency: Generated<string>;
  balance: Generated<number>;
  allow_negative: Bool;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface JournalEntriesTable {
  id: Generated<number>;
  entry_type: EntryType;
  reference_type: string;
  reference_id: number;
  description: string | null;
  created_by_type: ActorType;
  created_by_id: number | null;
  created_at: Generated<Date>;
}

export interface JournalLinesTable {
  id: Generated<number>;
  entry_id: number;
  account_id: number;
  direction: 'D' | 'C';
  amount: number;
  balance_after: number;
  created_at: Generated<Date>;
}

export interface TransactionsTable {
  id: Generated<number>;
  public_ref: string;
  agent_id: number;
  device_id: number;
  service_id: number;
  provider_id: number;
  idempotency_key: string;
  request_hash: Buffer;
  billing_account_enc: Buffer;
  billing_account_hash: Buffer;
  billing_account_masked: string;
  amount: number;
  customer_fee: number;
  provider_commission: number;
  agent_commission: number;
  status: TxStatus;
  provider_ref: string | null;
  provider_code: string | null;
  provider_message: string | null;
  inquiry_ref: string | null;
  status_checks: Generated<number>;
  next_check_at: TsNull;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  completed_at: TsNull;
}

export interface TransactionEventsTable {
  id: Generated<number>;
  transaction_id: number;
  from_status: string | null;
  to_status: string;
  note: string | null;
  actor_type: ActorType;
  actor_id: number | null;
  created_at: Generated<Date>;
}

export type Decision = 'PENDING' | 'APPROVED' | 'REJECTED';
export interface WalletTopupsTable {
  id: Generated<number>;
  agent_id: number;
  amount: number;
  method: 'BANK_TRANSFER' | 'INSTAPAY' | 'CASH_DEPOSIT' | 'COLLECTOR';
  external_ref: string;
  notes: string | null;
  status: Decision;
  requested_by_type: SubjectType;
  requested_by_id: number;
  decided_by: number | null;
  decided_at: TsNull;
  decision_note: string | null;
  created_at: Generated<Date>;
}

export interface WalletAdjustmentsTable {
  id: Generated<number>;
  agent_id: number;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  reason: string;
  transaction_id: number | null;
  status: Decision;
  requested_by: number;
  decided_by: number | null;
  decided_at: TsNull;
  decision_note: string | null;
  created_at: Generated<Date>;
}

export interface ProviderFundingsTable {
  id: Generated<number>;
  provider_id: number;
  amount: number;
  external_ref: string;
  notes: string | null;
  status: Decision;
  requested_by: number;
  decided_by: number | null;
  decided_at: TsNull;
  created_at: Generated<Date>;
}

export interface AuditLogsTable {
  id: Generated<number>;
  actor_type: ActorType;
  actor_id: number | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip: string | null;
  user_agent: string | null;
  metadata: Json;
  prev_hash: Buffer;
  hash: Buffer;
  created_at: Ts;
}

export interface DB {
  roles: RolesTable;
  role_permissions: RolePermissionsTable;
  admin_users: AdminUsersTable;
  commission_tiers: CommissionTiersTable;
  agents: AgentsTable;
  agent_devices: AgentDevicesTable;
  sessions: SessionsTable;
  otp_challenges: OtpChallengesTable;
  request_nonces: RequestNoncesTable;
  providers: ProvidersTable;
  service_categories: ServiceCategoriesTable;
  services: ServicesTable;
  provider_services: ProviderServicesTable;
  tier_commissions: TierCommissionsTable;
  ledger_accounts: LedgerAccountsTable;
  journal_entries: JournalEntriesTable;
  journal_lines: JournalLinesTable;
  transactions: TransactionsTable;
  transaction_events: TransactionEventsTable;
  wallet_topups: WalletTopupsTable;
  provider_fundings: ProviderFundingsTable;
  wallet_adjustments: WalletAdjustmentsTable;
  audit_logs: AuditLogsTable;
}

export type Agent = Selectable<AgentsTable>;
export type AdminUser = Selectable<AdminUsersTable>;
export type Transaction = Selectable<TransactionsTable>;
export type NewAuditLog = Insertable<AuditLogsTable>;
