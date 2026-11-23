import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { currentUser, tenantId, tenants } from "../../db/tenants";

export { tenants };

// 코드표: 조직 단위, 직급, 직위, 직책, 직무, 고용형태 (PRD 14.4-7, 14.4-9)
export const codeKind = pgEnum("code_kind", [
  "org_unit",
  "grade",
  "position",
  "duty",
  "employment_type",
  "job",
]);

export const codes = pgTable(
  "codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    kind: codeKind("kind").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    // 직책 중 조직장(팀장, 본부장 등) 여부
    isLeader: boolean("is_leader").notNull().default(false),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    validTo: date("valid_to", { mode: "string" }),
    // 과거 이력 이관 건이 넣은 과거 코드. 건을 되돌리면 함께 지운다(PRD 14.4-12)
    changeId: uuid("change_id").references((): AnyPgColumn => changes.id),
  },
  (t) => [
    uniqueIndex("codes_tenant_kind_code").on(t.tenantId, t.kind, t.code),
    uniqueIndex("codes_tenant_id_key").on(t.tenantId, t.id),
    foreignKey({
      columns: [t.tenantId, t.changeId],
      foreignColumns: [changes.tenantId, changes.id],
    }),
  ],
);

// 승인 단위(건). 발령 한 건, 조직 변경 한 건, 조직개편 일괄 건 모두 여기에 묶인다(PRD 14.4-4, 14.4-9).
// migration: 데이터 이관 일괄 건, history: 과거 이력 이관 건(PRD 14.4-12)
export const changeKind = pgEnum("change_kind", [
  "system",
  "hire",
  "personnel",
  "org",
  "batch",
  "migration",
  "history",
]);
export const changeStatus = pgEnum("change_status", [
  "pending",
  "confirmed",
  "rejected",
  "cancelled",
]);

export const changes = pgTable(
  "changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    kind: changeKind("kind").notNull(),
    status: changeStatus("status").notNull().default("pending"),
    effectiveDate: date("effective_date", { mode: "string" }).notNull(),
    title: text("title"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // 작성자·확정자는 로그인 사용자 ID(시스템 처리는 비어 있음, PRD 14.4-10)
    createdBy: uuid("created_by").default(currentUser),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: text("decided_by"),
  },
  (t) => [uniqueIndex("changes_tenant_id_key").on(t.tenantId, t.id)],
);

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    isRoot: boolean("is_root").notNull().default(false),
    // 사람이 보는 조직 코드(PRD 14.4-6 v1.15). 비우면 ORG0001부터 자동 부여, 회사 최상위 조직은 ORG0000.
    // 시스템 안의 연결은 id로 하므로 코드를 바꿔도 이력은 그대로다
    code: text("code").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("organizations_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("organizations_one_root").on(t.tenantId).where(sql`${t.isRoot}`),
    uniqueIndex("organizations_code").on(t.tenantId, t.code),
  ],
);

// 조직 이력. 항목별로 바뀐 것만 기록한다(PRD 14.4-6, 14.4-9).
// existence: 'open'(존속, 한시 조직은 effective_to에 종료) / 'closed'(폐지)
export const orgDimension = pgEnum("org_dimension", [
  "existence",
  "name",
  "parent",
  "unit",
  "kind",
]);

export const orgFacts = pgTable(
  "org_facts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    changeId: uuid("change_id")
      .notNull()
      .references(() => changes.id),
    dimension: orgDimension("dimension").notNull(),
    textValue: text("text_value"),
    refOrgId: uuid("ref_org_id").references(() => organizations.id),
    codeId: uuid("code_id").references(() => codes.id),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    // 마지막 날(포함). 비어 있으면 현재까지 계속
    effectiveTo: date("effective_to", { mode: "string" }),
    // 건이 확정되면 true. 승인대기·반려·취소 건의 이력은 조회에 쓰지 않는다
    active: boolean("active").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "org_facts_orgId_tenant_fk",
      columns: [t.tenantId, t.orgId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: "org_facts_refOrgId_tenant_fk",
      columns: [t.tenantId, t.refOrgId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: "org_facts_changeId_tenant_fk",
      columns: [t.tenantId, t.changeId],
      foreignColumns: [changes.tenantId, changes.id],
    }),
    foreignKey({
      name: "org_facts_codeId_tenant_fk",
      columns: [t.tenantId, t.codeId],
      foreignColumns: [codes.tenantId, codes.id],
    }),
    uniqueIndex("org_facts_one_per_day")
      .on(t.orgId, t.dimension, t.effectiveFrom)
      .where(sql`${t.active}`),
    index("org_facts_lookup").on(t.tenantId, t.active, t.effectiveFrom),
    index("org_facts_change").on(t.changeId),
  ],
);

export const employees = pgTable(
  "employees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    empNo: text("emp_no").notNull(),
    name: text("name").notNull(),
    hireDate: date("hire_date", { mode: "string" }).notNull(),
    // 입사 건이 확정되면 true
    registered: boolean("registered").notNull().default(false),
    // 등록한 사용자. 확정 전에는 등록한 사람(과 전사 범위 HR)만 볼 수 있다
    createdBy: uuid("created_by").default(currentUser),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("employees_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("employees_emp_no").on(t.tenantId, t.empNo).where(sql`${t.registered}`),
  ],
);

// 사원 이력. 항목(slot)별로 바뀐 것만 기록한다(PRD 14.4-9).
// slot은 dimension과 같고, 겸직만 'concurrent:<조직 ID>'로 조직마다 따로 둔다.
// ended=true는 그 항목이 끝났다는 기록이다(직책 해제, 겸직 해제).
export const empDimension = pgEnum("emp_dimension", [
  "status",
  "primary_org",
  "duty",
  "grade",
  "position",
  "employment_type",
  "concurrent",
  "job",
]);

export const empFacts = pgTable(
  "emp_facts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id),
    changeId: uuid("change_id")
      .notNull()
      .references(() => changes.id),
    dimension: empDimension("dimension").notNull(),
    slot: text("slot").notNull(),
    // status: 'active'(재직) / 'leave'(휴직) / 'terminated'(퇴사)
    textValue: text("text_value"),
    orgId: uuid("org_id").references(() => organizations.id),
    codeId: uuid("code_id").references(() => codes.id),
    ended: boolean("ended").notNull().default(false),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveTo: date("effective_to", { mode: "string" }),
    active: boolean("active").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "emp_facts_employeeId_tenant_fk",
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
    foreignKey({
      name: "emp_facts_orgId_tenant_fk",
      columns: [t.tenantId, t.orgId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: "emp_facts_changeId_tenant_fk",
      columns: [t.tenantId, t.changeId],
      foreignColumns: [changes.tenantId, changes.id],
    }),
    foreignKey({
      name: "emp_facts_codeId_tenant_fk",
      columns: [t.tenantId, t.codeId],
      foreignColumns: [codes.tenantId, codes.id],
    }),
    uniqueIndex("emp_facts_one_per_day")
      .on(t.employeeId, t.slot, t.effectiveFrom)
      .where(sql`${t.active}`),
    index("emp_facts_lookup").on(t.tenantId, t.active, t.effectiveFrom),
    index("emp_facts_change").on(t.changeId),
  ],
);

// 정정 이력(PRD 14.4-3). 사유는 필수다.
export const corrections = pgTable(
  "corrections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId(),
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    field: text("field").notNull(),
    beforeValue: jsonb("before_value"),
    afterValue: jsonb("after_value"),
    reason: text("reason").notNull(),
    // 정정한 사용자. 지정하지 않으면 로그인 사용자 ID
    correctedBy: text("corrected_by").default(
      sql`nullif(current_setting('app.user_id', true), '')`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("corrections_reason_required", sql`length(trim(${t.reason})) > 0`)],
);
