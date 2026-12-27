"use client";

import { personLabel, type SignerOption } from "@/modules/econtract/client";
import { contractApi } from "./api";
import { PersonPicker } from "./person-picker";

// 회사 서명자를 찾는다. 사원으로 등록되지 않은 계정이면 계약서에 넣을 이름을 따로 받는다.
export function SignerPicker({
  signer,
  name,
  onSelect,
  onName,
}: {
  signer: SignerOption | null;
  name: string;
  onSelect: (signer: SignerOption) => void;
  onName: (name: string) => void;
}) {
  return (
    <PersonPicker<SignerOption & { id: string; label: string }>
      title="회사 서명자"
      hint="회사를 대표해 먼저 서명할 사람입니다. 사원으로 등록되지 않은 대표 등은 로그인 이메일을 전부 입력해 찾으세요."
      inputLabel="이름·사번 또는 이메일 전체"
      minLength={2}
      load={async (query) => {
        const found = await contractApi<{ rows: SignerOption[]; more: boolean }>("signers", {
          query,
        });
        return {
          more: found.more,
          rows: found.rows.map((row) => ({
            ...row,
            id: row.userId,
            label:
              personLabel(row.name, row.empNo) || `사원으로 등록되지 않은 계정 (${query.trim()})`,
          })),
        };
      }}
      onSelect={(row) => {
        // 앞서 고른 사람의 이름이 남지 않게 한다.
        if (row.userId !== signer?.userId) onName("");
        onSelect(row);
      }}
    >
      {signer && !signer.name && (
        <div className="field">
          <label htmlFor="signer-name">회사 서명자 이름</label>
          <input
            id="signer-name"
            value={name}
            maxLength={80}
            autoComplete="off"
            onChange={(event) => onName(event.target.value)}
          />
        </div>
      )}
    </PersonPicker>
  );
}
