// 채용 공고 문구 점검(PRD 5.2 R7·R16). AI가 아니라 정해진 규칙이다.
// 법 위반을 판정하지 않는다. 사람이 다시 볼 표현을 알려 줄 뿐이며, 걸리지 않았다고 문제가 없다는 뜻도 아니다.
// 지원서 질문은 흔한 직접 표현의 저장을 막는다. 돌려 쓴 말까지 막을 수는 없어 화면에서도 그렇게 안내한다.
type Rule = {
  key: string;
  label: string;
  why: string;
  // 지원서 질문에서 찾으면 저장을 막는다(R7). 공고 문구에서는 알린다.
  question: string[];
  // 공고 문구에서만 더 찾아 알린다.
  text?: string[];
};

// 다른 낱말의 뒷부분에 걸리지 않게 앞 글자를 본다(특성별, 학부모, 하나이상 등).
const L = "(?<![가-힣])";
// 항목 이름만 적었거나 바로 값을 묻는 꼴
const ASKS =
  "\\s?(?:$|[?:(·,/]|cm|센티|와|과|및|는|은|(?:가|이)\\s?(?:몇|얼마|어떻게)|[를을]?\\s?(?:알려|적어|입력|기재))";
// 붙여 쓴 말(본인나이)도 찾도록 지원자를 가리키는 말을 앞에 허용한다.
const WHO = "(?:본인의?|지원자의?|귀하의?|현재|실제|만)\\s?";
const SEX_WORD = "(?:남자|여자|남성|여성)";
const NEEDLESS =
  "직무에 필요하지 않다면 지원자에게 요구할 수 없는 정보입니다(채용절차법 제4조의3).";

const RULES: Rule[] = [
  {
    key: "sex",
    label: "성별",
    why: "성별로 차별하는 모집은 금지되어 있습니다(남녀고용평등법 제7조).",
    question: [
      `${L}성\\s?별|${WHO}성별`,
      `${L}남\\s?[/·,]\\s?여(?![가-힣])`,
      "남녀\\s?(?:구분|여부)",
      `${SEX_WORD}(?:인가|입니|이신|이세|이에|인지|\\s?여부|\\s?[/·,?]|\\s?$)`,
    ],
    text: [
      `${SEX_WORD}(?!복|의류|용|\\s?고객)`,
      "[남여]직원",
      "군필|미필",
      "병역\\s?(?:필|을\\s?마친)",
    ],
  },
  {
    key: "age",
    label: "나이",
    why: "합리적인 이유 없는 연령 차별은 금지되어 있습니다(고령자고용법 제4조의4).",
    question: [
      `${L}나\\s?이(?![런키지스트프상])|${WHO}나이`,
      `${L}연령(?!(?:대|층)별)`,
      `${L}연세(?!대|의료)`,
      "생년|생일|년생|출생\\s?(?:연도|년도|일)",
      "태어난\\s?(?:해|날|년|연)|태어나[셨신]",
      "몇\\s?살|몇\\s?세(?:인|이|입|$|[?\\s])",
    ],
    text: [
      "만\\s?\\d{2}\\s?세",
      "\\d{2}\\s?세\\s?(?:이하|이상|미만|까지)",
      "(?<!\\d|(?:서버|장비|차량|기기|PC|트럭)\\s?)[2-6]0대(?!\\s?기업)",
      "(?:19|20)\\d{2}\\s?년\\s?(?:이후|이전)?\\s?출생",
      `${L}젊(?:은|고)|${L}어린(?!이)`,
    ],
  },
  {
    key: "body",
    label: "용모·키·체중·사진",
    why: NEEDLESS,
    question: [
      "용모|외모|체중|몸무게",
      `(?:^|${WHO})(?:키|신장)(?:${ASKS}|\\s몸무게)`,
      "(?:증명|얼굴|프로필|본인|확인용|여권|최근)\\s?사진",
      "^사진[을은]?\\s?(?:$|\\d|[?:(])",
      "사진을?\\s?(?:첨부|제출|올려|보내|등록|업로드|필수)",
    ],
    text: [`${L}키\\s?\\d{3}|${L}키가?\\s?큰|신장\\s?\\d{3}`, "인상이?\\s?좋"],
  },
  {
    key: "origin",
    label: "출신 지역",
    why: NEEDLESS,
    question: [
      "출신\\s?지|출신\\s?도(?:시|\\s?$|[?:(])",
      "출신[이은]?\\s?(?:어디|어느)",
      "지역\\s?출신",
      `${L}본적|${L}고향|출생지|태어난\\s?곳`,
    ],
    text: [
      "(?:서울|경기|부산|대구|인천|광주|대전|울산|세종|강원|충북|충남|전북|전남|경북|경남|제주)\\s?출신",
    ],
  },
  {
    key: "marriage",
    label: "혼인·임신",
    why: `${NEEDLESS} 미혼 조건도 제시할 수 없습니다(남녀고용평등법 제7조).`,
    question: [
      `미혼|기혼|혼인|${L}결혼(?!\\s?(?:정보|식|업|축하|기념))|임신|출산\\s?(?:계획|예정)`,
      `${L}자녀(?!\\s?(?:교육|돌봄|학자금|수당|지원))|${L}아이[가는]?\\s?(?:있|몇)`,
    ],
  },
  {
    key: "family",
    label: "가족 정보",
    why: NEEDLESS,
    question: [
      `(?:${L}|부양\\s?|동거\\s?)가족(?!\\s?(?:수당|지원|의료비|친화|경영|상담|회사|돌봄|고객|단위|여행|센터|같은))`,
      `(?:${L}|친)부모(?!\\s?(?:상담|교육))|배우자|${L}형제|${L}자매(?!결연)`,
      `${L}(?:아버지|어머니|남편|아내)`,
    ],
  },
  {
    key: "property",
    label: "재산",
    why: NEEDLESS,
    question: [
      `(?<!지식\\s?)${L}재산(?![권세])|${WHO}재산(?![권세])`,
      `자가\\s?(?:소유|보유)|${L}월세|${L}전세(?!계|기)`,
      "보유\\s?자산|부동산\\s?(?:소유|보유)",
    ],
  },
  {
    key: "id",
    label: "주민등록번호",
    why: "법령에 근거가 없으면 받을 수 없습니다(개인정보 보호법 제24조의2).",
    question: ["주민\\s?(?:등록)?\\s?번호|주민등록"],
  },
  {
    key: "sensitive",
    label: "건강·장애·신념",
    why: "민감한 정보라 별도 동의가 필요하며 이 앱에서는 받지 않습니다(개인정보 보호법 제23조).",
    question: [
      `${L}종교(?!\\s?단체)`,
      `건강\\s?(?:상태|검진(?!\\s?(?:지원|제공|비))|이상)|${L}질병|${L}병력|${L}지병`,
      `(?<!(?:서비스|시스템|서버|네트워크|장비)\\s?)${L}장애(?:인\\s?(?:인가|여부|등록|이신|입니)|\\s?(?:등급(?!을\\s?나)|여부|유무|정도)|가\\s?있(?:으신|으십|나|습|는지))`,
      "보훈",
      `${L}노(?:동조합|조)\\s?(?:가입|활동|조합원)|${L}정당\\s?(?:가입|활동)|지지\\s?정당|${L}정치\\s?(?:성향|적\\s?견해)`,
    ],
    text: ["신체\\s?건강|건강한\\s?(?:분|자|신체)|장애인\\s?제외"],
  },
];

const join = (parts: string[]) => new RegExp(parts.join("|"), "giu");
const COMPILED = RULES.map((r) => ({
  ...r,
  ask: join(r.question),
  all: join([...(r.text ?? []), ...r.question]),
}));

// 폭이 없거나 빈칸처럼 보이는 글자
export const INVISIBLE = /[\p{Cf}\u115f\u1160\u2800\u3164\uffa0]/gu;
// 전각 문자, 보이지 않는 글자, 이어진 빈칸으로 규칙을 비켜 가지 않게 한다.
const plain = (value: string) =>
  value.replace(INVISIBLE, "").normalize("NFKC").replace(/\s+/g, " ").trim();
const matches = (value: string, pattern: RegExp) =>
  [...plain(value).matchAll(pattern)].map((m) => m[0].trim());

export type WordingNote = { key: string; label: string; why: string; found: string[] };

export function checkWording(texts: string[]): WordingNote[] {
  return COMPILED.flatMap(({ key, label, why, all }) => {
    // 여러 줄 글은 줄마다 본다.
    const found = [...new Set(texts.flatMap((t) => t.split("\n")).flatMap((t) => matches(t, all)))];
    return found.length > 0 ? [{ key, label, why, found }] : [];
  });
}

// 만들 수 없는 질문이면 그 항목 이름과 걸린 표현을 돌려준다.
export function blockedQuestion(value: string): { label: string; found: string } | null {
  for (const { label, ask } of COMPILED) {
    const [found] = matches(value, ask);
    if (found) return { label, found };
  }
  return null;
}
