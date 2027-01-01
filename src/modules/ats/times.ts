// 면접 시간 계산(2-3d-2). 브라우저와 서버가 함께 쓴다. 시간은 회사 시간대의 "2027-01-05T14:00" 글로 다룬다.
export const SCHEDULE = {
  people: 20,
  slots: 10,
  minutes: [30, 60, 90, 120],
  replyDays: [1, 2, 3, 5, 7],
  place: 300,
  message: 1000,
  ask: 500,
  // 면접관이 표시하는 시간: 이번 주부터 4주, 하루 8시부터 20시까지
  weeks: 4,
  from: 8,
  to: 20,
} as const;
export const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function addMinutes(local: string, minutes: number) {
  return new Date(Date.parse(`${local}:00Z`) + minutes * 60_000).toISOString().slice(0, 16);
}

const DAYS = ["일", "월", "화", "수", "목", "금", "토"];
export function dayLabel(day: string) {
  const d = new Date(`${day}T00:00Z`);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${DAYS[d.getUTCDay()]})`;
}
export const timeLabel = (local: string, minutes?: number) =>
  `${dayLabel(local.slice(0, 10))} ${local.slice(11)}${minutes ? `~${addMinutes(local, minutes).slice(11)}` : ""}`;

// user가 비어 있으면 같은 면접의 다른 지원자가 고른 시간이라 면접관과 상관없이 찬 시간이다.
export type Busy = { user: string; start: string; end: string; applicationId: string | null };

// 그 시간에 이미 면접이 있는 면접관. except: 지금 시간을 바꾸려는 지원자
export const clashing = (
  start: string,
  minutes: number,
  users: string[],
  busy: Busy[],
  except: string[] = [],
) => [
  ...new Set(
    busy
      .filter(
        (b) =>
          (b.user === "" || users.includes(b.user)) &&
          !(b.applicationId && except.includes(b.applicationId)) &&
          b.start < addMinutes(start, minutes) &&
          b.end > start,
      )
      .map((b) => b.user),
  ),
];

// 고른 면접관이 모두 비는 시작 시각. 30분 칸이 이어져야 한다.
export function freeStarts(
  users: string[],
  hours: { user: string; start: string }[],
  busy: Busy[],
  minutes: number,
  except: string[] = [],
) {
  if (users.length === 0) return [];
  const open = new Map(
    users.map((u) => [u, new Set(hours.filter((h) => h.user === u).map((h) => h.start))]),
  );
  const cells = Array.from({ length: Math.ceil(minutes / 30) }, (_, i) => i * 30);
  return [...(open.get(users[0]) ?? [])]
    .filter((start) =>
      [...open.values()].every((set) => cells.every((n) => set.has(addMinutes(start, n)))),
    )
    .filter((start) => clashing(start, minutes, users, busy, except).length === 0)
    .sort();
}
