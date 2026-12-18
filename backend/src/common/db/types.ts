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
  must_change_password: Generated<boolean>;
  pin_failed: Generated<number>;
  pin_locked_until: TsNull;
  failed_logins: Generated<number>;
  locked_until: TsNull;
  max_devices: Generated<number>;
  created_by: number | null;
  signup_source: Generated<'ADMIN' | 'SELF'>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ServiceFeesTable {
  id: Generated<number>;
  service_id: number;
  name_ar: string;
  kind: 'TAX' | 'FEE';
  fee_bp: number;
  fee_fixed: number;
  sort_order: number;
  is_active: Generated<boolean>;
  created_by: number | null;
  created_at: Generated<Date>;
}

export interface CatalogSeedRunsTable {
  name: string;
  applied_at: Generated<Date>;
  added: Json | null;
}

export interface AgentSignupChallengesTable {
  id: Generated<number>;
  phone_hash: Buffer;
  code_hash: Buffer;
  token_hash: Buffer | null;
  attempts: Generated<number>;
  expires_at: Date;
  verified_at: TsNull;
  consumed_at: TsNull;
  agent_id: number | null;
  created_at: Generated<Date>;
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
  circuit_enabled: Bool;
  circuit_window_min: Generated<number>;
  circuit_min_sample: Generated<number>;
  circuit_error_pct: Generated<number>;
  circuit_cooldown_sec: Generated<number>;
  circuit_open_until: TsNull;
  circuit_since: TsNull;
  reported_balance: number | null;
  reported_balance_at: TsNull;
  last_test_at: TsNull;
  last_test_ok: ColumnType<boolean | null, boolean | number | null | undefined, boolean | number | null>;
  last_test_message: string | null;
  low_float_alerted_at: TsNull;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ServiceCategoriesTable {
  id: Generated<number>; parent_id: number | null; code: string; name_ar: string; name_en: string; description_ar: string | null;
  icon: string | null; sort_order: number; is_active: Bool;
}

export interface ServicesTable {
  id: Generated<number>;
  code: string;
  category_id: number;
  name_ar: string;
  name_en: string;
  kind: 'TOPUP' | 'BILL' | 'VOUCHER';
  /** RANGE = مبلغ مفتوح بين حدين — PRODUCTS = فئات ثابتة (كروت/باقات) */
  pricing: Generated<'RANGE' | 'PRODUCTS'>;
  description_ar: string | null;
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

export interface ServiceProductsTable {
  id: Generated<number>;
  service_id: number;
  code: string;
  name_ar: string;
  name_en: string;
  description_ar: string | null;
  price: number;
  status: 'ACTIVE' | 'DISABLED';
  sort_order: number;
  created_at: Generated<Date>;
}

export interface ProviderProductsTable { provider_id: number; product_id: number; provider_product_code: string | null }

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
  /** الآجل: أقصى مبلغ مسموح المحفظة تنزله تحت الصفر */
  overdraft_limit: Generated<number>;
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
  product_id: number | null;
  provider_id: number;
  idempotency_key: string;
  request_hash: Buffer;
  billing_account_enc: Buffer;
  billing_account_hash: Buffer;
  billing_account_masked: string;
  amount: number;
  customer_fee: number;
  fee_tax: Generated<number>;
  fee_breakdown: Json | null;
  provider_commission: number;
  agent_commission: number;
  status: TxStatus;
  provider_ref: string | null;
  provider_code: string | null;
  provider_message: string | null;
  inquiry_ref: string | null;
  /** بيانات الإيصال من المزود (الرقم السري للكارت...) — JSON متشفر */
  receipt_enc: Buffer | null;
  status_checks: Generated<number>;
  /** رد المزود وقت الإرسال (قبل أي استعلام لاحق) — لحساب صحة المزود */
  send_outcome: 'SUCCESS' | 'FAILED' | 'UNKNOWN' | null;
  provider_latency_ms: number | null;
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

// ------------------------------------------------------------------ المخاطر
export type RiskRuleKind = 'AGENT_VELOCITY' | 'ACCOUNT_VELOCITY' | 'ACCOUNT_AMOUNT' | 'DUPLICATE' | 'LARGE_AMOUNT';
export type RiskAction = 'BLOCK' | 'FLAG';
export interface RiskRulesTable {
  id: Generated<number>;
  code: string;
  kind: RiskRuleKind;
  name_ar: string;
  window_minutes: number;
  max_count: number | null;
  max_amount: number | null;
  action: RiskAction;
  is_active: Bool;
  updated_by: number | null;
  updated_at: Generated<Date>;
}
export interface RiskBlocklistTable {
  id: Generated<number>;
  account_hash: Buffer;
  account_masked: string;
  reason: string;
  created_by: number;
  created_at: Generated<Date>;
  removed_by: number | null;
  removed_at: TsNull;
  removed_reason: string | null;
  active_hash: ColumnType<Buffer | null, never, never>;
}
export interface RiskEventsTable {
  id: Generated<number>;
  rule_code: string;
  action: RiskAction;
  agent_id: number;
  service_id: number;
  transaction_id: number | null;
  account_masked: string;
  amount: number;
  detail: string | null;
  reviewed_by: number | null;
  reviewed_at: TsNull;
  review_note: string | null;
  created_at: Generated<Date>;
}

// ------------------------------------------------------------------ الشكاوى
export type DisputeStatus = 'OPEN' | 'INVESTIGATING' | 'REFUND_PENDING' | 'RESOLVED' | 'REJECTED';
export type DisputeReason = 'NOT_RECEIVED' | 'WRONG_ACCOUNT' | 'WRONG_AMOUNT' | 'DUPLICATE' | 'OTHER';
export interface DisputesTable {
  id: Generated<number>;
  transaction_id: number;
  agent_id: number;
  reason: DisputeReason;
  description: string;
  status: Generated<DisputeStatus>;
  outcome: 'REFUND' | 'NO_ACTION' | null;
  opened_by_type: 'AGENT' | 'ADMIN';
  opened_by_id: number;
  assigned_to: number | null;
  adjustment_id: number | null;
  resolution_note: string | null;
  open_tx: ColumnType<number | null, never, never>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  resolved_at: TsNull;
}
export interface DisputeEventsTable {
  id: Generated<number>;
  dispute_id: number;
  actor_type: ActorType;
  actor_id: number | null;
  action: string;
  note: string | null;
  created_at: Generated<Date>;
}

// ------------------------------------------------------------------ التسوية مع المزود
export type ReconIssue = 'MISSING_AT_PROVIDER' | 'MISSING_AT_US' | 'AMOUNT_MISMATCH' | 'STATUS_MISMATCH';
export interface ReconciliationRunsTable {
  id: Generated<number>;
  provider_id: number;
  business_date: ColumnType<Date | string, string, string>;
  status: 'RUNNING' | 'MATCHED' | 'MISMATCHES' | 'FAILED';
  source: 'UPLOAD' | 'PROVIDER_API';
  file_name: string | null;
  our_count: number;
  our_total: number;
  provider_count: number;
  provider_total: number;
  matched_count: number;
  mismatch_count: number;
  created_by: number | null;
  started_at: Generated<Date>;
  finished_at: TsNull;
}
export interface ReconciliationItemsTable {
  id: Generated<number>;
  run_id: number;
  transaction_id: number | null;
  public_ref: string | null;
  provider_ref: string | null;
  issue: ReconIssue;
  our_amount: number | null;
  provider_amount: number | null;
  our_status: string | null;
  provider_status: string | null;
  resolved: Bool;
  resolved_by: number | null;
  resolved_at: TsNull;
  resolution_note: string | null;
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

// ------------------------------------------------------------------ 006: التحكم في التجار + صحة المزودين
export interface AgentServiceOverridesTable {
  agent_id: number; service_id: number; is_blocked: Bool; agent_bp: number | null; agent_fixed: number | null;
  note: string | null; updated_by: number; updated_at: Generated<Date>;
}
export type DocumentKind = 'NATIONAL_ID_FRONT' | 'NATIONAL_ID_BACK' | 'COMMERCIAL_REGISTER' | 'TAX_CARD' | 'SHOP_PHOTO' | 'CONTRACT' | 'OTHER';
export interface AgentDocumentsTable {
  id: Generated<number>; agent_id: number; kind: DocumentKind; file_name: string; mime: string; size_bytes: number;
  sha256: Buffer; content_enc: Buffer;
  /** null = التاجر رفعه بنفسه من التطبيق (وقت التسجيل) */
  uploaded_by: number | null; created_at: Generated<Date>;
  deleted_at: TsNull; deleted_by: number | null; delete_reason: string | null;
}
/** 012: إيصال الإيداع/التحويل المرفق مع طلب شحن المحفظة (مشفر) */
export interface WalletTopupReceiptsTable {
  topup_id: number; file_name: string; mime: string; size_bytes: number; sha256: Buffer; content_enc: Buffer; created_at: Generated<Date>;
}
export interface AgentCreditChangesTable {
  id: Generated<number>; agent_id: number; old_limit: number; new_limit: number; reason: string;
  status: Generated<'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'>; requested_by: number; decided_by: number | null;
  decided_at: TsNull; decision_note: string | null; created_at: Generated<Date>;
}
export type AnnouncementAudience = 'ALL' | 'TIER' | 'GOVERNORATE' | 'AGENTS';
export interface AnnouncementsTable {
  id: Generated<number>; title: string; body: string; level: 'INFO' | 'WARNING' | 'PROMO'; audience: AnnouncementAudience;
  tier_id: number | null; governorate: string | null; starts_at: Ts; ends_at: TsNull; is_active: Bool;
  created_by: number; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface AnnouncementAgentsTable { announcement_id: number; agent_id: number }
export interface AnnouncementReadsTable { announcement_id: number; agent_id: number; read_at: Generated<Date> }
export type ProviderEventKind = 'TEST' | 'BALANCE' | 'CIRCUIT_OPEN' | 'CIRCUIT_CLOSE' | 'LOW_FLOAT' | 'FLOAT_OK' | 'CALLBACK' | 'CALLBACK_REJECTED' | 'CONFIG';
export interface ProviderEventsTable {
  id: Generated<number>; provider_id: number; kind: ProviderEventKind; ok: Bool; message: string | null;
  actor_type: Generated<'SYSTEM' | 'ADMIN' | 'PROVIDER'>; actor_id: number | null; created_at: Generated<Date>;
}

export type SmsStatus = 'SENDING' | 'SUBMITTED' | 'FAILED' | 'DELIVERED' | 'UNDELIVERED' | 'EXPIRED' | 'REJECTED' | 'UNKNOWN';
export interface CatalogLogosTable {
  id: Generated<number>;
  owner_type: 'CATEGORY' | 'SERVICE';
  owner_id: number;
  mime: string;
  size_bytes: number;
  sha256: Buffer;
  content: Buffer;
  is_active: Bool;
  created_by: number;
  created_at: Generated<Date>;
}

export interface AgentFavoritesTable {
  id: Generated<number>;
  agent_id: number;
  service_id: number;
  account_enc: Buffer;
  account_hash: Buffer;
  label: string | null;
  is_active: Bool;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SmsSettingsTable {
  id: number;
  driver: 'console' | 'smsala';
  sender_id: string | null;
  base_url: string;
  token_enc: Buffer | null;
  token_last4: string | null;
  updated_by: number;
  updated_at: Generated<Date>;
}

export interface SmsMessagesTable {
  id: Generated<number>; provider: string; purpose: 'OTP' | 'PASSWORD' | 'TEST' | 'NOTICE'; phone_masked: string; phone_hash: Buffer;
  status: Generated<SmsStatus>; provider_msg_id: string | null; error: string | null; parts: number | null; latency_ms: number | null;
  created_at: Generated<Date>; updated_at: Generated<Date>;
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
  agent_signup_challenges: AgentSignupChallengesTable;
  service_fees: ServiceFeesTable;
  catalog_seed_runs: CatalogSeedRunsTable;
  request_nonces: RequestNoncesTable;
  providers: ProvidersTable;
  service_categories: ServiceCategoriesTable;
  services: ServicesTable;
  provider_services: ProviderServicesTable;
  tier_commissions: TierCommissionsTable;
  service_products: ServiceProductsTable;
  provider_products: ProviderProductsTable;
  risk_rules: RiskRulesTable;
  risk_blocklist: RiskBlocklistTable;
  risk_events: RiskEventsTable;
  disputes: DisputesTable;
  dispute_events: DisputeEventsTable;
  reconciliation_runs: ReconciliationRunsTable;
  reconciliation_items: ReconciliationItemsTable;
  ledger_accounts: LedgerAccountsTable;
  journal_entries: JournalEntriesTable;
  journal_lines: JournalLinesTable;
  transactions: TransactionsTable;
  transaction_events: TransactionEventsTable;
  wallet_topups: WalletTopupsTable;
  wallet_topup_receipts: WalletTopupReceiptsTable;
  provider_fundings: ProviderFundingsTable;
  wallet_adjustments: WalletAdjustmentsTable;
  audit_logs: AuditLogsTable;
  agent_service_overrides: AgentServiceOverridesTable;
  agent_documents: AgentDocumentsTable;
  agent_credit_changes: AgentCreditChangesTable;
  announcements: AnnouncementsTable;
  announcement_agents: AnnouncementAgentsTable;
  announcement_reads: AnnouncementReadsTable;
  provider_events: ProviderEventsTable;
  sms_messages: SmsMessagesTable;
  sms_settings: SmsSettingsTable;
  catalog_logos: CatalogLogosTable;
  agent_favorites: AgentFavoritesTable;
}

export type Agent = Selectable<AgentsTable>;
export type AdminUser = Selectable<AdminUsersTable>;
export type Transaction = Selectable<TransactionsTable>;
export type NewAuditLog = Insertable<AuditLogsTable>;
