// 답에 나온 수가 인용한 규정에 있는지 비교한다(PRD 14.13-16). 확실하지 않으면 다르다고 본다.
// 값이 같아도 "월 20만원"과 "연 20만원", "35세 이상"과 "35세 미만"은 다르다.
export type Quantity = { amount: string; before: string; after: string };

// 숫자로 시작하는 수 전체. "1억 2천5백만"처럼 큰 자리 뒤에 이어 쓴 수까지 한 덩어리로 본다.
const NUMBER =
  /(\d[\d,]*(?:\.\d+)?(?:\s*[십백천만억]+(?:\s*\d[\d,]*(?:\.\d+)?)?)*)\s*(영업일|개월|시간|퍼센트|주일|과목|사람|학점|원|일|월|년|주|분|회|번|명|인|대|배|세|살|박|시|달|건|개|%)?/g;
const UNITS: Record<string, string> = { 번: "회", 퍼센트: "%", 살: "세", 주일: "주", 달: "개월" };
const SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const LARGE: Record<string, number> = { 만: 10_000, 억: 100_000_000 };

// 만과 억 앞에 모인 천·백·십을 먼저 더한 뒤 곱한다. "1천2백만"은 1,200만이다.
function numberOf(text: string) {
  let total = 0;
  let section = 0;
  let number: number | null = null;
  for (const [token] of text.matchAll(/\d[\d,]*(?:\.\d+)?|[십백천만억]/g)) {
    if (SMALL[token]) {
      section += (number ?? 1) * SMALL[token];
      number = null;
    } else if (LARGE[token]) {
      total += (section + (number ?? 0) || 1) * LARGE[token];
      section = 0;
      number = null;
    } else number = Number(token.replaceAll(",", ""));
  }
  return Math.round((total + section + (number ?? 0)) * 1e6) / 1e6;
}

// "월 최대 20만원"처럼 기간과 수 사이에 끼는 말은 건너뛴다.
const BEFORE =
  /(?<![가-힣])(매월|매달|월|매년|해마다|연간|연|매주|주당|주|매일|하루|오전|오후)\s*(?:(?:최대|최소|최고|총|약|각)\s*)*$/;
const PERIODS: Record<string, string> = {
  매월: "월",
  매달: "월",
  매년: "연",
  해마다: "연",
  연간: "연",
  매주: "주",
  주당: "주",
  매일: "하루",
};
const AFTER = /^\s*(이상|이하|미만|초과)/;

// 한글로 쓴 수. 뒤에 붙는 조사는 다 적을 수 없으므로, 수가 아닌 낱말이 되는 글자만 뺀다.
const COUNTERS = [
  "번째",
  "번(?![호역거])",
  "달(?![라리성력])",
  "시간",
  "시(?![작기험행점스설급장]|도(?:하|했|해))",
  "명(?![령시칭확절함]|의(?:로|변경|이전))",
  "가지(?!고)",
  "배(?![우송상치포려]|정(?!도)|부(?!터))",
  "주일",
  "주(?![의소말요로차문택제거식민])",
  "회(?![사의원계식복])",
  "살(?![펴필림])",
  "개월",
  "개(?![인별선시발근최편념]|정(?!도))",
  "차례",
  "대(?![상신리표기출학한해체면로화응여안]|부(?!터))",
  "박(?![스사람])",
  "해(?![당외결고지석소야도서])",
  "건(?![강물너설전]|의(?:함|사항))",
  "과목",
  "사람",
];
const SINO = "[일이삼사오육칠팔구십백천만억]";
// 단독 한자어 수 뒤의 단위. "이 회의"와 "이 일은"의 "이"는 가리키는 말로 본다.
const FIRM = ["퍼센트", "개월", "영업일", "주일", "년(?!도)"];
const LOOSE = [
  "원(?![칙본하래격장고천문활인서])",
  "주(?![의소말요로차문택제거식민])",
  "일(?![반할하시괄자상종용단]|정(?!도)|부(?!터))",
  "명(?![령시칭확절함]|의(?:로|변경|이전))",
  "회(?![사의원계식복])",
  "분(?![기할야류리쟁실담명께들])",
  "인(?![사원정상수계증쇄터천력건])",
  "세(?![금트무상대]|부(?!터))",
  "시간",
];
const NATIVE =
  "(?:(?:열|스물|서른|마흔|쉰)\\s?)?(?:한두|두세|서너|너댓|대여섯|두어|한|두|세|네|석|넉|다섯|여섯|일곱|여덟|아홉)|열|스무|서른|마흔|쉰|몇";
const WORDS = new RegExp(
  `(?<![가-힣])(?:${[
    `(?:${NATIVE})\\s*(?:${COUNTERS.join("|")})`,
    "하루|이틀|사흘|나흘|닷새|엿새|이레|여드레|아흐레|열흘|보름|반나절|한나절|절반|반년|갑절|곱절",
    // 십·백·천·만·억이 든 수. "만일"과 "만회"는 수가 아니다.
    `(?!만일|만회)${SINO}{0,8}[십백천만억]${SINO}{0,8}\\s*(?:원|${[...FIRM, ...LOOSE].join("|")})`,
    `[일이삼사오육칠팔구]\\s+(?:${FIRM.join("|")})`,
    `[일삼사오육칠팔구]\\s+(?:${LOOSE.join("|")})`,
    // 붙여 쓴 한 글자 수. "사원", "사회", "이주"를 수로 보지 않으려고 뜻이 분명한 것만 둔다.
    `[일이삼사오육칠팔구](?:${FIRM.join("|")})`,
    "(?:일회|이회|삼회)(?![사의원계식복용])|일일|삼일|사일|오일|육일|칠일|팔일|구일",
  ].join("|")})`,
  "g",
);

export function quantitiesOf(value: string): Quantity[] {
  const text = value.normalize("NFKC");
  const found = [...text.matchAll(NUMBER)].map((match): Quantity => {
    const [whole, number, unit] = match;
    const before = BEFORE.exec(text.slice(Math.max(0, match.index - 30), match.index))?.[1] ?? "";
    return {
      amount: `${numberOf(number)}${unit ? (UNITS[unit] ?? unit) : ""}`,
      before: PERIODS[before] ?? before,
      after: AFTER.exec(text.slice(match.index + whole.length))?.[1] ?? "",
    };
  });
  for (const [word] of text.replace(NUMBER, " # ").matchAll(WORDS))
    found.push({ amount: word.replace(/\s+/g, ""), before: "", after: "" });
  return found;
}

// 답이 앞뒤 조건을 말했으면 규정에도 같은 조건이 붙어 있어야 한다. 조건을 생략한 것은 막지 않는다.
export function quantitiesGrounded(answer: string, quoted: string[]) {
  const known = quoted.flatMap(quantitiesOf);
  return quantitiesOf(answer).every((said) =>
    known.some(
      (rule) =>
        rule.amount === said.amount &&
        (!said.before || said.before === rule.before) &&
        (!said.after || said.after === rule.after),
    ),
  );
}
