import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { AtsError, CareerIntake } from "@/modules/ats";

// 시험 단계라 검색에 나오지 않게 한다.
export const careerMetadata = (title: string): Metadata => ({
  title,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
});

// 없는 주소, 닫힌 채용 페이지, 끝난 공고를 구분해 알려 주지 않는다.
export async function loadCareer<T>(fn: (intake: CareerIntake) => Promise<T>) {
  try {
    return await fn(new CareerIntake(getDb()));
  } catch (error) {
    if (error instanceof AtsError) notFound();
    throw error;
  }
}
