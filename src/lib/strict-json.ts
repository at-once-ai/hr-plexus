// JSON 속성의 이스케이프를 해석한 뒤 중복을 거부한다. 깊이도 제한한다.
export function parseStrictJson(text: string): unknown {
  let index = 0;
  const whitespace = () => {
    while (/[\x20\t\r\n]/.test(text[index] ?? "")) index++;
  };
  const string = (): string => {
    const start = index;
    if (text[index++] !== '"') throw new Error("JSON 형식 오류");
    while (index < text.length) {
      if (text[index] === "\\") {
        index += 2;
        continue;
      }
      if (text[index++] === '"') return JSON.parse(text.slice(start, index)) as string;
    }
    throw new Error("JSON 문자열 오류");
  };
  const value = (depth: number): unknown => {
    if (depth > 32) throw new Error("JSON 깊이 초과");
    whitespace();
    const open = text[index];
    if (open === "{" || open === "[") {
      const object = Object.create(null) as Record<string, unknown>;
      const array: unknown[] = [];
      const keys = new Set<string>();
      const close = open === "{" ? "}" : "]";
      index++;
      whitespace();
      if (text[index] === close) index++;
      else {
        for (;;) {
          whitespace();
          if (open === "{") {
            const key = string();
            if (keys.has(key)) throw new Error("JSON 중복 속성");
            keys.add(key);
            whitespace();
            if (text[index++] !== ":") throw new Error("JSON 속성 오류");
            object[key] = value(depth + 1);
          } else array.push(value(depth + 1));
          whitespace();
          const separator = text[index++];
          if (separator === close) break;
          if (separator !== ",") throw new Error("JSON 구분 오류");
        }
      }
      return open === "{" ? object : array;
    }
    if (open === '"') return string();
    const start = index;
    while (index < text.length && !/[\x20\t\r\n,\]}]/.test(text[index])) index++;
    if (start === index) throw new Error("JSON 값 오류");
    return JSON.parse(text.slice(start, index)) as unknown;
  };
  const result = value(0);
  whitespace();
  if (index !== text.length) throw new Error("JSON 후행 입력");
  return result;
}
