"use client";

import { useEffect, useState } from "react";

// 고용노동부·한국산업인력공단 「공정채용 가이드북」(2025.03) 51·52·55쪽을 짧게 고쳐 썼다(N12).
const GUIDE = [
  {
    title: "면접 전",
    items: [
      "지원서와 평가 항목을 미리 읽습니다",
      "인사, 질문, 마무리를 누가 맡을지 나눕니다",
      "지원자와 아는 사이면 채용 담당자에게 알리고 빠집니다",
    ],
  },
  {
    title: "면접할 때",
    items: [
      "면접관을 소개하고 순서와 시간을 알립니다",
      "존댓말과 쉬운 말로, 직무 경험을 구체적으로 묻습니다",
      "끝에 지원자가 질문할 시간을 줍니다",
    ],
  },
  {
    title: "하지 말아 주세요",
    items: [
      "직무와 관계없는 개인정보 질문(나이, 결혼, 가족, 출신 지역, 외모)",
      "일부러 몰아붙이는 질문",
    ],
  },
  { title: "면접 뒤", items: ["평가표에 점수와 근거를 적습니다"] },
];

// PC에서는 펼쳐 두고, 휴대폰에서는 제목만 보이게 접는다.
export function InterviewGuide() {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (window.matchMedia("(max-width: 760px)").matches) setOpen(false);
  }, []);
  return (
    <details
      className="interview-guide"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>면접관 안내</summary>
      <div>
        {GUIDE.map((x) => (
          <section key={x.title}>
            <h3>{x.title}</h3>
            <ul>
              {x.items.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="field-help">
        고용노동부·한국산업인력공단 「공정채용 가이드북」(2025.03)을 바탕으로 정리했습니다.
      </p>
    </details>
  );
}
