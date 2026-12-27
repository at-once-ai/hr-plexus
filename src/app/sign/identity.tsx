// 시험용 본인 확인 칸(W4). 인증 업체를 정하면 이 자리를 실제 휴대폰 본인인증으로 바꾼다.
export function IdentityFields({ id }: { id: string }) {
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-name`}>이름</label>
        <input id={`${id}-name`} name="name" autoComplete="name" maxLength={80} required />
      </div>
      <div className="field">
        <label htmlFor={`${id}-phone`}>휴대폰 번호</label>
        <input
          id={`${id}-phone`}
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          maxLength={20}
          required
          aria-describedby={`${id}-phone-hint`}
        />
        <p className="hint" id={`${id}-phone-hint`}>
          시험용입니다. 회사가 적어 둔 이름·번호와 같은지만 확인하며 문자를 보내지 않습니다.
        </p>
      </div>
    </>
  );
}
