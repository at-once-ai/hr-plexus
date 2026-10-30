import { NextResponse } from "next/server";
import { errorFile, validateMigration } from "@/modules/migration";
import { asUser, withUpload } from "../shared";

export const dynamic = "force-dynamic";

// 검증 결과와, 오류가 있으면 오류 표시 파일(내려받기용)을 돌려준다
export async function POST(request: Request) {
  return withUpload(request, (upload) =>
    asUser(async (tx) => {
      const result = await validateMigration(tx, upload);
      const rowErrors = result.errors.some((e) => e.row !== null);
      const annotated = rowErrors ? await errorFile(upload.file, result.errors) : null;
      return NextResponse.json({
        result,
        errorFile: annotated ? annotated.toString("base64") : null,
      });
    }),
  );
}
