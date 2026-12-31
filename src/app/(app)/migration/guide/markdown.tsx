import type { ReactNode } from "react";

// 이관 가이드(docs/migration-guide.md)를 화면에 그린다. 우리가 쓴 문서의 단순한 문법
// (제목, 문단, 목록, 표, 굵게, `코드`)만 다루고, HTML을 직접 넣지 않고 React 요소로만 만든다(PRD 14.4-13).

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    const key = `${i}-${part}`;
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`"))
      return <code key={key}>{part.slice(1, -1)}</code>;
    return part;
  });
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

export function Markdown({ source }: { source: string }) {
  // 목록 안에 들여 쓴 표도 표로 그린다
  const lines = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^ +\|/, "|"));
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = `b${i}`;
    if (line.trim() === "") {
      i++;
    } else if (line.startsWith("#")) {
      const level = /^#+/.exec(line)?.[0].length ?? 1;
      const text = inline(line.slice(level).trim());
      blocks.push(
        level === 1 ? (
          <h2 key={key}>{text}</h2>
        ) : level === 2 ? (
          <h3 key={key}>{text}</h3>
        ) : (
          <h4 key={key}>{text}</h4>
        ),
      );
      i++;
    } else if (line.startsWith("|")) {
      // 키는 문서의 줄 번호와 열 이름으로 정한다(정적인 문서라 순서가 바뀌지 않음)
      const rows: { at: number; cells: string[] }[] = [];
      while (i < lines.length && lines[i].startsWith("|")) {
        if (!/^\|[\s|:-]+\|$/.test(lines[i].trim())) rows.push({ at: i, cells: cells(lines[i]) });
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div className="table-wrap" key={key}>
          <table>
            <thead>
              <tr>
                {head.cells.map((c) => (
                  <th scope="col" key={c}>
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((r) => (
                <tr key={`l${r.at}`}>
                  {r.cells.map((c, m) => (
                    <td key={`l${r.at}-${head.cells[m] ?? c}`}>{inline(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else if (/^(- |\d+\. )/.test(line)) {
      const ordered = /^\d+\. /.test(line);
      const items: { at: number; text: string }[] = [];
      while (i < lines.length && /^(- |\d+\. )/.test(lines[i])) {
        items.push({ at: i, text: lines[i].replace(/^(- |\d+\. )/, "") });
        i++;
      }
      const list = items.map((item) => <li key={`l${item.at}`}>{inline(item.text)}</li>);
      blocks.push(ordered ? <ol key={key}>{list}</ol> : <ul key={key}>{list}</ul>);
    } else {
      const para: string[] = [];
      while (i < lines.length && lines[i].trim() !== "" && !/^(#|\||- |\d+\. )/.test(lines[i])) {
        para.push(lines[i]);
        i++;
      }
      blocks.push(<p key={key}>{inline(para.join(" "))}</p>);
    }
  }
  return <>{blocks}</>;
}
