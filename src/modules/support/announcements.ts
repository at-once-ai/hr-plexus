import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";

// 1-9 고객센터 연결(S1): 고객사 화면·API에 노출하는 운영사 공지의 최소 형태.
// draft·withdrawn 상태와 운영사 내부 필드(created_by·version·status 등)는 DB 함수 단계에서 제외한다.
export type PublishedAnnouncementKind = "maintenance" | "incident";

export type PublishedAnnouncement = {
  id: string;
  kind: PublishedAnnouncementKind;
  title: string;
  body: string;
  maintenanceStart: Date | null;
  maintenanceEnd: Date | null;
  publishedAt: Date;
};

type RawAnnouncementRow = {
  id: string;
  kind: PublishedAnnouncementKind;
  title: string;
  body: string;
  maintenance_start: Date | string | null;
  maintenance_end: Date | string | null;
  published_at: Date | string;
};

function toDate(value: Date | string | null): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(value);
}

export const ANNOUNCEMENT_KIND_LABEL: Record<PublishedAnnouncementKind, string> = {
  incident: "장애 공지",
  maintenance: "점검 공지",
};

export async function listPublishedAnnouncements(
  tx: Tx,
  limit = 50,
): Promise<PublishedAnnouncement[]> {
  const bounded = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 50;
  const result = await tx.execute(sql`
    select id, kind, title, body, maintenance_start, maintenance_end, published_at
    from app_published_announcements(${bounded})
  `);
  return (result.rows as RawAnnouncementRow[]).map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    maintenanceStart: toDate(row.maintenance_start),
    maintenanceEnd: toDate(row.maintenance_end),
    publishedAt: toDate(row.published_at) ?? new Date(0),
  }));
}
