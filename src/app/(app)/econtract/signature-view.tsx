import { PAD, type Signature, strokePath } from "@/modules/econtract/client";

// 받은 서명을 보여 준다. 그린 서명도 좌표로만 다루므로 외부 파일을 열지 않는다.
export function SignatureView({ signature, name }: { signature: Signature; name: string }) {
  if (signature.type === "typed") return <p className="signature-typed">{signature.name}</p>;
  return (
    <svg
      className="signature-drawn"
      viewBox={`0 0 ${PAD.width} ${PAD.height}`}
      role="img"
      aria-label={`${name}의 그린 서명`}
    >
      <path d={strokePath(signature.strokes)} />
    </svg>
  );
}
