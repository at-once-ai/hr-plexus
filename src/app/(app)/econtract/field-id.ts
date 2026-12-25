import { CONFIRM, type Content, fillable } from "@/modules/econtract/client";

// 칸 이름에는 공백이 있을 수 있어 순서로 화면 주소를 만든다.
export const fieldId = (content: Content, name: string) =>
  name === CONFIRM
    ? "field-confirm"
    : `field-${fillable(content).findIndex((field) => field.name === name)}`;
